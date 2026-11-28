"""
Caution / danger zones for the Safety Map, computed only from recorded data:

  * SOS incidents (not CANCELLED) and safety-related complaints (not Rejected) from the last
    90 days, grouped into ~550 m grid cells around the requested point.
      2-3 reports in a cell -> "caution" (yellow);  4 or more -> "danger" (red).
    A cell needs at least 2 reports to appear, so one person's emergency location is never
    exposed; only the cell centre, counts and the latest report date are returned.
  * Crowd-monitored places (geo_locations): LOW -> safe, MODERATE -> caution, HIGH/OVERCROWDED -> danger.

Nothing here is a predicted or invented score: every zone states how many reports it is based on.
"""

import logging
import math
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

from database import get_supabase
from services.crowd_service import get_locations_with_counts

logger = logging.getLogger(__name__)

WINDOW_DAYS = 90
CELL_DEG = 0.005            # ~550 m of latitude
MIN_REPORTS = 2             # privacy threshold
DANGER_REPORTS = 4
DEFAULT_RADIUS_KM = 25
SAFETY_COMPLAINT_WORDS = ("safety", "harass", "women", "theft", "assault", "robbery", "stalk", "violence", "unsafe", "danger")


class SafetyZoneError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _km(a_lat, a_lon, b_lat, b_lon) -> float:
    p = math.radians
    h = math.sin(p(b_lat - a_lat) / 2) ** 2 + math.cos(p(a_lat)) * math.cos(p(b_lat)) * math.sin(p(b_lon - a_lon) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def _is_safety_complaint(category: str) -> bool:
    c = (category or "").lower()
    return any(w in c for w in SAFETY_COMPLAINT_WORDS)


def hidden_cells(sb) -> set:
    """Automatic zones an administrator chose to hide (e.g. caused by test data)."""
    try:
        rows = sb.table("safety_zone_overrides").select("cell_id, hidden").execute().data or []
    except Exception:
        return set()  # table not migrated yet
    return {r["cell_id"] for r in rows if r.get("hidden", True)}


def admin_zones(sb, now, include_inactive: bool = False) -> List[Dict[str, Any]]:
    """Danger / caution zones marked by administrators (active and not expired)."""
    try:
        rows = sb.table("admin_safety_zones").select("*").order("created_at", desc=True).limit(1000).execute().data or []
    except Exception:
        return []
    out = []
    for r in rows:
        expires = r.get("expires_at")
        expired = bool(expires) and str(expires) <= now.isoformat()
        if not include_inactive and (not r.get("active", True) or expired):
            continue
        out.append({**r, "expired": expired})
    return out


def safety_zones(lat, lon, radius_km=None, supabase=None, now=None) -> Dict[str, Any]:
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        raise SafetyZoneError("lat and lon must be numbers.")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        raise SafetyZoneError("Invalid coordinates.")
    try:
        radius_km = max(1.0, min(float(radius_km or DEFAULT_RADIUS_KM), 50.0))
    except (TypeError, ValueError):
        raise SafetyZoneError("radius_km must be a number.")

    sb = supabase or get_supabase()
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(days=WINDOW_DAYS)).isoformat()
    dlat = radius_km / 111.0
    dlon = radius_km / (111.0 * max(0.2, math.cos(math.radians(lat))))

    def box(query):
        return (query.gte("latitude", lat - dlat).lte("latitude", lat + dlat)
                .gte("longitude", lon - dlon).lte("longitude", lon + dlon).gte("created_at", since))

    sos = box(sb.table("sos_incidents").select("latitude, longitude, status, created_at")).limit(2000).execute().data or []
    complaints = box(sb.table("complaints").select("latitude, longitude, category, status, created_at")).limit(2000).execute().data or []

    cells: Dict[tuple, Dict[str, Any]] = defaultdict(lambda: {"sos": 0, "complaints": 0, "last": ""})

    def add(row, kind):
        try:
            rlat, rlon = float(row["latitude"]), float(row["longitude"])
        except (TypeError, ValueError, KeyError):
            return
        if _km(lat, lon, rlat, rlon) > radius_km:
            return
        key = (math.floor(rlat / CELL_DEG), math.floor(rlon / CELL_DEG))
        cell = cells[key]
        cell[kind] += 1
        cell["last"] = max(cell["last"], str(row.get("created_at") or ""))

    for r in sos:
        if str(r.get("status") or "").upper() != "CANCELLED":
            add(r, "sos")
    for r in complaints:
        if _is_safety_complaint(r.get("category")) and "reject" not in str(r.get("status") or "").lower():
            add(r, "complaints")

    zones: List[Dict[str, Any]] = []
    hidden = hidden_cells(sb)
    for (cy, cx), c in cells.items():
        total = c["sos"] + c["complaints"]
        if total < MIN_REPORTS or f"cell:{cy}:{cx}" in hidden:
            continue
        level = "danger" if total >= DANGER_REPORTS else "caution"
        parts = []
        if c["sos"]:
            parts.append(f"{c['sos']} SOS alert{'s' if c['sos'] != 1 else ''}")
        if c["complaints"]:
            parts.append(f"{c['complaints']} safety complaint{'s' if c['complaints'] != 1 else ''}")
        zones.append({
            "id": f"cell:{cy}:{cx}",
            "kind": "reports",
            "level": level,
            "latitude": round((cy + 0.5) * CELL_DEG, 5),
            "longitude": round((cx + 0.5) * CELL_DEG, 5),
            "radius_m": 350,
            "reports": total,
            "sos_count": c["sos"],
            "complaint_count": c["complaints"],
            "last_report_date": c["last"][:10] or None,
            "title": "Danger zone" if level == "danger" else "Caution area",
            "reason": f"{' and '.join(parts)} in the last {WINDOW_DAYS} days",
        })

    # Zones marked by TrustTrip administrators
    for a in admin_zones(sb, now):
        try:
            alat, alon = float(a["latitude"]), float(a["longitude"])
        except (TypeError, ValueError, KeyError):
            continue
        if _km(lat, lon, alat, alon) > radius_km:
            continue
        zones.append({
            "id": f"admin:{a['id']}",
            "kind": "admin",
            "level": a["level"],
            "latitude": alat,
            "longitude": alon,
            "radius_m": int(a.get("radius_m") or 300),
            "reports": None,
            "title": a.get("title") or ("Danger zone" if a["level"] == "danger" else "Caution area"),
            "reason": f"Marked by TrustTrip: {a.get('reason') or ''}".strip(),
            "last_report_date": str(a.get("updated_at") or a.get("created_at") or "")[:10] or None,
        })

    # Crowd-monitored places within the radius
    try:
        monitored = get_locations_with_counts()
    except Exception:
        logger.warning("Crowd zones unavailable for safety map")
        monitored = []
    for m in monitored or []:
        try:
            mlat, mlon = float(m["latitude"]), float(m["longitude"])
        except (TypeError, ValueError, KeyError):
            continue
        if _km(lat, lon, mlat, mlon) > radius_km:
            continue
        status = str(m.get("crowd_status") or "LOW").upper()
        level = "danger" if status in ("HIGH", "OVERCROWDED") else "caution" if status == "MODERATE" else "safe"
        zones.append({
            "id": f"crowd:{m.get('location_id')}",
            "kind": "crowd",
            "level": level,
            "latitude": mlat,
            "longitude": mlon,
            "radius_m": int(m.get("radius_meters") or 300),
            "reports": None,
            "title": m.get("location_name") or "Monitored place",
            "reason": f"Crowd {status.lower()} ({round(float(m.get('occupancy_percentage') or 0))}% of capacity)",
        })

    zones.sort(key=lambda z: {"danger": 0, "caution": 1, "safe": 2}[z["level"]])
    return {
        "zones": zones,
        "window_days": WINDOW_DAYS,
        "min_reports": MIN_REPORTS,
        "generated_at": now.isoformat(),
    }


