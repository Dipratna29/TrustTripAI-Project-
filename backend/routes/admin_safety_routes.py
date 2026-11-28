"""
Safety Map Manager (admin): every spot the app's Safety Map shows, in one place.

  GET    /api/admin/safety-spots                  admin zones, automatic zones (incl. hidden), SOS, complaints,
                                                  facilities and crowd zones with coordinates (last 90 days)
  POST   /api/admin/safety-zones                  mark a danger / caution zone (shown in the app with the reason)
  PATCH  /api/admin/safety-zones/<id>             edit / activate / deactivate it
  DELETE /api/admin/safety-zones/<id>             remove it
  POST   /api/admin/safety-zones/hidden           hide an automatic zone (e.g. caused by test data)
  DELETE /api/admin/safety-zones/hidden/<cell>    show it again

SOS alerts, complaints, facilities and crowd zones are changed through their existing admin
endpoints (PATCH /sos/<id>, PATCH /complaints/<id>, /facilities, /crowd-zones).
"""

import logging
import re
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request

from database import get_supabase
from services.admin_service import admin_required, log_audit
from services.safety_zones_service import WINDOW_DAYS, admin_zones, all_report_zones

admin_safety_bp = Blueprint("admin_safety", __name__, url_prefix="/api/admin")
logger = logging.getLogger(__name__)

CELL_ID_RE = re.compile(r"^cell:-?\d{1,6}:-?\d{1,6}$")


def _now():
    return datetime.now(timezone.utc)


def _err(message, status=400):
    return jsonify({"success": False, "message": message}), status


def _admin_name():
    a = getattr(request, "admin_user", None) or {}
    return str(a.get("email") or a.get("full_name") or a.get("id") or "")[:255]


@admin_safety_bp.route("/safety-spots", methods=["GET"])
@admin_required(permission="facilities:read")
def safety_spots():
    sb = get_supabase()
    now = _now()
    since = (now - timedelta(days=WINDOW_DAYS)).isoformat()
    try:
        sos = (sb.table("sos_incidents").select("id, status, emergency_type, username, latitude, longitude, location_name, created_at")
               .gte("created_at", since).order("created_at", desc=True).limit(2000).execute().data or [])
        complaints = (sb.table("complaints").select("id, category, status, username, latitude, longitude, created_at")
                      .gte("created_at", since).order("created_at", desc=True).limit(2000).execute().data or [])
        facilities = (sb.table("facilities").select("id, name, category, latitude, longitude, is_verified, status, phone, address")
                      .limit(2000).execute().data or [])
        crowd = sb.table("geo_locations").select("*").order("location_id").execute().data or []
        report_zones = all_report_zones(sb, now, include_hidden=True)
        manual = admin_zones(sb, now, include_inactive=True)
    except Exception:
        logger.exception("Safety spots failed")
        return _err("Could not load safety spots.", 503)

    def has_coords(r):
        return r.get("latitude") is not None and r.get("longitude") is not None

    return jsonify({"success": True, "data": {
        "admin_zones": manual,
        "report_zones": report_zones,
        "sos": [r for r in sos if has_coords(r)],
        "complaints": [r for r in complaints if has_coords(r)],
        "facilities": [r for r in facilities if has_coords(r)],
        "crowd": [r for r in crowd if has_coords(r)],
        "window_days": WINDOW_DAYS,
    }})


def _zone_payload(data, partial=False):
    out, errors = {}, {}
    if not partial or "title" in data:
        title = " ".join(str(data.get("title") or "").split())[:120]
        if not title:
            errors["title"] = "Give the zone a short name."
        out["title"] = title
    if not partial or "level" in data:
        level = str(data.get("level") or "").lower()
        if level not in ("danger", "caution"):
            errors["level"] = "Level must be danger or caution."
        out["level"] = level
    if not partial or "reason" in data:
        reason = " ".join(str(data.get("reason") or "").split())[:300]
        if len(reason) < 5:
            errors["reason"] = "Explain why (travelers see this text in the app)."
        out["reason"] = reason
    for key, lo, hi in (("latitude", -90, 90), ("longitude", -180, 180)):
        if not partial or key in data:
            try:
                v = float(data.get(key))
                if not lo <= v <= hi:
                    raise ValueError
                out[key] = round(v, 6)
            except (TypeError, ValueError):
                errors[key] = f"{key.capitalize()} must be between {lo} and {hi}."
    if not partial or "radius_m" in data:
        try:
            r = int(data.get("radius_m", 300))
            if not 50 <= r <= 5000:
                raise ValueError
            out["radius_m"] = r
        except (TypeError, ValueError):
            errors["radius_m"] = "Radius must be 50 - 5000 m."
    if "active" in data:
        out["active"] = bool(data.get("active"))
    if "expires_at" in data:
        exp = data.get("expires_at")
        if exp in (None, ""):
            out["expires_at"] = None
        else:
            try:
                out["expires_at"] = datetime.fromisoformat(str(exp).replace("Z", "+00:00")).isoformat()
            except ValueError:
                errors["expires_at"] = "Expiry must be a date."
    return out, errors


