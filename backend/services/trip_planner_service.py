"""
"Your Trip": AI trip planning with a real route and verified places.

plan_trip():
  1. find the start and destination on the map (Photon / OpenStreetMap)
  2. get the driving route (OSRM, or an estimate when it is unreachable)
  3. ask the AI (Groq) for a day-by-day plan and tourist places on the way and at the destination
  4. look every suggested place up on the map and keep it only when it really lies near the route
     (on the way) or near the destination, so the map never shows invented places
  5. save the trip for the traveler

If the AI is unavailable the trip is still saved with its route and a simple plan.
"""

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from database import get_supabase
from services import geo_service
from services.route_service import distance_to_route_km, driving_route, haversine_km, sample_along

logger = logging.getLogger(__name__)

MAX_DAYS = 14
MAX_TRIP_KM = 3000            # straight-line limit for a road trip
ON_ROUTE_KM = 25              # an "on the way" place must end up this close to the final route
CANDIDATE_CORRIDOR_KM = 70    # ...and, before re-routing through the stops, this close to the direct route
AT_DESTINATION_KM = 60        # a destination place must be this close to the destination
AT_REGION_KM = 150            # ...or this close when the destination is a whole state / region ("Goa")
MAX_DETOUR = 1.35             # the route through the stops may be at most 35% (+15 km) longer than the direct one
REGION_TYPES = {"state", "region", "country", "county", "province", "state_district", "district", "territory"}
MAX_ON_THE_WAY = 6
MAX_AT_DESTINATION = 8
INTERESTS = ["heritage", "nature", "beaches", "temples", "food", "adventure", "shopping", "nightlife",
             "wildlife", "museums", "hill stations", "family"]
MODES = ["car", "bike", "bus", "train"]
BUDGETS = ["budget", "moderate", "premium"]
STATUSES = ["PLANNED", "ONGOING", "COMPLETED"]
CATEGORY_RE = re.compile(r"^[a-z ]{2,20}$")


class TripError(Exception):
    def __init__(self, message: str, status: int = 400, errors: Optional[Dict[str, str]] = None):
        super().__init__(message)
        self.status = status
        self.errors = errors or {}


def _text(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


# ---------------------------------------------------------------------------
# Input
# ---------------------------------------------------------------------------

def validate_request(data: Dict[str, Any], location: Optional[Dict[str, float]]) -> Dict[str, Any]:
    errors: Dict[str, str] = {}
    destination = _text(data.get("destination"), 120)
    if len(destination) < 2:
        errors["destination"] = "Where do you want to go?"
    origin = _text(data.get("origin"), 120)
    if origin.lower() in ("", "current location", "my location", "here"):
        origin = ""
        if not location:
            errors["origin"] = "Enter a starting point or turn on location."
    try:
        days = 2 if data.get("days") in (None, "") else int(data.get("days"))
    except (TypeError, ValueError):
        days = 0
    if not 1 <= days <= MAX_DAYS:
        errors["days"] = f"Plan between 1 and {MAX_DAYS} days."
    start_date = None
    if data.get("start_date"):
        try:
            start_date = date.fromisoformat(str(data["start_date"])[:10])
        except ValueError:
            errors["start_date"] = "Use a date like 2026-12-20."
    interests = [i for i in (str(x).strip().lower() for x in (data.get("interests") or []) if x) if i in INTERESTS][:6]
    mode = str(data.get("travel_mode") or "car").lower()
    budget = str(data.get("budget") or "moderate").lower()
    if errors:
        raise TripError(next(iter(errors.values())), 400, errors)
    return {
        "origin": origin, "destination": destination, "days": days, "start_date": start_date,
        "interests": interests, "travel_mode": mode if mode in MODES else "car",
        "budget": budget if budget in BUDGETS else "moderate",
        "notes": _text(data.get("notes"), 300),
    }


def _find(query: str, bias: Optional[Tuple[float, float]], what: str) -> Dict[str, Any]:
    try:
        res = geo_service.search_places(query, bias[0] if bias else None, bias[1] if bias else None, limit=3)
    except geo_service.GeoError as err:
        raise TripError(str(err), err.status if err.status in (400, 503) else 503)
    results = res.get("results") or []
    if not results:
        raise TripError(f"Couldn't find \"{query}\" on the map. Try a nearby city name.", 400, {what: "Not found"})
    # Prefer a town or place over a whole state/region with the same name ("Goa" the city area vs the state)
    # (only a town near that region: other countries have towns with the same name)
    top = results[0]
    hit = top
    if str(top.get("type") or "").lower() in REGION_TYPES:
        hit = next((r for r in results[1:] if str(r.get("type") or "").lower() not in REGION_TYPES
                    and haversine_km((r["latitude"], r["longitude"]), (top["latitude"], top["longitude"])) < 150), top)
    label = ", ".join(x for x in (hit.get("name"), hit.get("city") if hit.get("city") != hit.get("name") else None,
                                  hit.get("state") if hit.get("state") != hit.get("name") else None) if x)
    return {"name": label or query, "latitude": hit["latitude"], "longitude": hit["longitude"],
            "region": str(hit.get("type") or "").lower() in REGION_TYPES}


# ---------------------------------------------------------------------------
# AI plan
# ---------------------------------------------------------------------------

def _ai_json(system: str, user: str) -> Optional[Dict[str, Any]]:
    from services.ai_service import DEFAULT_MODELS, _get_groq_client
    client = _get_groq_client()
    if not client:
        return None
    for model in [m for m in DEFAULT_MODELS if m]:
        try:
            kwargs = dict(model=model, temperature=0.4, max_tokens=4000,
                          response_format={"type": "json_object"},
                          messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])
            if model.startswith("openai/gpt-oss"):
                kwargs["reasoning_effort"] = "low"  # a plan needs knowledge, not long reasoning: ~3x faster
            resp = client.chat.completions.create(**kwargs)
            text = resp.choices[0].message.content or ""
            try:
                return json.loads(text)
            except ValueError:
                m = re.search(r"\{.*\}", text, re.S)
                if m:
                    return json.loads(m.group(0))
        except Exception as exc:
            logger.warning("Trip planner model %s failed: %s", model, type(exc).__name__)
    return None


