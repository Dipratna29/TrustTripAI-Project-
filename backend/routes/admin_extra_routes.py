"""
Admin features that connect the admin panel to the mobile app:

  * GET  /api/admin/analytics                    dashboard analytics (period, trends, charts, safety map)
  * CRUD /api/admin/crowd-zones                  monitored places shown on the app's Safety Map / Crowd screens
  * GET  /api/admin/guide-bookings               traveler guide bookings
  * PATCH /api/admin/guide-bookings/<id>         confirm / complete / cancel (traveler gets an in-app + push notification)
  * GET  /api/admin/security/overview            signed-in users, locked accounts, failed sign-ins, phone verification
  * GET  /api/admin/users/<id>/security          a traveler's sessions and lockout state
  * POST /api/admin/users/<id>/unlock            clear a brute-force lockout
  * POST /api/admin/users/<id>/sessions/revoke   sign the traveler out on every device

Every change is written to the audit log.
"""

import logging
import threading
import time
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from database import get_supabase
from services.admin_analytics_service import ALLOWED_DAYS, build_analytics
from services.admin_service import admin_required, log_audit
from services.session_service import revoke_all_sessions

admin_extra_bp = Blueprint("admin_extra", __name__, url_prefix="/api/admin")
logger = logging.getLogger(__name__)

_analytics_cache = {}
_analytics_lock = threading.Lock()
ANALYTICS_TTL = 60

BOOKING_STATUSES = ("Pending", "Booked", "Confirmed", "Completed", "Cancelled")


def _now():
    return datetime.now(timezone.utc)


def _err(message, status=400):
    return jsonify({"success": False, "message": message}), status


# ---------------------------------------------------------------------------
# Analytics
# ---------------------------------------------------------------------------

@admin_extra_bp.route("/analytics", methods=["GET"])
@admin_required()
def analytics():
    days = request.args.get("days", 30, type=int)
    if days not in ALLOWED_DAYS:
        return _err(f"days must be one of {', '.join(map(str, ALLOWED_DAYS))}")
    fresh = request.args.get("refresh") in ("1", "true")
    with _analytics_lock:
        hit = _analytics_cache.get(days)
    if hit and not fresh and time.time() - hit[0] < ANALYTICS_TTL:
        return jsonify({"success": True, "data": hit[1], "cached": True})
    try:
        data = build_analytics(days)
    except Exception:
        logger.exception("Analytics failed")
        return _err("Could not compute analytics right now.", 503)
    with _analytics_lock:
        _analytics_cache[days] = (time.time(), data)
    return jsonify({"success": True, "data": data, "cached": False})


# ---------------------------------------------------------------------------
# Crowd zones (geo_locations)
# ---------------------------------------------------------------------------

def _zone_payload(data, partial=False):
    out, errors = {}, {}
    if not partial or "location_name" in data:
        name = " ".join(str(data.get("location_name") or "").split())[:255]
        if not name:
            errors["location_name"] = "Name is required."
        out["location_name"] = name
    for key, lo, hi in (("latitude", -90, 90), ("longitude", -180, 180)):
        if not partial or key in data:
            try:
                v = float(data.get(key))
                if not lo <= v <= hi:
                    raise ValueError
                out[key] = round(v, 6)
            except (TypeError, ValueError):
                errors[key] = f"{key.capitalize()} must be between {lo} and {hi}."
    for key, lo, hi, default in (("radius_meters", 50, 5000, 500), ("capacity", 1, 1000000, 1000)):
        if not partial or key in data:
            try:
                v = int(data.get(key, default))
                if not lo <= v <= hi:
                    raise ValueError
                out[key] = v
            except (TypeError, ValueError):
                errors[key] = f"{key.replace('_', ' ').capitalize()} must be between {lo} and {hi}."
    if "status" in data:
        status = str(data.get("status") or "").upper()
        if status not in ("ACTIVE", "INACTIVE"):
            errors["status"] = "Status must be ACTIVE or INACTIVE."
        out["status"] = status
    return out, errors


