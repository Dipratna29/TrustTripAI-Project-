"""
TrustTrip SMS delivery.

Providers (SMS_MODE env):
  * "twilio"   - real delivery via the Twilio REST API (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
                 TWILIO_PHONE_NUMBER or TWILIO_MESSAGING_SERVICE_SID).
  * "simulate" - development only: nothing is sent, the result says status="simulated",
                 and the message body is not logged unless SMS_DEV_LOG_CODES=true and
                 ENVIRONMENT=development (local testing). Refused when ENVIRONMENT=production.
  * "auto"     - (default) Twilio when configured, otherwise status="not_configured".

One-time codes use Twilio Verify when TWILIO_VERIFY_SERVICE_SID is set (with TWILIO_ACCOUNT_SID and
TWILIO_AUTH_TOKEN): Twilio generates, texts and checks the code. This works on trial accounts, which
may not send custom message bodies (error 572006), and Verify handles Indian DLT registration.
Without it, codes are generated here and sent as a normal SMS.

A result is only `sent=True` when the provider accepted the message. Simulation is never
reported as sent. Failures raise a deduplicated SYSTEM alert in the admin notification center.

Indian DLT note: commercial SMS to Indian numbers requires a DLT-registered sender/template
on the Twilio account; unregistered traffic may be rejected by the carrier (error 30007/30034).
"""

import hashlib
import hmac
import logging
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

E164 = re.compile(r"^\+[1-9]\d{7,14}$")
TWILIO_TIMEOUT_SECONDS = 10
# 572xxx = Twilio trial-account restrictions (e.g. 572006 custom text not allowed, 572002 wrong trial
# number for this recipient). The welcome SMS cannot work on a trial, so those failures raise no alert.
TRIAL_RESTRICTION_PREFIX = "572"
VERIFY_URL = "https://verify.twilio.com/v2/Services/{sid}/{resource}"


@dataclass
class SmsResult:
    sent: bool
    status: str  # sent | simulated | not_configured | invalid_number | failed
    provider_id: Optional[str] = None
    error: Optional[str] = None

    def as_tuple(self) -> Tuple[bool, str]:
        return self.sent, self.status if not self.error else f"{self.status}: {self.error}"


def _cfg():
    return {
        "mode": os.environ.get("SMS_MODE", "auto").strip().lower(),
        "env": os.environ.get("ENVIRONMENT", "development").strip().lower(),
        "sid": os.environ.get("TWILIO_ACCOUNT_SID", "").strip(),
        "token": os.environ.get("TWILIO_AUTH_TOKEN", "").strip(),
        "from": os.environ.get("TWILIO_PHONE_NUMBER", "").strip(),
        "msid": os.environ.get("TWILIO_MESSAGING_SERVICE_SID", "").strip(),
        "verify_sid": os.environ.get("TWILIO_VERIFY_SERVICE_SID", "").strip(),
    }


def twilio_configured() -> bool:
    c = _cfg()
    return bool(c["sid"] and c["token"] and (c["from"] or c["msid"]))


def verify_configured() -> bool:
    """Twilio Verify sends and checks one-time codes (not used in simulate mode)."""
    c = _cfg()
    return c["mode"] != "simulate" and bool(c["sid"] and c["token"] and c["verify_sid"])


def validate_configuration() -> Optional[str]:
    """Return a human-readable configuration problem, or None when SMS can be delivered."""
    c = _cfg()
    if c["mode"] not in ("auto", "twilio", "simulate"):
        return "SMS_MODE must be auto, twilio or simulate"
    if c["mode"] == "simulate":
        return "SMS simulation is not allowed in production" if c["env"] == "production" else None
    if c["verify_sid"] and not re.fullmatch(r"VA[0-9a-fA-F]{32}", c["verify_sid"]):
        return "TWILIO_VERIFY_SERVICE_SID must look like VA followed by 32 hex characters"
    if verify_configured():
        return None
    if not twilio_configured():
        return "Twilio is not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER)"
    if c["from"] and not E164.match(c["from"]):
        return "TWILIO_PHONE_NUMBER must be in E.164 format, e.g. +14155550123"
    return None