def all_report_zones(supabase=None, now=None, window_days: int = WINDOW_DAYS, include_hidden: bool = False) -> List[Dict[str, Any]]:
    """
    Admin view: every caution/danger cell in the whole dataset (same rules as the app:
    >= MIN_REPORTS reports per ~550 m cell, cancelled SOS and rejected complaints excluded).
    """
    sb = supabase or get_supabase()
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(days=window_days)).isoformat()
    sos = sb.table("sos_incidents").select("latitude, longitude, status, created_at").gte("created_at", since).limit(5000).execute().data or []
    complaints = (sb.table("complaints").select("latitude, longitude, category, status, created_at")
                  .gte("created_at", since).limit(5000).execute().data or [])
    cells: Dict[tuple, Dict[str, Any]] = defaultdict(lambda: {"sos": 0, "complaints": 0, "last": ""})

    def add(row, kind):
        try:
            rlat, rlon = float(row["latitude"]), float(row["longitude"])
        except (TypeError, ValueError, KeyError):
            return
        cell = cells[(math.floor(rlat / CELL_DEG), math.floor(rlon / CELL_DEG))]
        cell[kind] += 1
        cell["last"] = max(cell["last"], str(row.get("created_at") or ""))

    for r in sos:
        if str(r.get("status") or "").upper() != "CANCELLED":
            add(r, "sos")
    for r in complaints:
        if _is_safety_complaint(r.get("category")) and "reject" not in str(r.get("status") or "").lower():
            add(r, "complaints")

    out = []
    hidden = hidden_cells(sb)
    for (cy, cx), c in cells.items():
        total = c["sos"] + c["complaints"]
        cell_id = f"cell:{cy}:{cx}"
        if total < MIN_REPORTS or (cell_id in hidden and not include_hidden):
            continue
        out.append({
            "hidden": cell_id in hidden,
            "id": f"cell:{cy}:{cx}",
            "level": "danger" if total >= DANGER_REPORTS else "caution",
            "latitude": round((cy + 0.5) * CELL_DEG, 5),
            "longitude": round((cx + 0.5) * CELL_DEG, 5),
            "radius_m": 350,
            "reports": total,
            "sos_count": c["sos"],
            "complaint_count": c["complaints"],
            "last_report_date": c["last"][:10] or None,
        })
    out.sort(key=lambda z: -z["reports"])
    return out
