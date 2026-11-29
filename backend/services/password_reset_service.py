"""
SMS one-time codes for TrustTrip's custom authentication:

  * Password reset (unauthenticated):
        request(email or phone) -> code by email (Brevo) or SMS -> verify(same identifier, code)
        -> reset_token -> complete(reset_token, new password) -> all sessions revoked
    The legacy one-step confirm(identifier, code, new_password) used by app 1.1.0 still works.
  * Phone verification (signed-in user): request -> SMS code to the account's number -> confirm.

Codes: 6 random digits, stored only as an HMAC (keyed with SECRET_KEY), valid 5 minutes,
max 5 wrong attempts, single use, only the newest code is valid, 60-second resend cooldown,
at most 5 codes per hour per account. Reset-request responses never reveal whether an
account exists. When SMS cannot be delivered the API says so; it never claims a code was sent.

In development only, SMS_MODE=simulate writes the code to the server log instead of sending
it (refused when ENVIRONMENT=production, see services.sms_service).
"""

import hashlib
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from config import Config
from database import get_supabase
from services import email_service, passwords, session_service, validators
from services.rate_limit import Cooldown, RateLimiter
from services.sms_service import (
    generate_otp, hash_otp, mask_phone, otp_matches, send_otp_sms, validate_configuration, verify_check,
    verify_configured, verify_start,
)

logger = logging.getLogger(__name__)

CODE_TTL_MINUTES = 5
RESEND_SECONDS = 60
MAX_ATTEMPTS = 5
MAX_CODES_PER_HOUR = 5
RESET_TOKEN_MAX_AGE = 10 * 60
PURPOSE_RESET = "password_reset"
PURPOSE_PHONE = "phone_verify"
# Stored in place of a code hash when Twilio Verify generated the code (this server never sees it)
VERIFY_MARKER = "twilio_verify"

GENERIC_REQUEST_MESSAGE = (
    "If an account uses this number, a 6-digit code has been sent to it by SMS. It expires in 5 minutes."
)
GENERIC_EMAIL_MESSAGE = (
    "If an account uses this email address, a 6-digit code has been sent to it. It expires in 5 minutes. "
    "Check your spam folder if you don't see it."
)
INVALID_CODE_MESSAGE = "The code is incorrect or has expired. Check the code or request a new one."
EMAIL_NOT_CONFIGURED_MESSAGE = (
    "Email codes are not available right now. Reset with your mobile number instead, "
    "or contact support@trusttrip.com."
)
EMAIL_FAILED_MESSAGE = "We couldn't send the email right now. Please try again in a few minutes."
SMS_NOT_CONFIGURED_MESSAGE = (
    "SMS codes are not available right now because the SMS service is not configured on the server. "
    "Please contact support@trusttrip.com."
)
SMS_FAILED_MESSAGE = "We couldn't send the SMS right now. Please try again in a few minutes."

REQUEST_LIMITER = RateLimiter(max_calls=5, window_seconds=900)   # per identifier / per IP
CONFIRM_LIMITER = RateLimiter(max_calls=10, window_seconds=900)
RESEND_COOLDOWN = Cooldown(RESEND_SECONDS)


class PasswordResetError(Exception):
    def __init__(self, message: str, status: int = 400, code: str = "", retry_after: Optional[int] = None,
                 errors: Optional[Dict[str, str]] = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.retry_after = retry_after
        self.errors = errors or {}


def validate_new_password(password: str, username: str = "") -> Optional[str]:
    """Kept for callers of the previous API; the policy lives in services.passwords."""
    return passwords.password_problem(password, username)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value) -> datetime:
    dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _sms_ready() -> None:
    problem = validate_configuration()
    if problem:
        logger.error("SMS unavailable: %s", problem)
        raise PasswordResetError(SMS_NOT_CONFIGURED_MESSAGE, 503, "sms_not_configured")


def _email_ready() -> None:
    problem = email_service.validate_configuration()
    if problem:
        logger.error("Email unavailable: %s", problem)
        raise PasswordResetError(EMAIL_NOT_CONFIGURED_MESSAGE, 503, "email_not_configured")


def _is_email(identifier: str) -> bool:
    return "@" in (identifier or "")


def _delivered(result) -> bool:
    # "simulated" only happens outside production (sms_service refuses it there)
    return bool(result.sent) or result.status == "simulated"


LEGACY_DEFAULT_CODE = "+91"  # accounts created before country codes were stored were Indian numbers