PLANNER_SYSTEM = """You are TrustTrip's trip planner for travelers in India and nearby.
Return ONLY a JSON object with exactly these keys:
{
 "title": "short trip title",
 "summary": "2-3 sentences",
 "best_time": "best season / time of day advice",
 "budget": {"estimate_per_person": "e.g. INR 6,000 - 9,000", "notes": "what it covers"},
 "places": [{"name": "official place name", "town": "town or city it is in", "category": "heritage|nature|beach|temple|food|adventure|shopping|museum|viewpoint|wildlife|other",
             "where": "on_the_way" or "destination", "description": "one sentence", "visit_hours": 1.5, "day": 1}],
 "days": [{"day": 1, "title": "short title", "items": [{"time": "08:00", "activity": "what to do", "place": "place name from places or null"}]}],
 "tips": ["practical tip"], "safety_tips": ["safety tip"], "packing": ["item"]
}
Rules:
- Use only real, well-known places that exist on OpenStreetMap; write the name as it appears on a map.
- "on_the_way" places must lie on or within a few kilometres of the road route between start and destination,
  listed in the order the traveler reaches them. At most 6 on_the_way and 8 destination places.
- Fit the number of days, the travel mode, the interests and the budget. Account for the driving time on day 1.
- Times are local 24-hour HH:MM. Prices in INR. Keep descriptions short.
- Safety tips: practical and calm (night driving, ghat roads, monsoon, scams, emergency numbers 112 / 108 / 1091).
"""


def _ask_plan(req: Dict[str, Any], origin: Dict, dest: Dict, route: Dict) -> Optional[Dict[str, Any]]:
    corridor = sample_along([tuple(p) for p in route["points"]], max(25.0, route["distance_km"] / 8))
    user = json.dumps({
        "start": origin["name"], "destination": dest["name"],
        "road_distance_km": route["distance_km"], "driving_hours": route["duration_h"],
        "route_points_lat_lon": [[round(a, 3), round(b, 3)] for a, b in corridor][:12],
        "days": req["days"], "start_date": req["start_date"].isoformat() if req["start_date"] else None,
        "travel_mode": req["travel_mode"], "budget": req["budget"], "interests": req["interests"],
        "traveler_notes": req["notes"] or None,
    })
    return _ai_json(PLANNER_SYSTEM, user)


