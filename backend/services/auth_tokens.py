"""
Request authentication for the TrustTrip mobile API.

Clients send `Authorization: Bearer <session token>` (issued by /login or /register).
The token is checked against user_sessions on the server (see services.session_service),
so logout, "sign out everywhere", password changes/resets and admin suspensions take
effect immediately. Protected routes use @require_user and the ownership helpers so a
client can only read or modify its own data.

Error responses keep the shape the app's 401 handler expects:
  {"success": false, "error": "unauthorized", "message": ...}
"""

import logging
from functools import wraps
from typing import Any, Dict, Optional

from flask import g, jsonify, request

from services import session_service

logger = logging.getLogger(__name__)


def _token_from_request() -> Optional[str]:
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip() or None
    return None


def _unauthorized(message: str = "Please sign in again to continue."):
    return jsonify({"success": False, "error": "unauthorized", "message": message}), 401


def _forbidden():
    return jsonify({"success": False, "error": "forbidden", "message": "You are not allowed to access this resource."}), 403


def _unavailable():
    return jsonify({"success": False, "error": "unavailable", "message": "Sign-in service is temporarily unavailable. Please try again."}), 503


def current_session() -> Optional[Dict[str, Any]]:
    """Validate the bearer token without failing the request. Returns the session or None."""
    token = _token_from_request()
    if not token:
        return None
    try:
        return session_service.lookup_session(token)
    except Exception:
        return None


def authenticate_request():
    """Validate the bearer token; sets g.user_id / g.username / g.session. Returns an error response or None."""
    if request.method == "OPTIONS":
        return None
    token = _token_from_request()
    if not token:
        return _unauthorized()
    try:
        session = session_service.lookup_session(token)
    except Exception:
        return _unavailable()
    if not session:
        return _unauthorized("Your session has expired. Please sign in again.")
    g.session = session
    g.user_id = int(session["user_id"])
    g.username = str(session["username"])
    return None


def require_user(fn):
    """Reject the request unless it carries a valid session token. Sets g.user_id / g.username."""

    @wraps(fn)
    def wrapper(*args, **kwargs):
        error = authenticate_request()
        if error:
            return error
        return fn(*args, **kwargs)

    return wrapper


def owns_user_id(user_id: Any) -> bool:
    try:
        return int(user_id) == int(g.user_id)
    except (TypeError, ValueError, AttributeError):
        return False


def owns_username(username: Any) -> bool:
    return bool(username) and str(username) == getattr(g, "username", None)


def forbidden_response():
    return _forbidden()