def account_phone(user: Dict[str, Any]) -> Optional[str]:
    """E.164 number of an account, including legacy rows that stored only national digits in `mob`."""
    for value in (user.get("full_phone_number"), user.get("mob")):
        phone = validators.normalize_phone_lookup(value or "")
        if phone:
            return phone
    digits = re.sub(r"\D", "", str(user.get("mob") or user.get("phone_number") or "")).lstrip("0")
    if 6 <= len(digits) <= 14:
        code = str(user.get("country_code") or LEGACY_DEFAULT_CODE).strip()
        code = code if code.startswith("+") else f"+{code}"
        return validators.normalize_phone_lookup(f"{code}{digits}")
    return None


def _find_user(sb, identifier: str) -> Optional[Dict[str, Any]]:
    """By email, by phone (E.164; also matches legacy rows storing national digits) or, for app 1.1.0, username."""
    ident = (identifier or "").strip()
    if not ident:
        return None
    cols = "user_id, username, name, email, mob, phone_number, country_code, full_phone_number, status, password"
    if _is_email(ident):
        email, problem = validators.validate_email(ident)
        if problem:
            return None
        rows = sb.table("users").select(cols).eq("email", email).limit(2).execute().data or []
        if len(rows) > 1:
            logger.warning("Email %s is shared by several accounts; reset refused", email_service.mask_email(email))
            return None
        return rows[0] if rows else None
    phone = validators.normalize_phone_lookup(ident)
    if phone:
        found: Dict[int, Dict[str, Any]] = {}
        lookups = [("full_phone_number", phone), ("mob", phone)]
        try:
            import phonenumbers
            parsed = phonenumbers.parse(phone, None)
            national = str(parsed.national_number)
            lookups += [("mob", national), ("phone_number", national)]
        except Exception:
            pass
        for col, value in lookups:
            for row in sb.table("users").select(cols).eq(col, value).limit(5).execute().data or []:
                if account_phone(row) == phone:  # legacy national digits must resolve to the same number
                    found[int(row["user_id"])] = row
        if len(found) == 1:
            return next(iter(found.values()))
        if len(found) > 1:
            logger.warning("Phone %s is shared by several accounts; reset refused", mask_phone(phone))
        return None
    res = sb.table("users").select(cols).eq("username", ident).limit(1).execute()
    return (res.data or [None])[0]


def _latest_code(sb, user_id: int, purpose: str) -> Optional[Dict[str, Any]]:
    res = (
        sb.table("password_reset_codes").select("*").eq("user_id", user_id).eq("purpose", purpose)
        .is_("consumed_at", "null").order("created_at", desc=True).limit(1).execute()
    )
    return (res.data or [None])[0]


def _issue_code(sb, user: Dict[str, Any], phone: Optional[str], purpose: str, email: Optional[str] = None) -> None:
    """Send (by email when given, otherwise SMS) and store a new code. Raises PasswordResetError when delivery fails."""
    now = _now()
    recent = (
        sb.table("password_reset_codes").select("id, created_at", count="exact")
        .eq("user_id", user["user_id"]).gte("created_at", (now - timedelta(hours=1)).isoformat()).execute()
    )
    if (recent.count or 0) >= MAX_CODES_PER_HOUR:
        raise PasswordResetError("Too many codes requested. Please try again in an hour.", 429, "rate_limited", 3600)

    label = "password reset" if purpose == PURPOSE_RESET else "phone verification"
    context = f"{purpose}:{user['user_id']}"
    if email:
        # Our own code, stored only as a keyed hash; Twilio Verify is SMS-only on this account
        otp = generate_otp(6)
        code_hash, expires_at = hash_otp(otp, context), now + timedelta(minutes=CODE_TTL_MINUTES)
        result = email_service.send_reset_code_email(email, user.get("name"), otp, CODE_TTL_MINUTES)
        if not _delivered(result):
            logger.error("%s email not delivered to %s (%s)", label, email_service.mask_email(email), result.status)
            if result.status == "not_configured":
                raise PasswordResetError(EMAIL_NOT_CONFIGURED_MESSAGE, 503, "email_not_configured")
            raise PasswordResetError(EMAIL_FAILED_MESSAGE, 502, "email_failed")
    elif verify_configured():
        result = verify_start(phone, purpose=label)
        code_hash, expires_at = VERIFY_MARKER, now + timedelta(minutes=CODE_TTL_MINUTES)
    else:
        result, code_hash, expires_at = send_otp_sms(phone, user.get("name"), purpose=label,
                                                     minutes=CODE_TTL_MINUTES, context=context)
    if not _delivered(result):
        logger.error("%s SMS not delivered to %s (%s)", label, mask_phone(phone), result.status)
        if result.status == "not_configured":
            raise PasswordResetError(SMS_NOT_CONFIGURED_MESSAGE, 503, "sms_not_configured")
        raise PasswordResetError(SMS_FAILED_MESSAGE, 502, "sms_failed")

    # Only the newest code is valid
    sb.table("password_reset_codes").update({"consumed_at": now.isoformat()}).eq("user_id", user["user_id"]) \
        .eq("purpose", purpose).is_("consumed_at", "null").execute()
    sb.table("password_reset_codes").insert({
        "user_id": user["user_id"],
        "purpose": purpose,
        "target_phone": phone,
        "code_hash": code_hash,
        "expires_at": expires_at.isoformat(),
        "attempts": 0,
        "created_at": now.isoformat(),
    }).execute()


