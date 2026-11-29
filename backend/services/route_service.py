"""
Driving routes for trip planning.

Uses the public OSRM router (OpenStreetMap data, no API key). If it is unreachable the route
falls back to a straight line with an estimated road distance, so planning still works; the
result says which one was used (`source`: "osrm" or "estimate").
"""

import logging
import math
from typing import Dict, List, Optional, Sequence, Tuple

import requests

logger = logging.getLogger(__name__)

OSRM_URL = "https://router.project-osrm.org/route/v1/driving/{coords}"
USER_AGENT = "TrustTrip/1.2 (travel safety app)"
TIMEOUT = 12
MAX_POINTS = 400            # simplified line sent to the app
ROAD_FACTOR = 1.3           # straight line -> typical road distance
FALLBACK_SPEED_KMH = 50

Point = Tuple[float, float]  # (lat, lon)


def haversine_km(a: Point, b: Point) -> float:
    r = 6371.0
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def _thin(points: List[Point], limit: int = MAX_POINTS) -> List[Point]:
    if len(points) <= limit:
        return points
    step = (len(points) - 1) / (limit - 1)
    out = [points[round(i * step)] for i in range(limit)]
    out[-1] = points[-1]
    return out


def _segment_km(p: Point, a: Point, b: Point) -> float:
    """Distance from p to segment a-b (equirectangular projection; accurate enough at trip scale)."""
    lat0 = math.radians((a[0] + b[0] + p[0]) / 3)
    kx, ky = 111.32 * math.cos(lat0), 110.57
    ax, ay = a[1] * kx, a[0] * ky
    bx, by = b[1] * kx, b[0] * ky
    px, py = p[1] * kx, p[0] * ky
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def distance_to_route_km(p: Point, route: Sequence[Point]) -> Tuple[float, float]:
    """(distance from p to the route line, km along the route of the closest point)."""
    if not route:
        return float("inf"), 0.0
    if len(route) == 1:
        return haversine_km(p, route[0]), 0.0
    best, best_along, along = float("inf"), 0.0, 0.0
    for a, b in zip(route, route[1:]):
        d = _segment_km(p, a, b)
        seg = haversine_km(a, b)
        if d < best:
            best, best_along = d, along + min(haversine_km(a, p), seg)
        along += seg
    return best, min(best_along, along)


def sample_along(route: Sequence[Point], every_km: float) -> List[Point]:
    """Points roughly every `every_km` along the route (start and end included)."""
    if not route:
        return []
    out, since = [route[0]], 0.0
    for a, b in zip(route, route[1:]):
        since += haversine_km(a, b)
        if since >= every_km:
            out.append(b)
            since = 0.0
    if out[-1] != route[-1]:
        out.append(route[-1])
    return out


def driving_route(origin: Point, destination: Point, via: Optional[List[Point]] = None) -> Dict:
    """Route through origin -> via... -> destination."""
    stops = [origin, *(via or []), destination]
    coords = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in stops)
    try:
        resp = requests.get(OSRM_URL.format(coords=coords),
                            params={"overview": "full", "geometries": "geojson", "steps": "false"},
                            headers={"User-Agent": USER_AGENT}, timeout=TIMEOUT)
        data = resp.json() if resp.status_code == 200 else {}
        route = (data.get("routes") or [None])[0]
        if data.get("code") == "Ok" and route:
            line = [(float(lat), float(lon)) for lon, lat in route["geometry"]["coordinates"]]
            return {
                "points": [[round(a, 5), round(b, 5)] for a, b in _thin(line)],
                "distance_km": round(route["distance"] / 1000, 1),
                "duration_h": round(route["duration"] / 3600, 1),
                "source": "osrm",
            }
        logger.warning("OSRM returned no route (%s): %s", resp.status_code, data.get("code"))
    except (requests.RequestException, ValueError, KeyError, TypeError) as exc:
        logger.warning("OSRM unavailable: %s", type(exc).__name__)
    straight = sum(haversine_km(a, b) for a, b in zip(stops, stops[1:]))
    km = straight * ROAD_FACTOR
    return {
        "points": [[round(a, 5), round(b, 5)] for a, b in stops],
        "distance_km": round(km, 1),
        "duration_h": round(km / FALLBACK_SPEED_KMH, 1),
        "source": "estimate",
    }
