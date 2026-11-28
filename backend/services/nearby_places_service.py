"""
Nearby safety points (police stations, hospitals) from OpenStreetMap via the Overpass API.

These complement the admin-verified `facilities` table: they are real, named places mapped by
OpenStreetMap contributors, returned with source="openstreetmap" and is_verified=False so
the app labels them "From OpenStreetMap" rather than "Verified by TrustTrip".

Primary source: Photon (OpenStreetMap search) filtered by tag (amenity=police / hospital)
inside a bounding box - answers in ~1 s. Fallback: the Overpass API (exhaustive but often
slow/overloaded on the public servers). Free, key-less; requests carry an identifying
User-Agent and results are cached 24 h per ~1 km cell. The caller sends coarse coordinates (2 decimals); exact distances are computed on the
phone.
"""

import logging
import math
import os
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

USER_AGENT = os.environ.get(
    "GEOCODER_USER_AGENT", "TrustTrip/1.1 (+https://github.com/Dipratna29/TrustTripAI-Project-)"
)
OVERPASS_URLS = [u.strip() for u in os.environ.get(
    "OVERPASS_URLS",
    "https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter",
).split(",") if u.strip()]
PHOTON_URL = os.environ.get("PHOTON_URL", "https://photon.komoot.io")
TIMEOUT = 60
PHOTON_TIMEOUT = 8
CACHE_TTL = 24 * 3600

# kind -> (Overpass selectors, default radius km, max results, display category, Photon query, Photon tag)
KINDS = {
    "police": (['nwr["amenity"="police"]'], 25, 12, "Police Station", "police", "amenity:police"),
    "hospital": (['nwr["amenity"="hospital"]'], 10, 15, "Hospital", "hospital", "amenity:hospital"),
}

_cache: Dict[Tuple, Tuple[float, List[Dict[str, Any]]]] = {}
_lock = threading.Lock()


class NearbyError(Exception):
    def __init__(self, message: str, status: int = 503):
        super().__init__(message)
        self.status = status


def clear_cache():
    with _lock:
        _cache.clear()


