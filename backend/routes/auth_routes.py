import logging

from flask import Blueprint, g, jsonify, request

from services import session_service
from services.auth_service import AuthError, change_password, get_user, login_user, public_user, register_user
from services.auth_tokens import require_user
from services.password_reset_service import (
    PasswordResetError,
    complete_reset,
    confirm_phone_verification,
    confirm_reset,
    request_phone_verification,
    request_reset,
    verify_reset_code,
)

auth_bp = Blueprint("auth", __name__)
logger = logging.getLogger(__name__)


def _client_ip():
    # ProxyFix (TRUST_PROXY=true) already rewrites remote_addr from the trusted proxy header
    return request.remote_addr or ""


def _user_agent():
    return (request.headers.get("User-Agent") or "")[:255]


def _error(err):
    body = {"success": False, "message": str(err), "error": getattr(err, "code", "") or "error"}
    if getattr(err, "errors", None):
        body["errors"] = err.errors
    retry = getattr(err, "retry_after", None)
    resp = jsonify({**body, **({"retry_after": retry} if retry else {})})
    resp.status_code = err.status
    if retry:
        resp.headers["Retry-After"] = str(retry)
    return resp


def _server_error(message):
    return jsonify({"success": False, "error": "server_error", "message": message}), 500


def _session_payload(result, message):
    session = result["session"]
    return {
        "success": True,
        "message": message,
        "token": session["token"],
        "expires_at": session["expires_at"],
        "user": result["user"],
    }


# ---------------------------------------------------------------------------
# Registration / sign in / sign out
# ---------------------------------------------------------------------------

@auth_bp.route("/register", methods=["POST"])
@auth_bp.route("/auth/register", methods=["POST"])
def register():
    try:
        result = register_user(request.get_json(silent=True) or {}, _client_ip(), _user_agent())
    except AuthError as err:
        return _error(err)
    except Exception:
        logger.exception("Registration failed")
        return _server_error("Registration failed. Please try again later.")
    body = _session_payload(result, "Your account has been created.")
    body.update({"sms_sent": result["sms_sent"], "sms_status": result["sms_status"]})
    return jsonify(body), 201


@auth_bp.route("/login", methods=["POST"])
@auth_bp.route("/auth/login", methods=["POST"])
def login():
    try:
        result = login_user(request.get_json(silent=True) or {}, _client_ip(), _user_agent())
    except AuthError as err:
        return _error(err)
    except Exception:
        logger.exception("Login failed")
        return _server_error("Sign-in failed. Please try again later.")
    return jsonify(_session_payload(result, "Signed in successfully.")), 200


@auth_bp.route("/auth/session", methods=["GET"])
@require_user
def current_session():
    """Restore a session on app start: returns the signed-in user or 401."""
    user = get_user(g.user_id)
    if not user:
        session_service.revoke_session(g.session["token_hash"], "user_missing")
        return jsonify({"success": False, "error": "unauthorized", "message": "Please sign in again."}), 401
    status = str(user.get("status") or "ACTIVE").upper()
    if status != "ACTIVE" or user.get("is_deleted"):
        session_service.revoke_all_sessions(g.user_id, "account_blocked")
        return jsonify({
            "success": False, "error": "account_blocked",
            "message": f"Your account has been {status.lower()}. Please contact support@trusttrip.com.",
        }), 403
    return jsonify({"success": True, "user": public_user(user), "expires_at": g.session["expires_at"]})


@auth_bp.route("/auth/logout", methods=["POST"])
@require_user
def logout():
    session_service.revoke_session(g.session["token_hash"], "logout")
    return jsonify({"success": True, "message": "Signed out."})


@auth_bp.route("/auth/logout-all", methods=["POST"])
@require_user
def logout_all():
    count = session_service.revoke_all_sessions(g.user_id, "logout_all")
    return jsonify({"success": True, "message": "Signed out on all devices.", "revoked": count})


@auth_bp.route("/auth/password/change", methods=["POST"])
@require_user
def password_change():
    data = request.get_json(silent=True) or {}
    try:
        revoked = change_password(
            g.user_id, data.get("current_password"), data.get("new_password"),
            data.get("confirm_password"), keep_token_hash=g.session["token_hash"],
        )
    except AuthError as err:
        return _error(err)
    except Exception:
        logger.exception("Password change failed")
        return _server_error("Could not change the password. Please try again later.")
    return jsonify({
        "success": True,
        "message": "Password changed. You've been signed out on your other devices.",
        "revoked_sessions": revoked,
    })


# ---------------------------------------------------------------------------
# Password reset by SMS code
# ---------------------------------------------------------------------------

def _reset_identifier(data):
    return str(data.get("email") or data.get("phone") or data.get("identifier") or "")


@auth_bp.route("/auth/password-reset/request", methods=["POST"])
def password_reset_request():
    data = request.get_json(silent=True) or {}
    try:
        result = request_reset(_reset_identifier(data), _client_ip())
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Password reset request failed")
        return _server_error("Could not process the request. Please try again later.")
    return jsonify({"success": True, **result}), 200


@auth_bp.route("/auth/password-reset/verify", methods=["POST"])
def password_reset_verify():
    data = request.get_json(silent=True) or {}
    try:
        token = verify_reset_code(_reset_identifier(data), str(data.get("code") or ""), _client_ip())
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Password reset verify failed")
        return _server_error("Could not verify the code. Please try again later.")
    return jsonify({"success": True, "message": "Code verified. Choose a new password.", "reset_token": token})


@auth_bp.route("/auth/password-reset/complete", methods=["POST"])
def password_reset_complete():
    data = request.get_json(silent=True) or {}
    try:
        complete_reset(str(data.get("reset_token") or ""), data.get("new_password") or "", data.get("confirm_password"))
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Password reset complete failed")
        return _server_error("Could not reset the password. Please try again later.")
    return jsonify({"success": True, "message": "Your password has been changed. Sign in with your new password."})


@auth_bp.route("/auth/password-reset/confirm", methods=["POST"])
def password_reset_confirm():
    """One-step reset kept for app 1.1.0 (code + new password in one request)."""
    data = request.get_json(silent=True) or {}
    try:
        confirm_reset(_reset_identifier(data), str(data.get("code") or ""), data.get("new_password") or "", _client_ip())
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Password reset confirm failed")
        return _server_error("Could not reset the password. Please try again later.")
    return jsonify({"success": True, "message": "Your password has been changed. Sign in with your new password."}), 200


# ---------------------------------------------------------------------------
# Phone verification (signed in)
# ---------------------------------------------------------------------------

@auth_bp.route("/auth/phone/verify/request", methods=["POST"])
@require_user
def phone_verify_request():
    try:
        result = request_phone_verification(g.user_id)
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Phone verification request failed")
        return _server_error("Could not send the code. Please try again later.")
    return jsonify({"success": True, **result})


@auth_bp.route("/auth/phone/verify/confirm", methods=["POST"])
@require_user
def phone_verify_confirm():
    data = request.get_json(silent=True) or {}
    try:
        result = confirm_phone_verification(g.user_id, str(data.get("code") or ""))
    except PasswordResetError as err:
        return _error(err)
    except Exception:
        logger.exception("Phone verification failed")
        return _server_error("Could not verify the number. Please try again later.")
    return jsonify({"success": True, "message": "Your mobile number is verified.", **result})
