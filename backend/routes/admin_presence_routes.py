"""
Where travelers are (admin, `users:read`):

  GET /api/admin/user-map                        every traveler's last known location, the crowd zones
                                                 they are in, and who is "live" (seen within the crowd
                                                 update interval)
  GET /api/admin/crowd-zones/<id>/people         travelers currently inside one crowd zone

Locations come from GPS check-ins and the location the app saved. A place the traveler picked by
hand is returned with source "manual": it is where they said they are, not a GPS position.
"""

import logging

from flask import Blueprint, jsonify, request

from database import get_supabase
from services.admin_service import admin_required
from services.crowd_service import get_update_interval_minutes
from services.user_presence_service import latest_positions, live_cutoff, recent_positions, zone_occupants, \
    zones_containing, _ts

admin_presence_bp = Blueprint("admin_presence", __name__, url_prefix="/api/admin")
logger = logging.getLogger(__name__)

USER_COLS = "user_id, name, username, profile_photo_url, status, is_deleted"


def _active_zones(sb):
    rows = sb.table("geo_locations").select("*").order("location_id").execute().data or []
    return [z for z in rows if str(z.get("status") or "ACTIVE").upper() != "INACTIVE"]


def _users(sb, ids=None):
    q = sb.table("users").select(USER_COLS)
    if ids is not None:
        if not ids:
            return {}
        q = q.in_("user_id", list(ids))
    return {int(u["user_id"]): u for u in (q.execute().data or [])
            if not u.get("is_deleted") and str(u.get("status") or "").upper() != "DELETED"}


def _person(user, pos):
    return {
        "user_id": user["user_id"],
        "name": user.get("name") or user.get("username"),
        "username": user.get("username"),
        "profile_photo_url": user.get("profile_photo_url"),
        "status": user.get("status") or "ACTIVE",
        "latitude": pos["latitude"],
        "longitude": pos["longitude"],
        "accuracy_m": pos.get("accuracy_m"),
        "source": pos["source"],
        "seen_at": pos.get("seen_at"),
        "place": pos.get("place"),
    }


@admin_presence_bp.route("/user-map", methods=["GET"])
@admin_required(permission="users:read")
def user_map():
    sb = get_supabase()
    try:
        interval = get_update_interval_minutes()
        cutoff = live_cutoff(interval)
        zones = _active_zones(sb)
        positions = latest_positions(sb, include_manual=True)
        users = _users(sb)
    except Exception:
        logger.exception("User map failed")
        return jsonify({"success": False, "message": "Could not load user locations."}), 503

    people = []
    for uid, pos in positions.items():
        user = users.get(uid)
        if not user:
            continue
        item = _person(user, pos)
        seen = _ts(pos.get("seen_at"))
        item["live"] = pos["source"] == "gps" and bool(seen and seen >= cutoff)
        item["zones"] = [z["location_name"] for z in zones_containing(pos, zones)] if pos["source"] == "gps" else []
        people.append(item)
    people.sort(key=lambda p: p.get("seen_at") or "", reverse=True)

    return jsonify({
        "success": True,
        "live_minutes": interval,
        "summary": {
            "total_users": len(users),
            "with_location": sum(1 for p in people if p["source"] == "gps"),
            "manual_only": sum(1 for p in people if p["source"] == "manual"),
            "live": sum(1 for p in people if p["live"]),
            "in_zones": sum(1 for p in people if p["live"] and p["zones"]),
            "without_location": max(0, len(users) - len(people)),
        },
        "users": people,
        "zones": [{"location_id": z["location_id"], "location_name": z["location_name"],
                   "latitude": float(z["latitude"]), "longitude": float(z["longitude"]),
                   "radius_meters": int(z.get("radius_meters") or 500)} for z in zones],
    })


@admin_presence_bp.route("/crowd-zones/<int:zone_id>/people", methods=["GET"])
@admin_required(permission="users:read")
def zone_people(zone_id):
    sb = get_supabase()
    zone = (sb.table("geo_locations").select("*").eq("location_id", zone_id).limit(1).execute().data or [None])[0]
    if not zone:
        return jsonify({"success": False, "message": "Zone not found."}), 404
    interval = get_update_interval_minutes()
    positions = recent_positions(sb, live_cutoff(interval))
    inside = zone_occupants(positions, [zone]).get(zone_id, [])
    users = _users(sb, inside)
    people = [_person(users[uid], positions[uid]) for uid in inside if uid in users]
    people.sort(key=lambda p: p.get("seen_at") or "", reverse=True)
    return jsonify({"success": True, "zone_id": zone_id, "live_minutes": interval, "people": people})
