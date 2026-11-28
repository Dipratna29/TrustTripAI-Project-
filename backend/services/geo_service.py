"""
Geocoding for the mobile app: place search (with suggestions while typing) and reverse
geocoding, both based on OpenStreetMap data and without API keys.

  search  : Photon (komoot) primary - built for search-as-you-type
            Nominatim fallback (rate limited to 1 request/second per its usage policy)
  reverse : Nominatim primary (best address breakdown), Photon fallback

Calls go through the backend so the app never talks to third parties directly, results are
cached, every request has a timeout, and responses are validated and normalized into:
  {id, name, area, city, state, country, country_code, postcode, display_address,
   latitude, longitude, type, provider}
Nothing is invented: if every provider fails, a GeoError is raised.
"""

import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

USER_AGENT = os.environ.get(
    "GEOCODER_USER_AGENT", "TrustTrip/1.1 (+https://github.com/Dipratna29/TrustTripAI-Project-)"
)
PHOTON_URL = os.environ.get("PHOTON_URL", "https://photon.komoot.io")
NOMINATIM_URL = os.environ.get("NOMINATIM_URL", "https://nominatim.openstreetmap.org")
TIMEOUT = 6
SEARCH_TTL = 24 * 3600
REVERSE_TTL = 24 * 3600
MAX_CACHE = 2000

_cache: Dict[Tuple, Tuple[float, Any]] = {}
_cache_lock = threading.Lock()
_nominatim_lock = threading.Lock()
_nominatim_last = 0.0


class GeoError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def _cache_get(key):
    with _cache_lock:
        hit = _cache.get(key)
        if hit and time.time() < hit[0]:
            return hit[1]
        _cache.pop(key, None)
    return None