def mask_phone(phone: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    return f"+{digits[:2]}******{digits[-2:]}" if len(digits) >= 6 else "***"


def normalize_e164(phone: str) -> Optional[str]:
    if not phone:
        return None
    p = re.sub(r"[\s\-()]", "", str(phone).strip())
    if not p.startswith("+"):
        p = f"+{p}"
    return p if E164.match(p) else None


def _alert_failure(result: SmsResult, purpose: str) -> None:
    try:
        from services.admin_event_service import record_system_event
        hour = datetime.now(timezone.utc).strftime("%Y%m%d%H")
        # Keep the provider's reason (e.g. provider_error_21408) so admins can look it up in Twilio's docs
        reason = result.error or result.status
        record_system_event(
            "integration.sms_failed",
            "SMS delivery failing",
            f"{purpose} SMS could not be delivered ({reason}). Check the Twilio configuration and account status.",
            dedup_key=f"sms_failed:{reason}:{hour}",
            severity="WARNING",
            metadata={"channel": "sms", "provider": "twilio", "error_code": reason, "status": result.status, "component": purpose},
        )
    except Exception:
        logger.debug("SMS failure alert not recorded")


def send_sms(to_phone: str, message: str, purpose: str = "general") -> SmsResult:
    to = normalize_e164(to_phone)
    if not to:
        return SmsResult(False, "invalid_number", error="Phone number must be in international format, e.g. +919876543210")

    c = _cfg()
    if c["mode"] == "simulate":
        if c["env"] == "production":
            result = SmsResult(False, "not_configured", error="Simulation disabled in production")
            _alert_failure(result, purpose)
            return result
        logger.info("[SMS SIMULATED] %s message to %s (not delivered)", purpose, mask_phone(to))
        if c["env"] == "development" and os.environ.get("SMS_DEV_LOG_CODES", "").strip().lower() == "true":
            # Explicit local-testing opt-in: lets a developer read the code without Twilio.
            # Never active in staging/production (ENVIRONMENT must be exactly "development").
            logger.warning("[SMS SIMULATED - DEVELOPMENT ONLY] to %s: %s", mask_phone(to), message)
        return SmsResult(False, "simulated")

    if not twilio_configured():
        logger.error("SMS not sent (%s): Twilio is not configured", purpose)
        result = SmsResult(False, "not_configured", error="SMS provider is not configured")
        _alert_failure(result, purpose)
        return result

    payload = {"To": to, "Body": message}
    if c["msid"]:
        payload["MessagingServiceSid"] = c["msid"]
    else:
        payload["From"] = c["from"]
    try:
        resp = requests.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{c['sid']}/Messages.json",
            data=payload,
            auth=(c["sid"], c["token"]),
            timeout=TWILIO_TIMEOUT_SECONDS,
        )
    except requests.Timeout:
        result = SmsResult(False, "failed", error="timeout")
        logger.warning("Twilio timeout sending %s SMS to %s", purpose, mask_phone(to))
        _alert_failure(result, purpose)
        return result
    except requests.RequestException as exc:
        result = SmsResult(False, "failed", error=type(exc).__name__)
        logger.warning("Twilio network error sending %s SMS: %s", purpose, type(exc).__name__)
        _alert_failure(result, purpose)
        return result

    if resp.status_code in (200, 201):
        sid = (resp.json() or {}).get("sid")
        logger.info("Twilio accepted %s SMS to %s (sid %s)", purpose, mask_phone(to), sid)
        return SmsResult(True, "sent", provider_id=sid)

    try:
        err = resp.json() or {}
    except ValueError:
        err = {}
    code = str(err.get("code") or resp.status_code)
    logger.warning("Twilio rejected %s SMS to %s: code=%s", purpose, mask_phone(to), code)
    result = SmsResult(False, "failed", error=f"provider_error_{code}")
    if not (purpose == "welcome" and code.startswith(TRIAL_RESTRICTION_PREFIX)):
        _alert_failure(result, purpose)
    return result


def send_welcome_sms(to_phone: str, user_name: str) -> Tuple[bool, str]:
    first_name = (user_name or "Traveler").split()[0]
    message = (
        f"Welcome to TrustTrip, {first_name}! Your account has been created. "
        "Stay safe and travel smart with TrustTrip."
    )
    return send_sms(to_phone, message, purpose="welcome").as_tuple()


# ---------------------------------------------------------------------------
# One-time codes
# ---------------------------------------------------------------------------

def generate_otp(length: int = 6) -> str:
    """Cryptographically secure numeric code."""
    return "".join(str(secrets.randbelow(10)) for _ in range(length))


def _pepper() -> bytes:
    return (os.environ.get("SECRET_KEY") or "trusttrip-dev-only-secret-change-me").encode("utf-8")


def hash_otp(otp_code: str, context: str = "") -> str:
    """Keyed hash (HMAC-SHA256 with SECRET_KEY) so a leaked table cannot be brute-forced offline."""
    return hmac.new(_pepper(), f"{context}:{otp_code.strip()}".encode("utf-8"), hashlib.sha256).hexdigest()


