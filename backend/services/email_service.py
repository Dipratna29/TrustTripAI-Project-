"""
TrustTrip transactional email (password-reset codes) through the Brevo HTTP API.

Environment:
  BREVO_API_KEY     - Brevo → SMTP & API → API keys (starts with "xkeysib-")
  EMAIL_FROM        - a sender address verified in Brevo (Senders, domains & IPs)
  EMAIL_FROM_NAME   - display name, default "TrustTrip"

Brevo's HTTPS API is used instead of SMTP because free hosting plans often block SMTP ports.
Without configuration, development logs that an email would have been sent (the code itself only
when EMAIL_DEV_LOG_CODES=true and ENVIRONMENT=development); production reports "not_configured"
and raises an admin alert. A result is `sent=True` only when Brevo accepted the message.
"""

import html
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

import requests

logger = logging.getLogger(__name__)

BREVO_URL = "https://api.brevo.com/v3/smtp/email"
TIMEOUT_SECONDS = 10


@dataclass
class EmailResult:
    sent: bool
    status: str  # sent | simulated | not_configured | failed
    provider_id: Optional[str] = None
    error: Optional[str] = None


def _cfg():
    return {
        "key": os.environ.get("BREVO_API_KEY", "").strip(),
        "from": os.environ.get("EMAIL_FROM", "").strip(),
        "name": os.environ.get("EMAIL_FROM_NAME", "").strip() or "TrustTrip",
        "env": os.environ.get("ENVIRONMENT", "development").strip().lower(),
    }


def email_configured() -> bool:
    c = _cfg()
    return bool(c["key"] and c["from"])


def validate_configuration() -> Optional[str]:
    """A human-readable configuration problem, or None when email can be sent (or simulated in development)."""
    c = _cfg()
    if email_configured():
        return None if "@" in c["from"] else "EMAIL_FROM must be an email address verified in Brevo"
    if c["env"] == "production":
        return "Email is not configured (BREVO_API_KEY, EMAIL_FROM)"
    return None


def mask_email(email: str) -> str:
    local, _, domain = (email or "").partition("@")
    if not domain:
        return "***"
    return f"{local[:2]}***@{domain}"


def _alert_failure(result: EmailResult, purpose: str) -> None:
    try:
        from services.admin_event_service import record_system_event
        hour = datetime.now(timezone.utc).strftime("%Y%m%d%H")
        reason = result.error or result.status
        record_system_event(
            "integration.email_failed",
            "Email delivery failing",
            f"{purpose} email could not be delivered ({reason}). Check the Brevo API key and sender address.",
            dedup_key=f"email_failed:{reason}:{hour}",
            severity="WARNING",
            metadata={"channel": "email", "provider": "brevo", "error_code": reason, "status": result.status,
                      "component": purpose},
        )
    except Exception:
        logger.debug("Email failure alert not recorded")


def send_email(to_email: str, subject: str, text: str, html_body: str, purpose: str = "general",
               to_name: Optional[str] = None) -> EmailResult:
    c = _cfg()
    if not email_configured():
        if c["env"] == "production":
            result = EmailResult(False, "not_configured", error="Brevo is not configured")
            _alert_failure(result, purpose)
            return result
        logger.info("[EMAIL SIMULATED] %s email to %s (not delivered)", purpose, mask_email(to_email))
        if c["env"] == "development" and os.environ.get("EMAIL_DEV_LOG_CODES", "").strip().lower() == "true":
            logger.warning("[EMAIL SIMULATED - DEVELOPMENT ONLY] to %s: %s", mask_email(to_email), text)
        return EmailResult(False, "simulated")

    recipient = {"email": to_email}
    if to_name:
        recipient["name"] = to_name
    payload = {
        "sender": {"name": c["name"], "email": c["from"]},
        "to": [recipient],
        "subject": subject,
        "textContent": text,
        "htmlContent": html_body,
        "tags": [purpose.replace(" ", "_")],
    }
    try:
        resp = requests.post(BREVO_URL, json=payload, timeout=TIMEOUT_SECONDS, headers={
            "api-key": c["key"], "accept": "application/json", "content-type": "application/json",
        })
    except requests.RequestException as exc:
        result = EmailResult(False, "failed", error="timeout" if isinstance(exc, requests.Timeout) else type(exc).__name__)
        logger.warning("Brevo unreachable sending %s email to %s: %s", purpose, mask_email(to_email), result.error)
        _alert_failure(result, purpose)
        return result

    if resp.status_code in (200, 201, 202):
        try:
            message_id = (resp.json() or {}).get("messageId")
        except ValueError:
            message_id = None
        logger.info("Brevo accepted %s email to %s", purpose, mask_email(to_email))
        return EmailResult(True, "sent", provider_id=message_id)

    try:
        code = str((resp.json() or {}).get("code") or resp.status_code)
    except ValueError:
        code = str(resp.status_code)
    logger.warning("Brevo rejected %s email to %s: code=%s", purpose, mask_email(to_email), code)
    result = EmailResult(False, "failed", error=f"provider_error_{code}")
    _alert_failure(result, purpose)
    return result


def send_reset_code_email(to_email: str, user_name: Optional[str], code: str, minutes: int) -> EmailResult:
    first = (user_name or "").split()[0] if (user_name or "").strip() else "there"
    subject = f"Your TrustTrip password reset code: {code}"
    text = (
        f"Hi {first},\n\n"
        f"Your TrustTrip password reset code is {code}. It expires in {minutes} minutes.\n\n"
        "If you didn't ask to reset your password, you can ignore this email; your password stays the same.\n"
        "Never share this code with anyone. TrustTrip will never ask you for it.\n\n"
        "— TrustTrip"
    )
    safe_first = html.escape(first)
    html_body = f"""<!doctype html>
<html><body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px">
    <tr><td>
      <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#00a37a">TrustTrip</p>
      <p style="margin:0 0 20px;font-size:16px">Hi {safe_first},</p>
      <p style="margin:0 0 12px;font-size:15px">Use this code to reset your password:</p>
      <p style="margin:0 0 12px;font-size:34px;font-weight:bold;letter-spacing:8px">{code}</p>
      <p style="margin:0 0 20px;font-size:14px;color:#475569">It expires in {minutes} minutes and works once.</p>
      <p style="margin:0;font-size:13px;color:#64748b">If you didn't ask to reset your password, ignore this email; your password stays the same.
      Never share this code. TrustTrip will never ask you for it.</p>
    </td></tr>
  </table>
</body></html>"""
    return send_email(to_email, subject, text, html_body, purpose="password reset", to_name=user_name)
