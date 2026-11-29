"""
Where travelers are: each user's latest known position, and who is inside each crowd zone.

Sources, newest wins per user:
  * user_locations             GPS check-ins (app heartbeat while open, and every GPS location save)
  * user_location_preferences  the location the app last saved: source "gps" (a real fix, rounded to
                               ~100 m) or "manual" (a place the user picked, not necessarily where they are)

Crowd presence only uses real GPS positions seen within the crowd update interval, and a user
inside several overlapping zones counts in each of them.
"""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional

from services.crowd_service import haversine

PING_SCAN_LIMIT = 5000  # newest check-ins scanned for "last known location"


def _ts(value) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _place(pref: Dict[str, Any]) -> Optional[str]:
    return pref.get("display_address") or ", ".join(x for x in (pref.get("name"), pref.get("city")) if x) or None


def _merge(out: Dict[int, Dict[str, Any]], pings: Iterable[dict], prefs: Iterable[dict], include_manual: bool) -> None:
    for p in pings:
        uid = p.get("user_id")
        if uid is None or p.get("latitude") is None or p.get("longitude") is None:
            continue
        seen = _ts(p.get("seen_at"))
        cur = out.get(int(uid))
        if cur is None or (seen and cur["_seen"] and seen > cur["_seen"]):
            out[int(uid)] = {"user_id": int(uid), "latitude": float(p["latitude"]), "longitude": float(p["longitude"]),
                             "accuracy_m": None, "source": "gps", "seen_at": p.get("seen_at"), "place": None, "_seen": seen}
    for pr in prefs:
        uid = pr.get("user_id")
        if uid is None:
            continue
        uid = int(uid)
        seen = _ts(pr.get("updated_at"))
        cur = out.get(uid)
        if pr.get("source") == "gps":
            if cur is None or (seen and cur["_seen"] and seen > cur["_seen"]):
                out[uid] = {"user_id": uid, "latitude": float(pr["latitude"]), "longitude": float(pr["longitude"]),
                            "accuracy_m": pr.get("accuracy_m"), "source": "gps", "seen_at": pr.get("updated_at"),
                            "place": _place(pr), "_seen": seen}
            elif cur and not cur.get("place") and haversine(cur["latitude"], cur["longitude"],
                                                            float(pr["latitude"]), float(pr["longitude"])) < 1000:
                cur["place"] = _place(pr)  # name the check-in with the nearby saved place
        elif include_manual and cur is None:
            out[uid] = {"user_id": uid, "latitude": float(pr["latitude"]), "longitude": float(pr["longitude"]),
                        "accuracy_m": None, "source": "manual", "seen_at": pr.get("updated_at"),
                        "place": _place(pr), "_seen": seen}


def _clean(out: Dict[int, Dict[str, Any]]) -> Dict[int, Dict[str, Any]]:
    for v in out.values():
        v.pop("_seen", None)
    return out


def latest_positions(sb, include_manual: bool = True) -> Dict[int, Dict[str, Any]]:
    """Every user's last known position (all time)."""
    pings = (sb.table("user_locations").select("user_id, latitude, longitude, seen_at")
             .order("seen_at", desc=True).limit(PING_SCAN_LIMIT).execute().data or [])
    prefs = sb.table("user_location_preferences").select("*").execute().data or []
    out: Dict[int, Dict[str, Any]] = {}
    _merge(out, pings, prefs, include_manual)
    return _clean(out)


def recent_positions(sb, since: datetime) -> Dict[int, Dict[str, Any]]:
    """Latest real (GPS) position of users seen since `since`."""
    cutoff = since.isoformat()
    pings = (sb.table("user_locations").select("user_id, latitude, longitude, seen_at")
             .gte("seen_at", cutoff).execute().data or [])
    prefs = (sb.table("user_location_preferences").select("*").eq("source", "gps")
             .gte("updated_at", cutoff).execute().data or [])
    out: Dict[int, Dict[str, Any]] = {}
    _merge(out, pings, prefs, include_manual=False)
    return _clean(out)


def zones_containing(pos: Dict[str, Any], zones: List[dict]) -> List[dict]:
    return [z for z in zones
            if haversine(pos["latitude"], pos["longitude"], float(z["latitude"]), float(z["longitude"]))
            <= float(z.get("radius_meters") or 500)]


def zone_occupants(positions: Dict[int, Dict[str, Any]], zones: List[dict]) -> Dict[Any, List[int]]:
    """{location_id: [user_id, ...]} for GPS positions inside each zone's radius."""
    result: Dict[Any, List[int]] = {z["location_id"]: [] for z in zones}
    for uid, pos in positions.items():
        if pos.get("source") != "gps":
            continue
        for z in zones_containing(pos, zones):
            result[z["location_id"]].append(uid)
    return result


def live_cutoff(minutes: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(minutes=max(1, int(minutes)))