def otp_matches(candidate: str, stored_hash: str, context: str = "") -> bool:
    if not candidate or not stored_hash:
        return False
    return hmac.compare_digest(hash_otp(candidate, context), stored_hash)


def send_otp_sms(to_phone: str, user_name: Optional[str] = None, purpose: str = "verification",
                 minutes: int = 10, context: str = "") -> Tuple[SmsResult, str, datetime]:
    """Generate, hash and send a code. Returns (result, code_hash, expires_at). The code itself is never returned or logged."""
    otp = generate_otp(6)
    hashed = hash_otp(otp, context)
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=minutes)
    greeting = f"Hi {user_name.split()[0]}, " if user_name else ""
    message = f"{greeting}your TrustTrip {purpose} code is {otp}. It expires in {minutes} minutes. Never share this code."
    return send_sms(to_phone, message, purpose=purpose), hashed, expires_at


def verify_otp_hash(candidate_otp: str, stored_hash: str, expires_at: Optional[Any], context: str = "") -> Tuple[bool, str]:
    if not candidate_otp or not stored_hash:
        return False, "Code is required"
    if expires_at:
        exp = expires_at
        if isinstance(exp, str):
            exp = datetime.fromisoformat(exp.replace("Z", "+00:00"))
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) > exp:
            return False, "Code has expired. Please request a new one."
    if otp_matches(candidate_otp, stored_hash, context):
        return True, "Code verified"
    return False, "Invalid code"


# ---------------------------------------------------------------------------
# Twilio Verify (one-time codes generated and checked by Twilio)
# ---------------------------------------------------------------------------

def _verify_post(resource: str, data: dict):
    c = _cfg()
    return requests.post(
        VERIFY_URL.format(sid=c["verify_sid"], resource=resource),
        data=data,
        auth=(c["sid"], c["token"]),
        timeout=TWILIO_TIMEOUT_SECONDS,
    )


def _provider_code(resp) -> str:
    try:
        return str((resp.json() or {}).get("code") or resp.status_code)
    except ValueError:
        return str(resp.status_code)


def verify_start(to_phone: str, purpose: str = "verification") -> SmsResult:
    """Ask Twilio Verify to text a new code. The code never passes through this server."""
    to = normalize_e164(to_phone)
    if not to:
        return SmsResult(False, "invalid_number", error="Phone number must be in international format, e.g. +919876543210")
    if not verify_configured():
        result = SmsResult(False, "not_configured", error="Twilio Verify is not configured")
        _alert_failure(result, purpose)
        return result
    try:
        resp = _verify_post("Verifications", {"To": to, "Channel": "sms"})
    except requests.RequestException as exc:
        result = SmsResult(False, "failed", error="timeout" if isinstance(exc, requests.Timeout) else type(exc).__name__)
        logger.warning("Twilio Verify unreachable for %s code to %s: %s", purpose, mask_phone(to), result.error)
        _alert_failure(result, purpose)
        return result
    if resp.status_code in (200, 201):
        logger.info("Twilio Verify sent %s code to %s", purpose, mask_phone(to))
        return SmsResult(True, "sent", provider_id=(resp.json() or {}).get("sid"))
    code = _provider_code(resp)
    logger.warning("Twilio Verify rejected %s code to %s: code=%s", purpose, mask_phone(to), code)
    result = SmsResult(False, "failed", error=f"provider_error_{code}")
    _alert_failure(result, purpose)
    return result


def verify_check(to_phone: str, code: str) -> Optional[bool]:
    """True when Twilio Verify approves the code, False when it is wrong or no longer valid,
    None when Twilio could not be reached (the caller should not count that as a wrong attempt)."""
    to = normalize_e164(to_phone)
    if not to or not verify_configured():
        return None
    try:
        resp = _verify_post("VerificationCheck", {"To": to, "Code": code})
    except requests.RequestException as exc:
        logger.warning("Twilio Verify check unreachable for %s: %s", mask_phone(to), type(exc).__name__)
        return None
    if resp.status_code in (200, 201):
        return (resp.json() or {}).get("status") == "approved"
    # 404 / 20404: the verification expired, was already approved, or never existed.
    # 429 / 60202: too many wrong checks. Both simply mean "this code is not valid".
    if resp.status_code in (404, 429):
        return False
    logger.warning("Twilio Verify check failed for %s: code=%s", mask_phone(to), _provider_code(resp))
    return None