def _check_code(sb, user_id: int, purpose: str, code: str, target_phone: Optional[str] = None) -> Dict[str, Any]:
    """Validate and consume the newest code. Raises PasswordResetError(INVALID_CODE_MESSAGE)."""
    code = (code or "").strip()
    if not re.fullmatch(r"\d{6}", code):
        raise PasswordResetError("Enter the 6-digit code we sent you.", 400, "invalid_code")
    row = _latest_code(sb, user_id, purpose)
    if not row:
        raise PasswordResetError(INVALID_CODE_MESSAGE, 400, "invalid_code")
    now = _now()
    expired = now > _parse_ts(row["expires_at"])
    wrong_target = target_phone is not None and row.get("target_phone") not in (None, target_phone)
    if expired or wrong_target or int(row.get("attempts") or 0) >= MAX_ATTEMPTS:
        sb.table("password_reset_codes").update({"consumed_at": now.isoformat()}).eq("id", row["id"]).execute()
        raise PasswordResetError(
            "This code has expired. Request a new code." if expired else INVALID_CODE_MESSAGE, 400,
            "code_expired" if expired else "invalid_code",
        )
    if row["code_hash"] == VERIFY_MARKER:
        approved = verify_check(row.get("target_phone") or target_phone or "", code)
        if approved is None:  # Twilio unreachable: not the user's fault, so no attempt is counted
            raise PasswordResetError("We couldn't check the code right now. Please try again in a moment.",
                                     502, "sms_failed")
        matched = approved
    else:
        matched = otp_matches(code, row["code_hash"], context=f"{purpose}:{user_id}") or \
            (purpose == PURPOSE_RESET and otp_matches(code, row["code_hash"], context=f"reset:{user_id}"))
    if not matched:
        attempts = int(row.get("attempts") or 0) + 1
        update: Dict[str, Any] = {"attempts": attempts}
        if attempts >= MAX_ATTEMPTS:
            update["consumed_at"] = now.isoformat()
        sb.table("password_reset_codes").update(update).eq("id", row["id"]).execute()
        left = MAX_ATTEMPTS - attempts
        msg = INVALID_CODE_MESSAGE if left <= 0 else f"The code is incorrect. {left} attempt{'s' if left != 1 else ''} left."
        if left <= 0:
            msg = "Too many incorrect attempts. Request a new code."
        raise PasswordResetError(msg, 400, "invalid_code")
    # Single use: consume first, guarded on consumed_at IS NULL, so a replay cannot win a race
    consumed = (
        sb.table("password_reset_codes").update({"consumed_at": now.isoformat()})
        .eq("id", row["id"]).is_("consumed_at", "null").execute()
    )
    if not consumed.data:
        raise PasswordResetError(INVALID_CODE_MESSAGE, 400, "invalid_code")
    return row


# ---------------------------------------------------------------------------
# Password reset
# ---------------------------------------------------------------------------

def _reset_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(Config.SECRET_KEY or "trusttrip-dev-only-secret-change-me", salt="trusttrip-password-reset")


def _password_fingerprint(password_hash: str) -> str:
    # Changes whenever the password changes, so a reset token works at most once
    return hashlib.sha256((password_hash or "").encode("utf-8")).hexdigest()[:24]


