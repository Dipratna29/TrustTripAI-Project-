"""
TrustTrip mobile authentication: registration, login with brute-force protection,
password change, and the public (safe) representation of a user.

Passwords are hashed with Argon2id (services.passwords). Sessions are server-side
(services.session_service). Travelers do not get Supabase Auth accounts: the mobile app
authenticates only through this API, and Supabase Auth is reserved for the admin panel.
"""

import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from database import get_supabase
from services import passwords, session_service, validators
from services.rate_limit import RateLimiter
from services.sms_service import send_welcome_sms

logger = logging.getLogger(__name__)

MAX_FAILED_LOGINS = 5
LOCKOUT_MINUTES = 15
BLOCKED_STATUSES = ("SUSPENDED", "INACTIVE", "DEACTIVATED", "DELETED")

GENERIC_LOGIN_ERROR = "Incorrect username or password."
LOCKED_MESSAGE = (
    f"Too many failed sign-in attempts. Please wait {LOCKOUT_MINUTES} minutes and try again, "
    "or reset your password."
)

# In-memory limits (per worker): per client IP, and per unknown username so that probing
# non-existent accounts locks out exactly like real ones (no user enumeration).
LOGIN_IP_LIMITER = RateLimiter(max_calls=30, window_seconds=15 * 60)
UNKNOWN_USER_LIMITER = RateLimiter(max_calls=MAX_FAILED_LOGINS, window_seconds=LOCKOUT_MINUTES * 60)
REGISTER_IP_LIMITER = RateLimiter(max_calls=10, window_seconds=60 * 60)
REAUTH_LIMITER = RateLimiter(max_calls=5, window_seconds=15 * 60)

PUBLIC_USER_FIELDS = (
    "user_id", "username", "name", "email", "mob", "country_code", "phone_number", "full_phone_number",
    "phone_verified", "phone_verified_at", "country", "nationality", "address", "emergency_contact",
    "profile_photo_url", "status", "created_at", "updated_at", "last_login_at", "password_changed_at",
)


class AuthError(Exception):
    """Raised with a user-facing message, an HTTP status and optional per-field errors."""

    def __init__(self, message: str, status: int = 400, errors: Optional[Dict[str, str]] = None, code: str = ""):
        super().__init__(message)
        self.status = status
        self.errors = errors or {}
        self.code = code


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value) -> Optional[datetime]:
    if not value:
        return None
    dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def public_user(user: Dict[str, Any]) -> Dict[str, Any]:
    """Allow-listed user fields for API responses (never the password hash or lockout state)."""
    out = {k: user.get(k) for k in PUBLIC_USER_FIELDS if k in user}
    out["id"] = user.get("user_id")
    out["status"] = str(user.get("status") or "ACTIVE").upper()
    out["phone_verified"] = bool(user.get("phone_verified"))
    out["has_email"] = bool(user.get("email"))
    return out


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def find_user_by_login(sb, identifier: str) -> Optional[Dict[str, Any]]:
    """Username (case-insensitive) or email."""
    ident = (identifier or "").strip()
    if not ident or len(ident) > 254:
        return None
    if "@" in ident:
        res = sb.table("users").select("*").eq("email", ident.lower()).limit(1).execute()
        return (res.data or [None])[0]
    res = sb.table("users").select("*").eq("username", ident).limit(1).execute()
    if res.data:
        return res.data[0]
    res = sb.table("users").select("*").ilike("username", _escape_like(ident)).limit(2).execute()
    rows = res.data or []
    return rows[0] if len(rows) == 1 else None


def _phone_taken(sb, e164: str, national: str, exclude_user_id: Optional[int] = None) -> bool:
    for col, value in (("full_phone_number", e164), ("mob", e164), ("mob", national)):
        if not value:
            continue
        res = sb.table("users").select("user_id").eq(col, value).limit(2).execute()
        if any(int(r["user_id"]) != int(exclude_user_id or -1) for r in (res.data or [])):
            return True
    return False


def _email_taken(sb, email: str, exclude_user_id: Optional[int] = None) -> bool:
    res = sb.table("users").select("user_id").eq("email", email).limit(2).execute()
    return any(int(r["user_id"]) != int(exclude_user_id or -1) for r in (res.data or []))


def _username_taken(sb, username: str) -> bool:
    if sb.table("users").select("user_id").eq("username", username).limit(1).execute().data:
        return True
    return bool(sb.table("users").select("user_id").ilike("username", _escape_like(username)).limit(1).execute().data)


def _is_unique_violation(exc: Exception) -> Optional[str]:
    text = str(exc).lower()
    if "23505" not in text and "duplicate key" not in text and "unique" not in text:
        return None
    if "email" in text:
        return "email"
    if "phone" in text:
        return "phone"
    return "username"


