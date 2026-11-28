"""
The one location a traveler has confirmed (manual) or last detected (GPS). Used to restore
the Home screen after a restart/reinstall. No history is kept: each save replaces the row.
GPS coordinates are stored rounded to 3 decimals (~110 m); a manually chosen place is a
public place, so it is kept as selected (6 decimals).
"""

from datetime import datetime, timezone
from typing import Any, Dict, Optional

from database import get_supabase
from services.validators import clean_text

FIELDS = ("source", "latitude", "longitude", "accuracy_m", "name", "area", "city", "state", "country",
          "country_code", "postcode", "display_address", "updated_at")


class LocationPreferenceError(Exception):
    def __init__(self, message: str, status: int = 400, errors: Optional[Dict[str, str]] = None):
        super().__init__(message)
        self.status = status
        self.errors = errors or {}


def _num(value, lo, hi) -> Optional[float]:
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if f != f or not (lo <= f <= hi):  # NaN or out of range
        return None
    return f


def validate(data: Dict[str, Any]) -> Dict[str, Any]:
    data = data or {}
    errors: Dict[str, str] = {}
    source = str(data.get("source") or "").strip().lower()
    if source not in ("gps", "manual"):
        errors["source"] = "Source must be 'gps' or 'manual'."
    lat = _num(data.get("latitude"), -90, 90)
    lon = _num(data.get("longitude"), -180, 180)
    if lat is None:
        errors["latitude"] = "Latitude must be between -90 and 90."
    if lon is None:
        errors["longitude"] = "Longitude must be between -180 and 180."
    if lat is not None and lon is not None and lat == 0 and lon == 0:
        errors["latitude"] = "Coordinates 0,0 are not a valid location."
    name = clean_text(data.get("name"), 160)
    if not name:
        errors["name"] = "A place name is required."
    accuracy = data.get("accuracy_m", data.get("accuracy"))
    acc = _num(accuracy, 0, 100000) if accuracy is not None else None
    code = clean_text(data.get("country_code"), 2).upper() or None
    if code and not code.isalpha():
        code = None
    if errors:
        raise LocationPreferenceError(next(iter(errors.values())), 400, errors)
    digits = 3 if source == "gps" else 6
    return {
        "source": source,
        "latitude": round(lat, digits),
        "longitude": round(lon, digits),
        "accuracy_m": round(acc, 1) if acc is not None else None,
        "name": name,
        "area": clean_text(data.get("area"), 120) or None,
        "city": clean_text(data.get("city"), 120) or None,
        "state": clean_text(data.get("state"), 120) or None,
        "country": clean_text(data.get("country"), 80) or None,
        "country_code": code,
        "postcode": clean_text(data.get("postcode"), 20) or None,
        "display_address": clean_text(data.get("display_address") or data.get("address"), 300) or None,
    }


def get_preference(user_id: int, supabase=None) -> Optional[Dict[str, Any]]:
    sb = supabase or get_supabase()
    res = sb.table("user_location_preferences").select("*").eq("user_id", int(user_id)).limit(1).execute()
    row = (res.data or [None])[0]
    return {k: row.get(k) for k in FIELDS} if row else None


def save_preference(user_id: int, data: Dict[str, Any], supabase=None) -> Dict[str, Any]:
    clean = validate(data)
    clean["updated_at"] = datetime.now(timezone.utc).isoformat()
    sb = supabase or get_supabase()
    sb.table("user_location_preferences").upsert({"user_id": int(user_id), **clean}, on_conflict="user_id").execute()
    return clean


def delete_preference(user_id: int, supabase=None) -> None:
    sb = supabase or get_supabase()
    sb.table("user_location_preferences").delete().eq("user_id", int(user_id)).execute()
