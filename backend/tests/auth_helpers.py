"""
Test-only session tokens for route tests that don't care about the session table.

`issue_token(user_id, username)` returns a token in the production format; importing this
module wraps session_service.lookup_session so these tokens resolve without a database.
Unknown tokens fall through to the real lookup, so tests of the session system itself
(tests/test_auth_api.py) exercise the real code against FakeSupabase.
"""

import secrets
from datetime import datetime, timedelta, timezone

from services import session_service

_TEST_SESSIONS = {}
_real_lookup = getattr(session_service.lookup_session, "_real", session_service.lookup_session)


def issue_token(user_id, username) -> str:
    token = session_service.TOKEN_PREFIX + "test_" + secrets.token_urlsafe(16)
    token_hash = session_service.hash_token(token)
    _TEST_SESSIONS[token_hash] = {
        "session_id": -1,
        "user_id": int(user_id),
        "username": str(username),
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
        "token_hash": token_hash,
    }
    return token


def _lookup(token, supabase=None):
    if token:
        hit = _TEST_SESSIONS.get(session_service.hash_token(token))
        if hit:
            return dict(hit)
    return _real_lookup(token, supabase=supabase)


_lookup._real = _real_lookup
session_service.lookup_session = _lookup