def _candidates(raw: List[Dict]) -> List[Tuple[str, str, str, Dict]]:
    out, seen = [], set()
    for p in raw or []:
        if not isinstance(p, dict):
            continue
        name, town = _text(p.get("name"), 120), _text(p.get("town"), 80)
        key = name.lower()
        if len(name) < 2 or key in seen:
            continue
        seen.add(key)
        out.append((name, town, "on_the_way" if p.get("where") == "on_the_way" else "destination", p))
    return ([c for c in out if c[2] == "on_the_way"][:MAX_ON_THE_WAY]
            + [c for c in out if c[2] == "destination"][:MAX_AT_DESTINATION])


FEATURE_WORDS = {"fort", "palace", "temple", "mandir", "viewpoint", "point", "caves", "cave", "dam", "lake", "beach",
                 "falls", "waterfall", "museum", "garden", "gardens", "sanctuary", "park", "church", "cathedral", "basilica",
                 "mosque", "masjid", "market", "ghat", "ghats", "peak", "valley", "island", "lighthouse", "gurudwara",
                 "monastery", "zoo", "memorial", "tomb", "bridge", "hill"}
SETTLEMENT_TYPES = {"city", "town", "village", "hamlet", "suburb", "locality", "neighbourhood", "quarter",
                    "isolated_dwelling", "municipality"}


def _namesake(name: str, hit: Dict[str, Any]) -> bool:
    """True when the AI named an attraction ("Khandala Viewpoint") but the map only found a village of that name."""
    if str(hit.get("type") or "").lower() not in SETTLEMENT_TYPES:
        return False
    wanted = set(re.findall(r"[a-z]+", name.lower())) & FEATURE_WORDS
    found = set(re.findall(r"[a-z]+", str(hit.get("name") or "").lower()))
    return bool(wanted - found)