def _cache_put(key, value, ttl):
    with _cache_lock:
        if len(_cache) >= MAX_CACHE:
            for k in sorted(_cache, key=lambda k: _cache[k][0])[: MAX_CACHE // 4]:
                _cache.pop(k, None)
        _cache[key] = (time.time() + ttl, value)


def clear_cache():
    with _cache_lock:
        _cache.clear()


def _valid_coords(lat, lon) -> bool:
    try:
        return -90 <= float(lat) <= 90 and -180 <= float(lon) <= 180
    except (TypeError, ValueError):
        return False


def _clean(value, limit=160) -> Optional[str]:
    if value is None:
        return None
    text = " ".join(str(value).split())
    return text[:limit] or None


def _get(url: str, params: Dict[str, Any], retries: int = 1) -> Any:
    last_exc: Optional[Exception] = None
    for attempt in range(retries + 1):
        try:
            resp = requests.get(url, params=params, timeout=TIMEOUT,
                                headers={"User-Agent": USER_AGENT, "Accept-Language": "en"})
        except requests.Timeout as exc:
            last_exc = exc
            continue
        except requests.RequestException as exc:
            last_exc = exc
            continue
        if resp.status_code == 429:
            raise RuntimeError("rate limited")
        if resp.status_code >= 500:
            last_exc = RuntimeError(f"HTTP {resp.status_code}")
            continue
        if resp.status_code != 200:
            raise RuntimeError(f"HTTP {resp.status_code}")
        try:
            return resp.json()
        except ValueError:
            raise RuntimeError("invalid JSON")
    raise RuntimeError(str(last_exc) if last_exc else "request failed")


def _nominatim_get(path: str, params: Dict[str, Any]) -> Any:
    """Nominatim allows at most 1 request per second from an application."""
    global _nominatim_last
    with _nominatim_lock:
        wait = 1.05 - (time.monotonic() - _nominatim_last)
        if wait > 0:
            time.sleep(wait)
        _nominatim_last = time.monotonic()
        return _get(f"{NOMINATIM_URL}{path}", {**params, "format": "jsonv2", "addressdetails": 1}, retries=0)


def _display(parts: List[Optional[str]]) -> str:
    seen, out = set(), []
    for p in parts:
        if p and p.lower() not in seen:
            seen.add(p.lower())
            out.append(p)
    return ", ".join(out)


# ---------------------------------------------------------------------------
# normalizers
# ---------------------------------------------------------------------------

def _from_photon(feature: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    geom = feature.get("geometry") or {}
    coords = geom.get("coordinates") or []
    if len(coords) != 2 or not _valid_coords(coords[1], coords[0]):
        return None
    p = feature.get("properties") or {}
    city = _clean(p.get("city") or p.get("town") or p.get("village") or p.get("county"))
    area = _clean(p.get("district") or p.get("locality") or p.get("suburb"))
    street = _clean(" ".join(x for x in (p.get("housenumber"), p.get("street")) if x))
    name = _clean(p.get("name")) or street or area or city
    if not name:
        return None
    state = _clean(p.get("state"))
    country = _clean(p.get("country"), 80)
    if p.get("osm_value") == "postcode" and not p.get("postcode"):
        p = {**p, "postcode": p.get("name")}  # Photon puts the code in `name` for postcode features
    return {
        "id": f"osm:{p.get('osm_type', '')}{p.get('osm_id', '')}" if p.get("osm_id") else f"pt:{coords[1]:.5f},{coords[0]:.5f}",
        "name": name,
        "area": area if area != name else None,
        "city": city,
        "state": state,
        "country": country,
        "country_code": _clean(p.get("countrycode"), 2).upper() if p.get("countrycode") else None,
        "postcode": _clean(p.get("postcode"), 20),
        "display_address": _display([name, street if street != name else None, area, city, state, p.get("postcode"), country])[:300],
        "latitude": round(float(coords[1]), 6),
        "longitude": round(float(coords[0]), 6),
        "type": _clean(p.get("osm_value") or p.get("type"), 40),
        "provider": "Photon (OpenStreetMap)",
    }


def _from_nominatim(item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not _valid_coords(item.get("lat"), item.get("lon")):
        return None
    a = item.get("address") or {}
    city = _clean(a.get("city") or a.get("town") or a.get("village") or a.get("municipality") or a.get("county"))
    area = _clean(a.get("suburb") or a.get("neighbourhood") or a.get("city_district") or a.get("quarter") or a.get("hamlet"))
    road = _clean(" ".join(x for x in (a.get("house_number"), a.get("road")) if x))
    name = _clean(item.get("name")) or road or area or city
    if not name:
        return None
    return {
        "id": f"osm:{(item.get('osm_type') or '')[:1].upper()}{item.get('osm_id', '')}" if item.get("osm_id") else f"pt:{float(item['lat']):.5f},{float(item['lon']):.5f}",
        "name": name,
        "area": area if area != name else None,
        "city": city,
        "state": _clean(a.get("state")),
        "country": _clean(a.get("country"), 80),
        "country_code": _clean(a.get("country_code"), 2).upper() if a.get("country_code") else None,
        "postcode": _clean(a.get("postcode"), 20),
        "display_address": (_clean(item.get("display_name"), 300) or _display([name, area, city])),
        "latitude": round(float(item["lat"]), 6),
        "longitude": round(float(item["lon"]), 6),
        "type": _clean(item.get("type") or item.get("addresstype"), 40),
        "provider": "Nominatim (OpenStreetMap)",
    }


def _dedupe(results: List[Dict[str, Any]], limit: int) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for r in results:
        if any(abs(r["latitude"] - o["latitude"]) < 0.0005 and abs(r["longitude"] - o["longitude"]) < 0.0005
               and r["name"].lower() == o["name"].lower() for o in out):
            continue
        out.append(r)
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------------------
# public API
# ---------------------------------------------------------------------------

def search_places(query: str, bias_lat: Optional[float] = None, bias_lon: Optional[float] = None,
                  limit: int = 8) -> Dict[str, Any]:
    q = " ".join(str(query or "").split())
    if len(q) < 2:
        raise GeoError("Type at least 2 characters to search.", 400)
    if len(q) > 200:
        raise GeoError("Search text is too long.", 400)
    limit = max(1, min(int(limit or 8), 10))
    bias = None
    if bias_lat is not None and bias_lon is not None and _valid_coords(bias_lat, bias_lon):
        bias = (round(float(bias_lat), 1), round(float(bias_lon), 1))  # ~10 km: enough to rank nearby results
    key = ("search", q.lower(), bias, limit)
    cached = _cache_get(key)
    if cached is not None:
        return {**cached, "cached": True}

    errors = []
    results: Optional[List[Dict[str, Any]]] = None
    provider = None
    try:
        params: Dict[str, Any] = {"q": q, "limit": limit + 4, "lang": "en"}
        if bias:
            params.update({"lat": bias[0], "lon": bias[1]})
        data = _get(f"{PHOTON_URL}/api/", params)
        features = (data or {}).get("features")
        if not isinstance(features, list):
            raise RuntimeError("unexpected response")
        results = [r for r in (_from_photon(f) for f in features) if r]
        provider = "photon"
    except Exception as exc:
        errors.append(f"photon: {exc}")
    if results is None:
        try:
            data = _nominatim_get("/search", {"q": q, "limit": limit})
            if not isinstance(data, list):
                raise RuntimeError("unexpected response")
            results = [r for r in (_from_nominatim(i) for i in data) if r]
            provider = "nominatim"
        except Exception as exc:
            errors.append(f"nominatim: {exc}")
    if results is None:
        logger.warning("Place search failed: %s", "; ".join(errors))
        raise GeoError("Location search is unavailable right now. Please try again.", 503)

    payload = {"results": _dedupe(results, limit), "provider": provider}
    _cache_put(key, payload, SEARCH_TTL)
    return {**payload, "cached": False}


def reverse_geocode(lat, lon) -> Dict[str, Any]:
    if not _valid_coords(lat, lon):
        raise GeoError("Invalid coordinates.", 400)
    key = ("reverse", round(float(lat), 4), round(float(lon), 4))  # ~11 m cells
    cached = _cache_get(key)
    if cached is not None:
        return {**cached, "cached": True}

    errors = []
    place = None
    try:
        data = _nominatim_get("/reverse", {"lat": key[1], "lon": key[2], "zoom": 16})
        if isinstance(data, dict) and not data.get("error"):
            place = _from_nominatim(data)
        if not place:
            raise RuntimeError(str((data or {}).get("error") or "no result"))
    except Exception as exc:
        errors.append(f"nominatim: {exc}")
    if not place:
        try:
            data = _get(f"{PHOTON_URL}/reverse", {"lat": key[1], "lon": key[2], "lang": "en"})
            feats = (data or {}).get("features") or []
            place = _from_photon(feats[0]) if feats else None
            if not place:
                raise RuntimeError("no result")
        except Exception as exc:
            errors.append(f"photon: {exc}")
    if not place:
        logger.warning("Reverse geocoding failed: %s", "; ".join(errors))
        raise GeoError("Couldn't find an address for this location.", 503)

    # The address describes the point that was asked for, not the matched feature's centroid
    place = {**place, "latitude": round(float(lat), 6), "longitude": round(float(lon), 6)}
    _cache_put(key, place, REVERSE_TTL)
    return {**place, "cached": False}