@admin_extra_bp.route("/crowd-zones", methods=["GET"])
@admin_required(permission="facilities:read")
def list_crowd_zones():
    from services.crowd_service import get_locations_with_counts
    sb = get_supabase()
    try:
        rows = sb.table("geo_locations").select("*").order("location_id").execute().data or []
        live = {z.get("location_id"): z for z in (get_locations_with_counts() or [])}
    except Exception:
        logger.exception("Crowd zones list failed")
        return _err("Could not load crowd zones.", 503)
    for r in rows:
        z = live.get(r.get("location_id")) or {}
        r["crowd_count"] = z.get("crowd_count", 0)
        r["occupancy_percentage"] = z.get("occupancy_percentage", 0)
        r["crowd_status"] = z.get("crowd_status", "LOW")
    return jsonify({"success": True, "data": rows})


@admin_extra_bp.route("/crowd-zones", methods=["POST"])
@admin_required(permission="facilities:write")
def create_crowd_zone():
    payload, errors = _zone_payload(request.get_json(silent=True) or {})
    if errors:
        return jsonify({"success": False, "message": next(iter(errors.values())), "errors": errors}), 400
    payload.setdefault("status", "ACTIVE")
    res = get_supabase().table("geo_locations").insert(payload).execute()
    row = (res.data or [{}])[0]
    log_audit(request.admin_user, "CROWD_ZONE_CREATED", "geo_locations", str(row.get("location_id")),
              f"Created crowd zone {payload['location_name']}", payload)
    return jsonify({"success": True, "data": row}), 201


@admin_extra_bp.route("/crowd-zones/<int:zone_id>", methods=["PUT", "PATCH"])
@admin_required(permission="facilities:write")
def update_crowd_zone(zone_id):
    payload, errors = _zone_payload(request.get_json(silent=True) or {}, partial=True)
    if errors:
        return jsonify({"success": False, "message": next(iter(errors.values())), "errors": errors}), 400
    if not payload:
        return _err("Nothing to update.")
    res = get_supabase().table("geo_locations").update(payload).eq("location_id", zone_id).execute()
    if not res.data:
        return _err("Crowd zone not found.", 404)
    log_audit(request.admin_user, "CROWD_ZONE_UPDATED", "geo_locations", str(zone_id), f"Updated crowd zone #{zone_id}", payload)
    return jsonify({"success": True, "data": res.data[0]})


@admin_extra_bp.route("/crowd-zones/<int:zone_id>", methods=["DELETE"])
@admin_required(permission="facilities:write")
def delete_crowd_zone(zone_id):
    sb = get_supabase()
    # Keep history rows valid: detach pings that point at this zone before deleting it
    try:
        sb.table("user_locations").update({"location_id": None}).eq("location_id", zone_id).execute()
    except Exception:
        pass
    res = sb.table("geo_locations").delete().eq("location_id", zone_id).execute()
    if not res.data:
        return _err("Crowd zone not found.", 404)
    log_audit(request.admin_user, "CROWD_ZONE_DELETED", "geo_locations", str(zone_id), f"Deleted crowd zone #{zone_id}")
    return jsonify({"success": True})


# ---------------------------------------------------------------------------
# Guide bookings
# ---------------------------------------------------------------------------