def register_user(data: Dict[str, Any], client_ip: str = "", user_agent: str = "", supabase=None) -> Dict[str, Any]:
    """Validate, create the account, sign the user in. Returns {"user", "session", "sms_sent", "sms_status"}."""
    data = data or {}
    if client_ip and not REGISTER_IP_LIMITER.allow(f"ip:{client_ip}"):
        raise AuthError("Too many accounts created from this network. Please try again later.", 429)

    errors: Dict[str, str] = {}
    username, err = validators.validate_username(data.get("username"))
    if err:
        errors["username"] = err
    name, err = validators.validate_full_name(data.get("name") or data.get("full_name"))
    if err:
        errors["name"] = err
    email, err = validators.validate_email(data.get("email"), required=True)
    if err:
        errors["email"] = err
    phone, err = validators.validate_phone(
        data.get("country_code"), data.get("phone_number") or data.get("mob") or data.get("phone"), required=True
    )
    if err:
        errors["phone"] = err
    password = data.get("password") if isinstance(data.get("password"), str) else ""
    confirm = data.get("confirm_password")
    problem = passwords.password_problem(password, username or "", confirm if isinstance(confirm, str) else None)
    if problem:
        errors["confirm_password" if problem == "Passwords do not match." else "password"] = problem
    country, err = validators.validate_country(data.get("country") or data.get("nationality") or "")
    if err:
        errors["nationality"] = err
    emergency, err = validators.validate_emergency_contact(data.get("emergency_contact"))
    if err:
        errors["emergency_contact"] = err
    if errors:
        raise AuthError(next(iter(errors.values())), 400, errors, "validation_failed")

    sb = supabase or get_supabase()
    conflicts: Dict[str, str] = {}
    if _username_taken(sb, username):
        conflicts["username"] = "This username is already taken. Please choose another."
    if _email_taken(sb, email):
        conflicts["email"] = "An account with this email already exists. Sign in or reset your password."
    if _phone_taken(sb, phone["e164"], phone["phone_number"]):
        conflicts["phone"] = "An account with this mobile number already exists. Sign in or reset your password."
    if conflicts:
        raise AuthError(next(iter(conflicts.values())), 409, conflicts, "already_exists")

    now = _now().isoformat()
    payload = {
        "username": username,
        "password": passwords.hash_password(password),
        "name": name,
        "email": email,
        "mob": phone["e164"],
        "country_code": phone["country_code"],
        "phone_number": phone["phone_number"],
        "full_phone_number": phone["e164"],
        "phone_verified": False,
        "country": country,
        "nationality": country,
        "address": "",
        "emergency_contact": emergency,
        "status": "ACTIVE",
        "password_changed_at": now,
        "failed_login_count": 0,
        "created_at": now,
        "updated_at": now,
        "last_login_at": now,
    }
    try:
        res = sb.table("users").insert(payload).execute()
    except Exception as exc:
        field = _is_unique_violation(exc)
        if field:
            msg = {
                "username": "This username is already taken. Please choose another.",
                "email": "An account with this email already exists. Sign in or reset your password.",
                "phone": "An account with this mobile number already exists.",
            }[field]
            raise AuthError(msg, 409, {field: msg}, "already_exists")
        logger.exception("User insert failed")
        raise
    user = (res.data or [None])[0]
    if not user:
        raise RuntimeError("Database did not return the created user")

    session = session_service.create_session(user["user_id"], username, user_agent, client_ip, supabase=sb)

    sms_sent, sms_status = False, "not_attempted"
    try:
        sms_sent, sms_status = send_welcome_sms(phone["e164"], name)
    except Exception:
        logger.warning("Welcome SMS failed for new user %s", user["user_id"])
        sms_status = "failed"

    return {"user": public_user(user), "session": session, "sms_sent": sms_sent, "sms_status": sms_status}


