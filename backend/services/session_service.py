"""
Server-side sessions for the mobile app.

A session token is 256 bits of randomness handed to the client once. Only its SHA-256 hash
is stored (user_sessions.token_hash), so a database leak does not leak usable tokens.
Sessions last at most SESSION_DAYS from sign-in and can be revoked individually (logout),
for all of a user's devices (logout everywhere, password change/reset, admin suspension).

Validated sessions are cached in-process for CACHE_SECONDS to avoid one database round
trip per API call. Revocations evict the local cache immediately; another worker process
may accept a revoked token for at most CACHE_SECONDS.
"""

import hashlib
import logging
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from database import get_supabase

logger = logging.getLogger(__name__)

SESSION_DAYS = 30
CACHE_SECONDS = 15
TOUCH_INTERVAL = timedelta(minutes=10)
TOKEN_PREFIX = "tt_"

_cache: Dict[str, tuple] = {}
_cache_lock = threading.Lock()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(user_id: int, username: str, user_agent: str = "", ip: str = "", supabase=None) -> Dict[str, Any]:
    """Create a session and return {"token", "expires_at", "session_id"}. The token is never stored."""
    sb = supabase or get_supabase()
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    now = _now()
    expires = now + timedelta(days=SESSION_DAYS)
    res = sb.table("user_sessions").insert({
        "user_id": int(user_id),
        "username": str(username),
        "token_hash": hash_token(token),
        "created_at": now.isoformat(),
        "last_used_at": now.isoformat(),
        "expires_at": expires.isoformat(),
        "user_agent": (user_agent or "")[:255] or None,
        "ip_address": (ip or "")[:64] or None,
    }).execute()
    row = (res.data or [{}])[0]
    return {"token": token, "expires_at": expires.isoformat(), "session_id": row.get("id")}


def _cache_get(token_hash: str) -> Optional[Dict[str, Any]]:
    with _cache_lock:
        hit = _cache.get(token_hash)
        if hit and time.monotonic() - hit[1] < CACHE_SECONDS:
            return hit[0]
        _cache.pop(token_hash, None)
    return None


def _cache_put(token_hash: str, session: Dict[str, Any]) -> None:
    with _cache_lock:
        if len(_cache) > 5000:
            _cache.clear()
        _cache[token_hash] = (session, time.monotonic())


def _evict(token_hash: Optional[str] = None, user_id: Optional[int] = None) -> None:
    with _cache_lock:
        if token_hash:
            _cache.pop(token_hash, None)
        if user_id is not None:
            for key in [k for k, (s, _) in _cache.items() if int(s.get("user_id", -1)) == int(user_id)]:
                _cache.pop(key, None)


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def lookup_session(token: Optional[str], supabase=None) -> Optional[Dict[str, Any]]:
    """Return the active session for a token, or None when unknown, revoked or expired."""
    if not token or not token.startswith(TOKEN_PREFIX) or len(token) > 200:
        return None
    token_hash = hash_token(token)
    cached = _cache_get(token_hash)
    if cached:
        if _parse_ts(cached["expires_at"]) > _now():
            return cached
        _evict(token_hash)
        return None

    sb = supabase or get_supabase()
    try:
        res = (
            sb.table("user_sessions")
            .select("id, user_id, username, expires_at, revoked_at, last_used_at")
            .eq("token_hash", token_hash).limit(1).execute()
        )
    except Exception:
        logger.exception("Session lookup failed")
        raise
    row = (res.data or [None])[0]
    if not row or row.get("revoked_at"):
        return None
    now = _now()
    if _parse_ts(row.get("expires_at")) <= now:
        return None

    last_used = _parse_ts(row.get("last_used_at"))
    if not last_used or now - last_used > TOUCH_INTERVAL:
        try:
            sb.table("user_sessions").update({"last_used_at": now.isoformat()}).eq("id", row["id"]).execute()
        except Exception:
            logger.debug("Could not update session last_used_at")

    session = {
        "session_id": row["id"],
        "user_id": int(row["user_id"]),
        "username": str(row["username"]),
        "expires_at": row["expires_at"],
        "token_hash": token_hash,
    }
    _cache_put(token_hash, session)
    return session


def revoke_session(token_hash: str, reason: str = "logout", supabase=None) -> None:
    sb = supabase or get_supabase()
    _evict(token_hash=token_hash)
    sb.table("user_sessions").update({
        "revoked_at": _now().isoformat(),
        "revoked_reason": reason[:40],
    }).eq("token_hash", token_hash).is_("revoked_at", "null").execute()


def revoke_all_sessions(user_id: int, reason: str, except_token_hash: Optional[str] = None, supabase=None) -> int:
    """Revoke every active session of a user (optionally keeping the caller's). Returns how many."""
    sb = supabase or get_supabase()
    res = sb.table("user_sessions").select("id, token_hash").eq("user_id", int(user_id)).is_("revoked_at", "null").execute()
    ids = [r["id"] for r in (res.data or []) if r.get("token_hash") != except_token_hash]
    if ids:
        sb.table("user_sessions").update({
            "revoked_at": _now().isoformat(),
            "revoked_reason": reason[:40],
        }).in_("id", ids).execute()
    _evict(user_id=user_id)
    return len(ids)