@admin_safety_bp.route("/safety-zones", methods=["POST"])
@admin_required(permission="facilities:write")
def create_safety_zone():
    payload, errors = _zone_payload(request.get_json(silent=True) or {})
    if errors:
        return jsonify({"success": False, "message": next(iter(errors.values())), "errors": errors}), 400
    payload["created_by"] = _admin_name()
    payload.setdefault("active", True)
    res = get_supabase().table("admin_safety_zones").insert(payload).execute()
    row = (res.data or [{}])[0]
    log_audit(request.admin_user, "SAFETY_ZONE_CREATED", "admin_safety_zones", str(row.get("id")),
              f"Marked {payload['level']} zone '{payload['title']}'", payload)
    return jsonify({"success": True, "data": row}), 201


@admin_safety_bp.route("/safety-zones/<int:zone_id>", methods=["PATCH", "PUT"])
@admin_required(permission="facilities:write")
def update_safety_zone(zone_id):
    payload, errors = _zone_payload(request.get_json(silent=True) or {}, partial=True)
    if errors:
        return jsonify({"success": False, "message": next(iter(errors.values())), "errors": errors}), 400
    if not payload:
        return _err("Nothing to update.")
    payload["updated_at"] = _now().isoformat()
    res = get_supabase().table("admin_safety_zones").update(payload).eq("id", zone_id).execute()
    if not res.data:
        return _err("Zone not found.", 404)
    log_audit(request.admin_user, "SAFETY_ZONE_UPDATED", "admin_safety_zones", str(zone_id), f"Updated safety zone #{zone_id}", payload)
    return jsonify({"success": True, "data": res.data[0]})


@admin_safety_bp.route("/safety-zones/<int:zone_id>", methods=["DELETE"])
@admin_required(permission="facilities:write")
def delete_safety_zone(zone_id):
    res = get_supabase().table("admin_safety_zones").delete().eq("id", zone_id).execute()
    if not res.data:
        return _err("Zone not found.", 404)
    log_audit(request.admin_user, "SAFETY_ZONE_DELETED", "admin_safety_zones", str(zone_id), f"Deleted safety zone #{zone_id}")
    return jsonify({"success": True})


@admin_safety_bp.route("/safety-zones/hidden", methods=["POST"])
@admin_required(permission="facilities:write")
def hide_report_zone():
    data = request.get_json(silent=True) or {}
    cell_id = str(data.get("cell_id") or "")
    if not CELL_ID_RE.match(cell_id):
        return _err("Invalid zone id.")
    reason = " ".join(str(data.get("reason") or "").split())[:300] or None
    get_supabase().table("safety_zone_overrides").upsert(
        {"cell_id": cell_id, "hidden": True, "reason": reason, "created_by": _admin_name()}, on_conflict="cell_id").execute()
    log_audit(request.admin_user, "SAFETY_ZONE_HIDDEN", "safety_zone_overrides", cell_id, f"Hid automatic zone {cell_id}", {"reason": reason})
    return jsonify({"success": True})


@admin_safety_bp.route("/safety-zones/hidden/<path:cell_id>", methods=["DELETE"])
@admin_required(permission="facilities:write")
def unhide_report_zone(cell_id):
    if not CELL_ID_RE.match(cell_id):
        return _err("Invalid zone id.")
    get_supabase().table("safety_zone_overrides").delete().eq("cell_id", cell_id).execute()
    log_audit(request.admin_user, "SAFETY_ZONE_UNHIDDEN", "safety_zone_overrides", cell_id, f"Showed automatic zone {cell_id} again")
    return jsonify({"success": True})