def _km(a_lat, a_lon, b_lat, b_lon) -> float:
    p = math.radians
    h = math.sin(p(b_lat - a_lat) / 2) ** 2 + math.cos(p(a_lat)) * math.cos(p(b_lat)) * math.sin(p(b_lon - a_lon) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def _overpass(query: str) -> Dict[str, Any]:
    errors = []
    attempts = [OVERPASS_URLS[0], *OVERPASS_URLS] if OVERPASS_URLS else []  # main server twice, then mirrors
    for url in attempts:
        try:
            resp = requests.post(url, data={"data": query}, timeout=TIMEOUT, headers={"User-Agent": USER_AGENT})
        except requests.RequestException as exc:
            errors.append(f"{url}: {type(exc).__name__}")
            continue
        if resp.status_code != 200:
            errors.append(f"{url}: HTTP {resp.status_code}")
            continue
        try:
            data = resp.json()
        except ValueError:
            errors.append(f"{url}: not JSON (server busy)")
            continue
        if isinstance(data, dict) and isinstance(data.get("elements"), list):
            return data
        errors.append(f"{url}: unexpected response")
    logger.warning("Overpass failed: %s", "; ".join(errors))
    raise NearbyError("Nearby places are unavailable right now. Please try again.")


def _photon(kind: str, lat: float, lon: float, radius_km: float) -> List[Dict[str, Any]]:
    """Tag-filtered Photon search in a box around the point. Raises on failure."""
    _, _, limit, category, q, tag = KINDS[kind]
    dlat = radius_km / 111.0
    dlon = radius_km / (111.0 * max(0.2, math.cos(math.radians(lat))))
    params = {"q": q, "lat": lat, "lon": lon, "osm_tag": tag, "limit": 40, "lang": "en",
              "bbox": f"{lon - dlon:.4f},{lat - dlat:.4f},{lon + dlon:.4f},{lat + dlat:.4f}"}
    resp = requests.get(f"{PHOTON_URL}/api/", params=params, timeout=PHOTON_TIMEOUT, headers={"User-Agent": USER_AGENT})
    if resp.status_code != 200:
        raise RuntimeError(f"Photon HTTP {resp.status_code}")
    feats = (resp.json() or {}).get("features")
    if not isinstance(feats, list):
        raise RuntimeError("Photon unexpected response")
    out = []
    for f in feats:
        coords = (f.get("geometry") or {}).get("coordinates") or []
        props = f.get("properties") or {}
        if len(coords) != 2 or not props.get("name"):
            continue
        tags = {"name": props.get("name"), "addr:housenumber": props.get("housenumber"), "addr:street": props.get("street"),
                "addr:suburb": props.get("district") or props.get("locality"), "addr:city": props.get("city"),
                "addr:postcode": props.get("postcode")}
        el = {"type": (props.get("osm_type") or "N").lower(), "id": props.get("osm_id"), "lat": coords[1], "lon": coords[0],
              "tags": {k: v for k, v in tags.items() if v}}
        item = _normalize(el, category, lat, lon)
        if item and item["distance_km"] <= radius_km + 1:
            out.append(item)
    out.sort(key=lambda p: p["distance_km"])
    return out[:limit]


def _address(tags: Dict[str, str]) -> Optional[str]:
    if tags.get("addr:full"):
        return tags["addr:full"][:200]
    parts = [
        " ".join(x for x in (tags.get("addr:housenumber"), tags.get("addr:street")) if x),
        tags.get("addr:suburb") or tags.get("addr:place"),
        tags.get("addr:city"),
        tags.get("addr:postcode"),
    ]
    text = ", ".join(p for p in parts if p)
    return text[:200] or None


def _normalize(el: Dict[str, Any], category: str, lat: float, lon: float) -> Optional[Dict[str, Any]]:
    plat = el.get("lat", (el.get("center") or {}).get("lat"))
    plon = el.get("lon", (el.get("center") or {}).get("lon"))
    if not isinstance(plat, (int, float)) or not isinstance(plon, (int, float)):
        return None
    tags = el.get("tags") or {}
    name = (tags.get("name:en") or tags.get("name") or tags.get("official_name") or "").strip()
    if not name:
        return None  # unnamed map features can't be presented as a usable help point
    phone = tags.get("phone") or tags.get("contact:phone") or tags.get("emergency:phone")
    return {
        "id": f"osm:{el.get('type', 'n')[:1]}{el.get('id')}",
        "name": name[:160],
        "category": category,
        "address": _address(tags),
        "phone": phone.split(";")[0].strip()[:40] if phone else None,
        "opening_hours": (tags.get("opening_hours") or "")[:80] or None,
        "latitude": round(float(plat), 6),
        "longitude": round(float(plon), 6),
        "distance_km": round(_km(lat, lon, plat, plon), 2),
        "is_verified": False,
        "is_stale": False,
        "source": "openstreetmap",
    }


def nearby_places(lat, lon, kinds: List[str], radius_km: Optional[float] = None) -> Dict[str, Any]:
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        raise NearbyError("lat and lon must be numbers.", 400)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        raise NearbyError("Invalid coordinates.", 400)
    kinds = sorted({k for k in kinds if k in KINDS}) or sorted(KINDS)
    if radius_km is not None:
        try:
            radius_km = max(1.0, min(float(radius_km), 30.0))
        except (TypeError, ValueError):
            raise NearbyError("radius_km must be a number.", 400)

    lat, lon = round(lat, 2), round(lon, 2)  # ~1 km cell: cache key and query centre
    key = (lat, lon, tuple(kinds), radius_km)
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL:
            return {"places": hit[1], "cached": True, "source": "openstreetmap"}

    places: List[Dict[str, Any]] = []
    failed: List[str] = []
    for kind in kinds:
        try:
            places += _photon(kind, lat, lon, radius_km or KINDS[kind][1])
        except Exception as exc:
            logger.info("Photon nearby %s failed (%s); will try Overpass", kind, exc)
            failed.append(kind)

    if failed:
        selectors = []
        for kind in failed:
            sels, default_radius = KINDS[kind][0], KINDS[kind][1]
            meters = int((radius_km or default_radius) * 1000)
            selectors += [f"{s}(around:{meters},{lat},{lon});" for s in sels]
        data = _overpass(f"[out:json][timeout:50];({''.join(selectors)});out center tags 300;")
        seen = {p["id"] for p in places}
        for kind in failed:
            _, default_radius, limit, category = KINDS[kind][:4]
            amenity = "police" if kind == "police" else "hospital"
            matches = []
            for el in data["elements"]:
                if (el.get("tags") or {}).get("amenity") != amenity:
                    continue
                item = _normalize(el, category, lat, lon)
                if item and item["id"] not in seen and item["distance_km"] <= (radius_km or default_radius) + 1:
                    seen.add(item["id"])
                    matches.append(item)
            matches.sort(key=lambda p: p["distance_km"])
            places += matches[:limit]
    places.sort(key=lambda p: p["distance_km"])

    with _lock:
        if len(_cache) > 2000:
            _cache.clear()
        _cache[key] = (now, places)
    return {"places": places, "cached": False, "source": "openstreetmap"}