@admin_extra_bp.route("/guide-bookings", methods=["GET"])
@admin_required(permission="guides:read")
def list_guide_bookings():
    sb = get_supabase()
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(100, max(5, request.args.get("page_size", 20, type=int)))
    status = request.args.get("status")
    search = (request.args.get("search") or "").strip()
    q = sb.table("guide_bookings").select("*", count="exact")
    if status and status != "ALL":
        q = q.eq("status", status)
    if search:
        q = q.ilike("username", f"%{search.replace('%', '').replace('_', '')}%")
    res = q.order("created_at", desc=True).range((page - 1) * page_size, page * page_size - 1).execute()
    rows = res.data or []
    ids = sorted({r.get("guide_id") for r in rows if r.get("guide_id") is not None})
    names = {}
    if ids:
        names = {g["g_id"]: g for g in sb.table("guide").select("g_id, name, languages, rating").in_("g_id", ids).execute().data or []}
    for r in rows:
        g = names.get(r.get("guide_id")) or {}
        r["guide_name"] = g.get("name") or f"Guide #{r.get('guide_id')}"
        r["guide_languages"] = g.get("languages")
        r["reference"] = f"GB-{r['id']}"
    total = res.count or 0
    return jsonify({"success": True, "data": rows, "total": total, "page": page, "page_size": page_size,
                    "total_pages": max(1, -(-total // page_size))})


@admin_extra_bp.route("/guide-bookings/<int:booking_id>", methods=["PATCH"])
@admin_required(permission="guides:write")
def update_guide_booking(booking_id):
    data = request.get_json(silent=True) or {}
    status = str(data.get("status") or "").strip().capitalize()
    if status not in BOOKING_STATUSES:
        return _err(f"Status must be one of: {', '.join(BOOKING_STATUSES)}.")
    sb = get_supabase()
    current = (sb.table("guide_bookings").select("*").eq("id", booking_id).limit(1).execute().data or [None])[0]
    if not current:
        return _err("Booking not found.", 404)
    sb.table("guide_bookings").update({"status": status}).eq("id", booking_id).execute()

    # Keep the guide's availability in the app in step (same rule as the app's own cancel)
    guide_id = current.get("guide_id")
    if guide_id is not None:
        try:
            if status in ("Completed", "Cancelled"):
                others = (sb.table("guide_bookings").select("id").eq("guide_id", guide_id)
                          .in_("status", ["Booked", "Confirmed", "booked", "confirmed"]).execute().data or [])
                if not [o for o in others if o["id"] != booking_id]:
                    sb.table("guide").update({"status": "Available"}).eq("g_id", guide_id).execute()
            elif status in ("Booked", "Confirmed"):
                sb.table("guide").update({"status": "Booked"}).eq("g_id", guide_id).execute()
        except Exception:
            logger.warning("Could not update availability of guide %s", guide_id)

    log_audit(request.admin_user, "GUIDE_BOOKING_STATUS", "guide_bookings", str(booking_id),
              f"Booking GB-{booking_id} changed from {current.get('status')} to {status}",
              {"from": current.get("status"), "to": status})

    # Tell the traveler in the app (in-app notification + push when a device is registered)
    notified = False
    try:
        user = (sb.table("users").select("user_id").eq("username", current.get("username")).limit(1).execute().data or [None])[0]
        guide = (sb.table("guide").select("name").eq("g_id", current.get("guide_id")).limit(1).execute().data or [{}])[0]
        if user:
            from services.notification_service import send_notification_to_user
            when = f" for {current.get('booking_date')}" if current.get("booking_date") else ""
            send_notification_to_user(
                user_id=int(user["user_id"]),
                notification_type="guide_booking_update",
                notification_data={
                    "title": f"Guide booking {status.lower()}",
                    "body": f"Your booking GB-{booking_id} with {guide.get('name') or 'your guide'}{when} is now {status.lower()}.",
                    "data": {"type": "guide", "screen": "Guide", "booking_id": booking_id, "status": status},
                },
            )
            notified = True
    except Exception:
        logger.warning("Could not notify traveler about booking %s", booking_id)
    return jsonify({"success": True, "data": {**current, "status": status}, "traveler_notified": notified})


# ---------------------------------------------------------------------------
# Account security
# ---------------------------------------------------------------------------

def _mask_ip(ip):
    if not ip:
        return None
    if "." in ip:
        parts = ip.split(".")
        return ".".join(parts[:2] + ["x", "x"]) if len(parts) == 4 else "hidden"
    return ip.split(":")[0] + ":…" if ":" in ip else "hidden"


def _device(ua):
    ua = (ua or "").lower()
    if not ua:
        return "Unknown device"
    if "okhttp" in ua or "android" in ua:
        return "Android app"
    if "iphone" in ua or "ios" in ua:
        return "iPhone"
    if "python" in ua or "curl" in ua:
        return "Script / API client"
    return "Browser"


@admin_extra_bp.route("/security/overview", methods=["GET"])
@admin_required(permission="users:read")
def security_overview():
    sb = get_supabase()
    now = _now()
    try:
        sessions = (sb.table("user_sessions").select("user_id, username, created_at, last_used_at, user_agent")
                    .is_("revoked_at", "null").gte("expires_at", now.isoformat()).order("last_used_at", desc=True)
                    .limit(2000).execute().data or [])
        users = (sb.table("users").select("user_id, username, name, status, failed_login_count, locked_until, phone_verified, last_login_at")
                 .limit(10000).execute().data or [])
    except Exception:
        logger.exception("Security overview failed")
        return _err("Could not load security data.", 503)

    per_user = {}
    for s in sessions:
        u = per_user.setdefault(s["user_id"], {"user_id": s["user_id"], "username": s.get("username"), "sessions": 0,
                                               "last_active": s.get("last_used_at"), "devices": set()})
        u["sessions"] += 1
        u["devices"].add(_device(s.get("user_agent")))
    signed_in = [{**v, "devices": sorted(v["devices"])} for v in per_user.values()]
    signed_in.sort(key=lambda v: str(v["last_active"] or ""), reverse=True)

    def locked(u):
        try:
            return u.get("locked_until") and datetime.fromisoformat(str(u["locked_until"]).replace("Z", "+00:00")) > now
        except ValueError:
            return False

    return jsonify({"success": True, "data": {
        "active_sessions": len(sessions),
        "signed_in_users": signed_in[:100],
        "locked_accounts": [{k: u.get(k) for k in ("user_id", "username", "name", "locked_until")} for u in users if locked(u)],
        "failed_sign_ins": sorted(
            [{k: u.get(k) for k in ("user_id", "username", "name", "failed_login_count")} for u in users if (u.get("failed_login_count") or 0) > 0],
            key=lambda u: -u["failed_login_count"])[:50],
        "phone_verified": sum(1 for u in users if u.get("phone_verified")),
        "users_total": len(users),
        "suspended": sum(1 for u in users if str(u.get("status") or "ACTIVE").upper() != "ACTIVE"),
    }})


@admin_extra_bp.route("/users/<int:user_id>/security", methods=["GET"])
@admin_required(permission="users:read")
def user_security(user_id):
    sb = get_supabase()
    user = (sb.table("users").select("user_id, username, failed_login_count, locked_until, phone_verified, phone_verified_at, password_changed_at, last_login_at, email")
            .eq("user_id", user_id).limit(1).execute().data or [None])[0]
    if not user:
        return _err("User not found.", 404)
    rows = (sb.table("user_sessions").select("id, created_at, last_used_at, expires_at, revoked_at, revoked_reason, user_agent, ip_address")
            .eq("user_id", user_id).order("created_at", desc=True).limit(30).execute().data or [])
    now = _now().isoformat()
    sessions = [{
        "id": s["id"], "created_at": s.get("created_at"), "last_used_at": s.get("last_used_at"), "expires_at": s.get("expires_at"),
        "active": not s.get("revoked_at") and str(s.get("expires_at") or "") > now,
        "revoked_at": s.get("revoked_at"), "revoked_reason": s.get("revoked_reason"),
        "device": _device(s.get("user_agent")), "ip": _mask_ip(s.get("ip_address")),
    } for s in rows]
    return jsonify({"success": True, "data": {**user, "sessions": sessions}})


@admin_extra_bp.route("/users/<int:user_id>/unlock", methods=["POST"])
@admin_required(permission="users:write")
def unlock_user(user_id):
    res = get_supabase().table("users").update({"failed_login_count": 0, "locked_until": None}).eq("user_id", user_id).execute()
    if not res.data:
        return _err("User not found.", 404)
    log_audit(request.admin_user, "USER_UNLOCKED", "users", str(user_id), f"Cleared sign-in lockout for user #{user_id}")
    return jsonify({"success": True, "message": "Account unlocked."})


@admin_extra_bp.route("/users/<int:user_id>/sessions/revoke", methods=["POST"])
@admin_required(permission="users:write")
def revoke_user_sessions(user_id):
    count = revoke_all_sessions(user_id, "admin_revoked")
    log_audit(request.admin_user, "USER_SESSIONS_REVOKED", "users", str(user_id),
              f"Signed user #{user_id} out of {count} session(s)", {"revoked": count})
    return jsonify({"success": True, "message": f"Signed out of {count} session(s).", "revoked": count})