def _locate_places(raw: List[Dict], corridor: List[Tuple[float, float]], dest_pt: Tuple[float, float],
                   dest_radius_km: float) -> List[Dict[str, Any]]:
    """Look each suggested place up on the map; keep it only near the corridor (on the way) or the destination."""
    mid = corridor[len(corridor) // 2] if corridor else dest_pt

    def locate(c):
        name, town, where, p = c
        bias = dest_pt if where == "destination" else mid
        for q in ([f"{name}, {town}"] if town else []) + [name]:
            try:
                hits = geo_service.search_places(q, bias[0], bias[1], limit=5)["results"]
            except Exception:
                continue
            for h in hits:
                if _namesake(name, h):
                    continue
                pt = (h["latitude"], h["longitude"])
                ok = (distance_to_route_km(pt, corridor)[0] <= CANDIDATE_CORRIDOR_KM if where == "on_the_way"
                      else haversine_km(pt, dest_pt) <= dest_radius_km)
                if not ok:
                    continue
                category = str(p.get("category") or "other").lower()
                try:
                    hours = max(0.25, min(12.0, float(p.get("visit_hours") or 1)))
                except (TypeError, ValueError):
                    hours = 1.0
                try:
                    day = max(1, int(p.get("day") or 1))
                except (TypeError, ValueError):
                    day = 1
                return {
                    "name": name, "town": town or h.get("city"), "where": where,
                    "category": category if CATEGORY_RE.match(category) else "other",
                    "description": _text(p.get("description"), 240),
                    "visit_hours": hours, "day": day,
                    "latitude": h["latitude"], "longitude": h["longitude"],
                    "address": h.get("display_address"),
                }
        logger.info("Trip place not verified on the map: %s (%s)", name, where)
        return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        return [p for p in pool.map(locate, _candidates(raw)) if p]


def _route_through(o_pt, d_pt, direct: Dict, stops: List[Dict[str, Any]]) -> Dict:
    """Driving route through the on-the-way stops (in route order), unless that is a long detour."""
    line = [tuple(p) for p in direct["points"]]
    stops = sorted(stops, key=lambda s: distance_to_route_km((s["latitude"], s["longitude"]), line)[1])
    limit = direct["distance_km"] * MAX_DETOUR + 15
    while stops:
        cand = driving_route(o_pt, d_pt, via=[(s["latitude"], s["longitude"]) for s in stops])
        if cand["source"] == "osrm" and cand["distance_km"] <= limit:
            return cand
        if cand["source"] != "osrm":
            break
        # Drop the stop furthest from the direct route and try again
        far = max(stops, key=lambda s: distance_to_route_km((s["latitude"], s["longitude"]), line)[0])
        stops = [s for s in stops if s is not far]
    return direct


def _finish_places(places: List[Dict[str, Any]], route: Dict) -> List[Dict[str, Any]]:
    line = [tuple(p) for p in route["points"]]
    kept = []
    for p in places:
        off, along = distance_to_route_km((p["latitude"], p["longitude"]), line)
        if p["where"] == "on_the_way" and off > ON_ROUTE_KM:
            logger.info("Trip stop dropped, off the final route: %s (%.1f km)", p["name"], off)
            continue
        kept.append({**p, "km_off_route": round(off, 1), "km_from_start": round(along, 1)})
    kept.sort(key=lambda p: (p["where"] != "on_the_way", p["km_from_start"] if p["where"] == "on_the_way" else 0))
    for i, p in enumerate(kept, 1):
        p["order"] = i
    return kept


def _clean_days(raw, days: int) -> List[Dict[str, Any]]:
    out = []
    for d in (raw or [])[:days]:
        if not isinstance(d, dict):
            continue
        items = []
        for it in (d.get("items") or [])[:12]:
            if isinstance(it, dict) and it.get("activity"):
                time_s = _text(it.get("time"), 5)
                items.append({"time": time_s if re.fullmatch(r"\d{1,2}:\d{2}", time_s) else None,
                              "activity": _text(it.get("activity"), 240),
                              "place": _text(it.get("place"), 120) or None})
        out.append({"day": len(out) + 1, "title": _text(d.get("title"), 80) or f"Day {len(out) + 1}", "items": items})
    return out


def _list(raw, limit=8, size=200) -> List[str]:
    return [_text(x, size) for x in (raw or []) if isinstance(x, str) and x.strip()][:limit]


def _fallback_days(req, origin, dest, route) -> List[Dict[str, Any]]:
    days = [{"day": 1, "title": f"Travel to {dest['name'].split(',')[0]}", "items": [
        {"time": "07:00", "activity": f"Start from {origin['name']} (about {route['distance_km']} km, {route['duration_h']} h by road)", "place": None},
        {"time": None, "activity": "Take a break every 2 hours; check the weather and road conditions", "place": None},
    ]}]
    for n in range(2, req["days"] + 1):
        days.append({"day": n, "title": f"Explore {dest['name'].split(',')[0]}", "items": [
            {"time": None, "activity": "Explore the area; ask a TrustTrip certified guide for local tips", "place": None}]})
    return days


# ---------------------------------------------------------------------------
# Plan, save, read
# ---------------------------------------------------------------------------

def plan_trip(user_id: int, data: Dict[str, Any], location: Optional[Dict[str, float]] = None, supabase=None) -> Dict[str, Any]:
    req = validate_request(data, location)
    here = (location["latitude"], location["longitude"]) if location else None
    if req["origin"]:
        origin = _find(req["origin"], here, "origin")
    else:
        origin = {"name": _text(data.get("origin_label"), 120) or "Your location",
                  "latitude": round(float(location["latitude"]), 5), "longitude": round(float(location["longitude"]), 5)}
    dest = _find(req["destination"], (origin["latitude"], origin["longitude"]), "destination")
    o_pt, d_pt = (origin["latitude"], origin["longitude"]), (dest["latitude"], dest["longitude"])
    straight = haversine_km(o_pt, d_pt)
    if straight > MAX_TRIP_KM:
        raise TripError(f"That's about {round(straight):,} km away. TrustTrip plans road trips up to {MAX_TRIP_KM:,} km.", 400,
                        {"destination": "Too far for a road trip"})
    if straight < 1:
        raise TripError("The start and destination are the same place. Pick a destination to travel to.", 400,
                        {"destination": "Same as the start"})

    direct = driving_route(o_pt, d_pt)
    ai = _ask_plan(req, origin, dest, direct) or {}
    places: List[Dict[str, Any]] = []
    route = direct
    if ai:
        found = _locate_places(ai.get("places") or [], [tuple(p) for p in direct["points"]], d_pt,
                               AT_REGION_KM if dest.get("region") else AT_DESTINATION_KM)
        at_dest = [p for p in found if p["where"] == "destination"]
        if dest.get("region") and at_dest:
            # "Goa" is a whole state: arrive at its nearest real place instead of the state's centre
            arrival = min(at_dest, key=lambda p: haversine_km(o_pt, (p["latitude"], p["longitude"])))
            dest = {**dest, "latitude": arrival["latitude"], "longitude": arrival["longitude"], "arrival": arrival["name"]}
            d_pt = (dest["latitude"], dest["longitude"])
            direct = driving_route(o_pt, d_pt)
        stops = [p for p in found if p["where"] == "on_the_way"]
        route = _route_through(o_pt, d_pt, direct, stops) if stops else direct
        places = _finish_places(found, route)
    days = _clean_days(ai.get("days"), req["days"]) or _fallback_days(req, origin, dest, route)
    budget = ai.get("budget") if isinstance(ai.get("budget"), dict) else {}
    plan = {
        "summary": _text(ai.get("summary"), 600) or f"{req['days']}-day trip from {origin['name']} to {dest['name']}.",
        "best_time": _text(ai.get("best_time"), 300) or None,
        "budget": {"level": req["budget"], "estimate_per_person": _text(budget.get("estimate_per_person"), 80) or None,
                   "notes": _text(budget.get("notes"), 240) or None},
        "days": days,
        "tips": _list(ai.get("tips")),
        "safety_tips": _list(ai.get("safety_tips")) or [
            "Save 112 (emergency), 108 (ambulance) and 1091 (women helpline).",
            "Avoid driving on ghat roads after dark; share your live location with family."],
        "packing": _list(ai.get("packing"), 12, 80),
        "ai": bool(ai),
    }
    now = datetime.now(timezone.utc).isoformat()
    row = {
        "user_id": int(user_id),
        "title": _text(ai.get("title"), 160) or f"{origin['name'].split(',')[0]} to {dest['name'].split(',')[0]}",
        "origin": origin, "destination": dest, "days": req["days"],
        "start_date": req["start_date"].isoformat() if req["start_date"] else None,
        "travel_mode": req["travel_mode"], "interests": req["interests"],
        "route": route, "places": places, "plan": plan, "status": "PLANNED",
        "created_at": now, "updated_at": now,
    }
    sb = supabase or get_supabase()
    res = sb.table("trips").insert(row).execute()
    return (res.data or [row])[0]


def list_trips(user_id: int, supabase=None) -> List[Dict[str, Any]]:
    sb = supabase or get_supabase()
    rows = (sb.table("trips").select("id, title, origin, destination, days, start_date, travel_mode, status, route, places, created_at")
            .eq("user_id", int(user_id)).order("created_at", desc=True).limit(50).execute().data or [])
    for r in rows:  # the list only needs a summary
        route = r.pop("route", None) or {}
        r["distance_km"], r["duration_h"] = route.get("distance_km"), route.get("duration_h")
        r["place_count"] = len(r.pop("places", None) or [])
    return rows


def get_trip(user_id: int, trip_id: int, supabase=None) -> Optional[Dict[str, Any]]:
    sb = supabase or get_supabase()
    rows = sb.table("trips").select("*").eq("id", int(trip_id)).eq("user_id", int(user_id)).limit(1).execute().data
    return (rows or [None])[0]


def update_trip(user_id: int, trip_id: int, data: Dict[str, Any], supabase=None) -> Optional[Dict[str, Any]]:
    sb = supabase or get_supabase()
    if not get_trip(user_id, trip_id, sb):
        return None
    patch: Dict[str, Any] = {}
    if "title" in data:
        title = _text(data.get("title"), 160)
        if len(title) < 2:
            raise TripError("Give the trip a name.", 400, {"title": "Too short"})
        patch["title"] = title
    if "status" in data:
        status = str(data.get("status") or "").upper()
        if status not in STATUSES:
            raise TripError("Status must be PLANNED, ONGOING or COMPLETED.", 400, {"status": "Invalid"})
        patch["status"] = status
    if not patch:
        raise TripError("Nothing to change.", 400)
    patch["updated_at"] = datetime.now(timezone.utc).isoformat()
    sb.table("trips").update(patch).eq("id", int(trip_id)).eq("user_id", int(user_id)).execute()
    return get_trip(user_id, trip_id, sb)


def delete_trip(user_id: int, trip_id: int, supabase=None) -> bool:
    sb = supabase or get_supabase()
    if not get_trip(user_id, trip_id, sb):
        return False
    sb.table("trips").delete().eq("id", int(trip_id)).eq("user_id", int(user_id)).execute()
    return True
