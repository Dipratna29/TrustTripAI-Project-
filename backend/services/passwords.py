"""
Password hashing and password policy.

New hashes use Argon2id (argon2-cffi defaults: RFC 9106 low-memory profile). Hashes created
by earlier builds (Werkzeug scrypt / pbkdf2, and one legacy plaintext row) still verify, and
`needs_rehash` tells the caller to upgrade them to Argon2id after a successful login.
"""

import re
from typing import Optional

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from werkzeug.security import check_password_hash

_hasher = PasswordHasher()  # Argon2id, time_cost=3, memory_cost=64 MiB, parallelism=4

PASSWORD_MIN = 8
PASSWORD_MAX = 128

# Very common passwords that technically meet the character rules
_COMMON = {
    "password1!", "password@1", "password@123", "passw0rd!", "p@ssw0rd", "p@ssword1", "welcome@123",
    "welcome1!", "admin@123", "qwerty@123", "abc@1234", "india@123", "trusttrip@1", "trusttrip@123",
    "test@1234", "user@1234", "letmein@1", "iloveyou@1", "changeme@1", "summer@2026",
}

# Precomputed so login spends the same time whether or not the username exists
_DUMMY_HASH = _hasher.hash("trusttrip-timing-equalizer")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored: Optional[str], candidate: Optional[str]) -> bool:
    """Constant-time check against Argon2id, Werkzeug scrypt/pbkdf2, or a legacy plaintext value."""
    if not stored or not candidate:
        return False
    if stored.startswith("$argon2"):
        try:
            return _hasher.verify(stored, candidate)
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    if stored.startswith(("scrypt:", "pbkdf2:")):
        try:
            return check_password_hash(stored, candidate)
        except ValueError:
            return False
    # Legacy plaintext row (created before hashing existed): compare in constant time
    import hmac
    return hmac.compare_digest(stored.encode("utf-8"), candidate.encode("utf-8"))


def needs_rehash(stored: Optional[str]) -> bool:
    if not stored or not stored.startswith("$argon2"):
        return True
    try:
        return _hasher.check_needs_rehash(stored)
    except InvalidHashError:
        return True


def burn_verify_time(candidate: str) -> None:
    """Run one Argon2 verification so unknown usernames take as long as wrong passwords."""
    try:
        _hasher.verify(_DUMMY_HASH, candidate or "x")
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        pass


def password_problem(password, username: str = "", confirm=None) -> Optional[str]:
    """Return the first rule the password breaks, or None when it is acceptable."""
    if not isinstance(password, str) or not password:
        return "Password is required."
    if len(password) < PASSWORD_MIN:
        return f"Password must be at least {PASSWORD_MIN} characters."
    if len(password) > PASSWORD_MAX:
        return f"Password must be at most {PASSWORD_MAX} characters."
    if password != password.strip():
        return "Password must not start or end with a space."
    if not re.search(r"[a-z]", password):
        return "Password must include a lowercase letter."
    if not re.search(r"[A-Z]", password):
        return "Password must include an uppercase letter."
    if not re.search(r"\d", password):
        return "Password must include a number."
    if not re.search(r"[^A-Za-z0-9]", password):
        return "Password must include a special character (e.g. ! @ # $)."
    if username and len(username) >= 3 and username.lower() in password.lower():
        return "Password must not contain your username."
    if password.lower() in _COMMON:
        return "This password is too common. Choose a less predictable one."
    if confirm is not None and password != confirm:
        return "Passwords do not match."
    return None