def login_user(data: Dict[str, Any], client_ip: str = "", user_agent: str = "", supabase=None) -> Dict[str, Any]:
    """Verify credentials and create a session. Raises AuthError with a non-enumerating message."""
    data = data or {}
    identifier = str(data.get("username") or data.get("identifier") or "").strip()
    password = data.get("password") if isinstance(data.get("password"), str) else ""
    if not identifier or not password:
        raise AuthError("Enter your username and password.", 400, code="validation_failed")
    if len(password) > passwords.PASSWORD_MAX * 2:
        raise AuthError(GENERIC_LOGIN_ERROR, 401, code="invalid_credentials")
    if client_ip and not LOGIN_IP_LIMITER.allow(f"ip:{client_ip}"):
        raise AuthError("Too many sign-in attempts from this network. Please wait a few minutes.", 429, code="rate_limited")

    sb = supabase or get_supabase()
    try:
        user = find_user_by_login(sb, identifier)
    except Exception:
        logger.exception("Login lookup failed")
        raise AuthError("Sign-in service is temporarily unavailable. Please try again.", 503, code="unavailable")

    now = _now()
    if not user:
        passwords.burn_verify_time(password)
        if not UNKNOWN_USER_LIMITER.allow(f"u:{identifier.lower()}"):
            raise AuthError(LOCKED_MESSAGE, 429, code="locked")
        raise AuthError(GENERIC_LOGIN_ERROR, 401, code="invalid_credentials")

    locked_until = _parse_ts(user.get("locked_until"))
    if locked_until and locked_until > now:
        passwords.burn_verify_time(password)
        raise AuthError(LOCKED_MESSAGE, 429, code="locked")

    if not passwords.verify_password(user.get("password"), password):
        failures = int(user.get("failed_login_count") or 0) + 1
        update: Dict[str, Any] = {"failed_login_count": failures}
        if failures >= MAX_FAILED_LOGINS:
            update = {"failed_login_count": 0, "locked_until": (now + timedelta(minutes=LOCKOUT_MINUTES)).isoformat()}
            logger.warning("Account %s locked after %d failed sign-ins", user["user_id"], failures)
        try:
            sb.table("users").update(update).eq("user_id", user["user_id"]).execute()
        except Exception:
            logger.exception("Could not record failed login")
        if failures >= MAX_FAILED_LOGINS:
            raise AuthError(LOCKED_MESSAGE, 429, code="locked")
        raise AuthError(GENERIC_LOGIN_ERROR, 401, code="invalid_credentials")

    status = str(user.get("status") or "ACTIVE").upper()
    if status in BLOCKED_STATUSES or user.get("is_deleted"):
        raise AuthError(
            f"Your account has been {status.lower()} by the administrator. Please contact support@trusttrip.com.",
            403, code="account_blocked",
        )

    update = {"last_login_at": now.isoformat(), "failed_login_count": 0, "locked_until": None}
    # PASSWORD_HASH_UPGRADE=false keeps old scrypt hashes untouched, e.g. while a local test
    # backend shares the database with an older deployed API that can't verify Argon2id yet.
    upgrade = os.environ.get("PASSWORD_HASH_UPGRADE", "true").strip().lower() != "false"
    if upgrade and passwords.needs_rehash(user.get("password")):
        update["password"] = passwords.hash_password(password)  # upgrade scrypt/pbkdf2/plaintext to Argon2id
    try:
        sb.table("users").update(update).eq("user_id", user["user_id"]).execute()
    except Exception:
        logger.exception("Could not update login metadata")

    session = session_service.create_session(user["user_id"], user["username"], user_agent, client_ip, supabase=sb)
    user = {**user, **{k: v for k, v in update.items() if k != "password"}}
    return {"user": public_user(user), "session": session}


def get_user(user_id: int, supabase=None) -> Optional[Dict[str, Any]]:
    sb = supabase or get_supabase()
    res = sb.table("users").select("*").eq("user_id", int(user_id)).limit(1).execute()
    return (res.data or [None])[0]


def verify_current_password(user: Dict[str, Any], password: str) -> None:
    """Re-authentication for sensitive changes. Raises AuthError when wrong or rate-limited."""
    if not REAUTH_LIMITER.allow(f"reauth:{user['user_id']}"):
        raise AuthError("Too many incorrect password attempts. Please wait 15 minutes.", 429, code="rate_limited")
    if not isinstance(password, str) or not passwords.verify_password(user.get("password"), password):
        raise AuthError("Your current password is incorrect.", 401, {"current_password": "Your current password is incorrect."}, "invalid_password")


def change_password(user_id: int, current_password: str, new_password: str, confirm_password,
                    keep_token_hash: Optional[str], supabase=None) -> int:
    """Change the password and sign out every other session. Returns how many were revoked."""
    sb = supabase or get_supabase()
    user = get_user(user_id, sb)
    if not user:
        raise AuthError("Account not found.", 404)
    verify_current_password(user, current_password)
    problem = passwords.password_problem(new_password, user.get("username", ""),
                                         confirm_password if isinstance(confirm_password, str) else None)
    if problem:
        field = "confirm_password" if problem == "Passwords do not match." else "new_password"
        raise AuthError(problem, 400, {field: problem}, "validation_failed")
    if passwords.verify_password(user.get("password"), new_password):
        raise AuthError("Choose a password different from your current one.", 400,
                        {"new_password": "Choose a password different from your current one."}, "validation_failed")
    now = _now().isoformat()
    sb.table("users").update({
        "password": passwords.hash_password(new_password),
        "password_changed_at": now,
        "updated_at": now,
        "failed_login_count": 0,
        "locked_until": None,
    }).eq("user_id", user_id).execute()
    return session_service.revoke_all_sessions(user_id, "password_changed", except_token_hash=keep_token_hash, supabase=sb)
