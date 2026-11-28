import logging

from flask import Blueprint, g, jsonify, request

from services.auth_tokens import require_user
from services.dashboard_service import dashboard_summary, home_summary

dashboard_bp = Blueprint("dashboard", __name__)
logger = logging.getLogger(__name__)


def _with_retry(fn, *args):
    """Retry once when Supabase drops an idle pooled connection ("Server disconnected")."""
    try:
        return fn(*args)
    except Exception as exc:
        if type(exc).__name__ not in ("RemoteProtocolError", "ConnectError", "ReadError", "WriteError", "ConnectTimeout"):
            raise
        logger.info("Transient database connection error (%s); retrying once", type(exc).__name__)
        return fn(*args)


@dashboard_bp.route("/home/summary", methods=["GET"])
@require_user
def get_home_summary():
    try:
        return jsonify({"success": True, **_with_retry(home_summary, g.user_id)})
    except Exception:
        logger.exception("Home summary failed")
        return jsonify({"success": False, "message": "Couldn't load your safety status. Pull to refresh."}), 503


@dashboard_bp.route("/dashboard/summary", methods=["GET"])
@require_user
def get_dashboard_summary():
    try:
        offset = request.args.get("activity_offset", 0, type=int)
        limit = request.args.get("activity_limit", 15, type=int)
        return jsonify({"success": True, **_with_retry(dashboard_summary, g.user_id, g.username, offset, limit)})
    except Exception:
        logger.exception("Dashboard summary failed")
        return jsonify({"success": False, "message": "Couldn't load your activity. Pull to refresh."}), 503