def request_reset(identifier: str, client_ip: str = "", supabase=None) -> Dict[str, Any]:
    """Send a reset code. Same answer whether or not the account exists."""
    key = re.sub(r"\s", "", (identifier or "").strip().lower())
    if not key:
        raise PasswordResetError("Enter your email address or registered mobile number.", 400, "validation_failed")
    if not REQUEST_LIMITER.allow(f"ip:{client_ip}"):
        raise PasswordResetError("Too many reset requests. Please wait 15 minutes and try again.", 429, "rate_limited", 900)
    wait = RESEND_COOLDOWN.remaining(f"reset:{key}")
    if wait:
        raise PasswordResetError(f"Please wait {wait} seconds before requesting another code.", 429, "cooldown", wait)
    if not REQUEST_LIMITER.allow(f"id:{key}"):
        raise PasswordResetError("Too many reset requests. Please wait 15 minutes and try again.", 429, "rate_limited", 900)
    by_email = _is_email(key)
    if by_email:
        email, problem = validators.validate_email(key)
        if problem:
            raise PasswordResetError(problem, 400, "validation_failed", errors={"email": problem})
        _email_ready()
    else:
        _sms_ready()
    RESEND_COOLDOWN.hit(f"reset:{key}")

    sb = supabase or get_supabase()
    user = _find_user(sb, identifier)
    response = {"message": GENERIC_EMAIL_MESSAGE if by_email else GENERIC_REQUEST_MESSAGE,
                "resend_after": RESEND_SECONDS, "expires_in": CODE_TTL_MINUTES * 60,
                "channel": "email" if by_email else "sms"}
    if not user or str(user.get("status") or "ACTIVE").upper() != "ACTIVE":
        return response
    phone = None if by_email else account_phone(user)
    if not by_email and not phone:
        logger.info("Password reset requested for user %s without a valid phone", user["user_id"])
        return response
    latest = _latest_code(sb, user["user_id"], PURPOSE_RESET)
    if latest and _now() - _parse_ts(latest["created_at"]) < timedelta(seconds=RESEND_SECONDS):
        return response  # another worker sent one moments ago
    _issue_code(sb, user, phone, PURPOSE_RESET, email=email if by_email else None)
    return response


def verify_reset_code(identifier: str, code: str, client_ip: str = "", supabase=None) -> str:
    """Check the emailed or texted code and return a short-lived, single-use reset token."""
    key = re.sub(r"\s", "", (identifier or "").strip().lower())
    if not CONFIRM_LIMITER.allow(f"ip:{client_ip}") or not CONFIRM_LIMITER.allow(f"id:{key}"):
        raise PasswordResetError("Too many attempts. Please wait 15 minutes and try again.", 429, "rate_limited", 900)
    sb = supabase or get_supabase()
    user = _find_user(sb, identifier)
    if not user:
        if not re.fullmatch(r"\d{6}", (code or "").strip()):
            raise PasswordResetError("Enter the 6-digit code we sent you.", 400, "invalid_code")
        raise PasswordResetError(INVALID_CODE_MESSAGE, 400, "invalid_code")
    row = _check_code(sb, user["user_id"], PURPOSE_RESET, code)
    return _reset_serializer().dumps({
        "uid": int(user["user_id"]),
        "cid": row["id"],
        "fp": _password_fingerprint(user.get("password") or ""),
    })


def complete_reset(reset_token: str, new_password: str, confirm_password=None, supabase=None) -> int:
    """Set the new password from a verified reset token; revokes every session. Returns how many."""
    try:
        data = _reset_serializer().loads(reset_token or "", max_age=RESET_TOKEN_MAX_AGE)
    except SignatureExpired:
        raise PasswordResetError("This reset link has expired. Request a new code.", 400, "reset_expired")
    except BadSignature:
        raise PasswordResetError("Invalid reset request. Request a new code.", 400, "reset_invalid")

    sb = supabase or get_supabase()
    res = sb.table("users").select("user_id, username, password, status").eq("user_id", int(data["uid"])).limit(1).execute()
    user = (res.data or [None])[0]
    if not user or _password_fingerprint(user.get("password") or "") != data.get("fp"):
        raise PasswordResetError("This reset request was already used. Request a new code.", 400, "reset_used")

    problem = passwords.password_problem(new_password, user.get("username", ""),
                                         confirm_password if isinstance(confirm_password, str) else None)
    if problem:
        field = "confirm_password" if problem == "Passwords do not match." else "new_password"
        raise PasswordResetError(problem, 400, "validation_failed", errors={field: problem})

    now = _now().isoformat()
    sb.table("users").update({
        "password": passwords.hash_password(new_password),
        "password_changed_at": now,
        "updated_at": now,
        "failed_login_count": 0,
        "locked_until": None,
    }).eq("user_id", user["user_id"]).execute()
    revoked = session_service.revoke_all_sessions(user["user_id"], "password_reset", supabase=sb)
    logger.info("Password reset completed for user %s (%d sessions revoked)", user["user_id"], revoked)
    return revoked


