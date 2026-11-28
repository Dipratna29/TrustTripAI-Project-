"""
Input validation shared by registration and profile updates. Each validator returns
(clean_value, error_message). The mobile app applies the same rules for inline messages;
the API is the authority.
"""

import re
import unicodedata
from typing import Optional, Tuple

import phonenumbers

USERNAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.]{2,29}$")
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$")
COUNTRY_CODE_RE = re.compile(r"^\+?[1-9]\d{0,3}$")
EMERGENCY_RE = re.compile(r"^\+?[0-9][0-9 \-]{1,18}[0-9]$")
RESERVED_USERNAMES = {"admin", "administrator", "root", "support", "trusttrip", "system", "null", "undefined", "me"}

Result = Tuple[Optional[str], Optional[str]]


def clean_text(value, max_len: int) -> str:
    """Trim, collapse whitespace and drop control characters."""
    if value is None:
        return ""
    text = "".join(ch for ch in str(value) if unicodedata.category(ch)[0] != "C" or ch == " ")
    return re.sub(r"\s+", " ", text).strip()[:max_len]


def validate_username(value) -> Result:
    username = str(value or "").strip()
    if not username:
        return None, "Username is required."
    if not USERNAME_RE.match(username):
        return None, "Username must be 3-30 characters, start with a letter, and use only letters, numbers, _ or ."
    if ".." in username or username.endswith("."):
        return None, "Username cannot end with a dot or contain two dots in a row."
    if username.lower() in RESERVED_USERNAMES:
        return None, "This username is reserved. Please choose another."
    return username, None


def validate_full_name(value) -> Result:
    name = clean_text(value, 120)
    if not name:
        return None, "Full name is required."
    if len(name) < 2 or len(name) > 80:
        return None, "Full name must be 2-80 characters."
    for ch in name:
        # Combining marks (category M*) are part of names in Indic scripts, e.g. "आशा"
        if not (ch.isalpha() or unicodedata.category(ch).startswith("M") or ch in " .'-"):
            return None, "Full name can contain only letters, spaces, apostrophes, dots and hyphens."
    if sum(ch.isalpha() for ch in name) < 2:
        return None, "Please enter your real full name."
    return name, None


def validate_email(value, required: bool = True) -> Result:
    email = str(value or "").strip().lower()
    if not email:
        return (None, "Email address is required.") if required else (None, None)
    if len(email) > 254 or not EMAIL_RE.match(email) or ".." in email:
        return None, "Enter a valid email address, e.g. name@example.com."
    return email, None


def validate_phone(country_code, number, required: bool = True) -> Tuple[Optional[dict], Optional[str]]:
    """
    Accepts a country code (+91) plus a national number, or a full international number in
    `number`. Returns {"country_code", "phone_number", "e164"} when the number is valid for
    its country (libphonenumber rules).
    """
    raw = str(number or "").strip()
    code = str(country_code or "").strip()
    if not raw:
        return (None, "Mobile number is required.") if required else (None, None)
    if code and not COUNTRY_CODE_RE.match(code):
        return None, "Select a valid country code."
    digits = re.sub(r"[\s\-().]", "", raw)
    if digits.startswith("00"):
        digits = "+" + digits[2:]
    if not digits.startswith("+"):
        if not code:
            return None, "Include the country code, e.g. +91 98765 43210."
        digits = f"+{code.lstrip('+')}{digits.lstrip('0')}"
    if not re.fullmatch(r"\+\d{6,15}", digits):
        return None, "Enter a valid mobile number with country code."
    try:
        parsed = phonenumbers.parse(digits, None)
    except phonenumbers.NumberParseException:
        return None, "Enter a valid mobile number with country code."
    if not phonenumbers.is_valid_number(parsed):
        return None, "This mobile number is not valid for the selected country."
    number_type = phonenumbers.number_type(parsed)
    if number_type not in (
        phonenumbers.PhoneNumberType.MOBILE,
        phonenumbers.PhoneNumberType.FIXED_LINE_OR_MOBILE,
        phonenumbers.PhoneNumberType.UNKNOWN,
    ):
        return None, "Enter a mobile number that can receive SMS."
    e164 = phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164)
    return {
        "country_code": f"+{parsed.country_code}",
        "phone_number": str(parsed.national_number),
        "e164": e164,
    }, None


def normalize_phone_lookup(value) -> Optional[str]:
    """Best-effort E.164 form of a user-typed phone (for lookups only; no validity judgement)."""
    raw = re.sub(r"[\s\-().]", "", str(value or ""))
    if not raw:
        return None
    if raw.startswith("00"):
        raw = "+" + raw[2:]
    if not raw.startswith("+"):
        return None
    return raw if re.fullmatch(r"\+\d{6,15}", raw) else None


def validate_optional_text(value, label: str, max_len: int) -> Result:
    text = clean_text(value, max_len + 1)
    if len(text) > max_len:
        return None, f"{label} must be at most {max_len} characters."
    return text, None


def validate_country(value) -> Result:
    text = clean_text(value, 61)
    if not text:
        return "", None
    if len(text) > 60 or not all(ch.isalpha() or ch in " .'-()" for ch in text):
        return None, "Nationality can contain only letters and spaces."
    return text, None


def validate_emergency_contact(value) -> Result:
    text = clean_text(value, 25)
    if not text:
        return "", None
    if not EMERGENCY_RE.match(text):
        return None, "Emergency contact must be a phone number, e.g. +91 98765 43210 or 112."
    return text, None