def confirm_reset(identifier: str, code: str, new_password: str, client_ip: str = "", supabase=None) -> None:
    """One-step reset used by app 1.1.0: verify the code and set the password together."""
    sb = supabase or get_supabase()
    user = _find_user(sb, identifier)
    if user:
        problem = passwords.password_problem(new_password, user.get("username", ""))
        if problem:
            raise PasswordResetError(problem, 400, "validation_failed")
    token = verify_reset_code(identifier, code, client_ip, supabase=sb)
    complete_reset(token, new_password, supabase=sb)


# ---------------------------------------------------------------------------
# Phone verification for a signed-in user
# ---------------------------------------------------------------------------

def request_phone_verification(user_id: int, supabase=None) -> Dict[str, Any]:
    sb = supabase or get_supabase()
    res = sb.table("users").select("user_id, name, mob, phone_number, country_code, full_phone_number, phone_verified").eq("user_id", user_id).limit(1).execute()
    user = (res.data or [None])[0]
    if not user:
        raise PasswordResetError("Account not found.", 404)
    phone = account_phone(user)
    if not phone:
        raise PasswordResetError("Add a valid mobile number to your profile first.", 400, "no_phone")
    if user.get("phone_verified"):
        raise PasswordResetError("Your mobile number is already verified.", 400, "already_verified")
    wait = RESEND_COOLDOWN.remaining(f"verify:{user_id}")
    if wait:
        raise PasswordResetError(f"Please wait {wait} seconds before requesting another code.", 429, "cooldown", wait)
    _sms_ready()
    latest = _latest_code(sb, user_id, PURPOSE_PHONE)
    if latest and _now() - _parse_ts(latest["created_at"]) < timedelta(seconds=RESEND_SECONDS):
        raise PasswordResetError("Please wait a minute before requesting another code.", 429, "cooldown", RESEND_SECONDS)
    _issue_code(sb, user, phone, PURPOSE_PHONE)
    RESEND_COOLDOWN.hit(f"verify:{user_id}")
    return {"message": f"A 6-digit code was sent to {mask_phone(phone)}. It expires in 5 minutes.",
            "resend_after": RESEND_SECONDS, "expires_in": CODE_TTL_MINUTES * 60}


def confirm_phone_verification(user_id: int, code: str, supabase=None) -> Dict[str, Any]:
    if not CONFIRM_LIMITER.allow(f"verify:{user_id}"):
        raise PasswordResetError("Too many attempts. Please wait 15 minutes and try again.", 429, "rate_limited", 900)
    sb = supabase or get_supabase()
    res = sb.table("users").select("user_id, mob, phone_number, country_code, full_phone_number").eq("user_id", user_id).limit(1).execute()
    user = (res.data or [None])[0]
    if not user:
        raise PasswordResetError("Account not found.", 404)
    phone = account_phone(user)
    _check_code(sb, user_id, PURPOSE_PHONE, code, target_phone=phone)
    others = sb.table("users").select("user_id").eq("full_phone_number", phone).eq("phone_verified", True).limit(2).execute()
    if any(int(r["user_id"]) != int(user_id) for r in (others.data or [])):
        raise PasswordResetError("This number is already verified on another account.", 409, "phone_in_use")
    now = _now().isoformat()
    update = {"phone_verified": True, "phone_verified_at": now, "updated_at": now, "full_phone_number": phone, "mob": phone}
    try:
        import phonenumbers
        parsed = phonenumbers.parse(phone, None)
        update.update({"country_code": f"+{parsed.country_code}", "phone_number": str(parsed.national_number)})
    except Exception:
        pass
    # Verification also normalizes legacy rows (national digits only) to E.164
    sb.table("users").update(update).eq("user_id", user_id).execute()
    return {"phone_verified": True, "phone_verified_at": now, "full_phone_number": phone}
