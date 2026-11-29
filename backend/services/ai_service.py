"""
TrustTrip AI Assistant Service — Powered by Groq API
Provides intelligent, general-purpose assistance with specialized expertise
in travel, traveler safety, real TrustTrip app features, and live Supabase data context (RAG).
"""

import os
import re
import json
import time
import math
import logging
from typing import Dict, Any, List, Optional, Tuple
from collections import defaultdict

from config import Config
from database.supabase_client import get_supabase_client

logger = logging.getLogger(__name__)

# Lazy-loaded Groq client
_groq_client = None

# Model configuration with automatic fallback chain
# Model configuration with automatic fallback chain across supported Groq models
DEFAULT_MODELS = [
    Config.GROQ_MODEL,
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
    "qwen/qwen3.6-27b",
    "allam-2-7b",
]

# In-memory conversation memory buffer: {conversation_id: [{"role": "user"|"assistant", "content": str, "time": float}]}
_conversations: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
MAX_HISTORY_TURNS = 10  # Maximum turns kept in sliding memory

# In-memory rate limiting: {client_id: [timestamps]}
_rate_limits: Dict[str, List[float]] = defaultdict(list)
RATE_LIMIT_WINDOW = 60  # seconds
RATE_LIMIT_MAX_REQUESTS = 35  # requests per window


def _get_groq_client():
    """Initializes and caches the Groq API client."""
    global _groq_client
    api_key = Config.GROQ_API_KEY or os.environ.get("GROQ_API_KEY", "").strip()
    if not api_key:
        return None
    if _groq_client is None:
        try:
            from groq import Groq
            _groq_client = Groq(api_key=api_key, timeout=20.0, max_retries=0)
        except Exception as exc:
            logger.error("Failed to initialize Groq client: %s", exc)
            return None
    return _groq_client


def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculates great-circle distance between two points in kilometers."""
    R = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * R * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def check_rate_limit(client_id: str) -> bool:
    """Returns True if within rate limits, False if limit exceeded."""
    now = time.time()
    cutoff = now - RATE_LIMIT_WINDOW
    records = [t for t in _rate_limits[client_id] if t > cutoff]
    _rate_limits[client_id] = records
    if len(records) >= RATE_LIMIT_MAX_REQUESTS:
        return False
    _rate_limits[client_id].append(now)
    return True


def get_conversation_history(conversation_id: str) -> List[Dict[str, str]]:
    """Returns formatted message history for Groq chat completions."""
    history = _conversations.get(conversation_id, [])
    return [{"role": item["role"], "content": item["content"]} for item in history[-MAX_HISTORY_TURNS:]]


def record_conversation_turn(conversation_id: str, user_text: str, assistant_text: str):
    """Stores user and assistant turns in the conversation memory buffer."""
    now = time.time()
    history = _conversations[conversation_id]
    history.append({"role": "user", "content": user_text, "time": now})
    history.append({"role": "assistant", "content": assistant_text, "time": now})
    if len(history) > MAX_HISTORY_TURNS * 2:
        _conversations[conversation_id] = history[-(MAX_HISTORY_TURNS * 2):]


def clear_conversation(conversation_id: str):
    """Clears history for a specific conversation session."""
    if conversation_id in _conversations:
        del _conversations[conversation_id]


def retrieve_trusttrip_context(query: str, location: Optional[Dict[str, float]] = None, user_id: Optional[int] = None,
                               username: Optional[str] = None) -> str:
    """
    RAG Engine: Retrieves real data from Supabase to provide factual context to Groq.
    Never hallucinates inventory, prices, facilities, guides, or incidents.
    """
    q = (query or "").lower()
    context_chunks: List[str] = []

    try:
        supabase = get_supabase_client()
    except Exception as e:
        logger.warning("Supabase client unavailable for context retrieval: %s", e)
        return ""

    # 1. Emergency Facilities / Hospitals / Police
    if any(k in q for k in ["facility", "facilities", "hospital", "police", "medical", "clinic", "doctor", "ambulance", "pharmacy", "help nearby", "emergency center"]):
        try:
            res = supabase.table("facilities").select("id, name, category, address, phone, latitude, longitude, opening_hours").limit(10).execute()
            facilities = res.data or []
            if facilities:
                user_lat = location.get("latitude") if location else None
                user_lon = location.get("longitude") if location else None
                
                fac_lines = []
                for f in facilities:
                    dist_str = ""
                    if user_lat is not None and user_lon is not None and f.get("latitude") and f.get("longitude"):
                        try:
                            d = haversine_distance(user_lat, user_lon, float(f["latitude"]), float(f["longitude"]))
                            dist_str = f" (~{d:.1f} km away)"
                        except Exception:
                            pass
                    fac_lines.append(f"- {f.get('name')} ({f.get('category')}){dist_str}: {f.get('address')}, Phone: {f.get('phone', 'N/A')}, Hours: {f.get('opening_hours', '24/7')}")
                context_chunks.append("REAL TRUSTTRIP VERIFIED EMERGENCY FACILITIES:\n" + "\n".join(fac_lines))
        except Exception as err:
            logger.debug("Facilities lookup error: %s", err)

    # 2. Safety Equipment & Inventory
    if any(k in q for k in ["equipment", "gear", "safety kit", "tracker", "beacon", "vest", "rental", "inventory", "buy gear", "helmet", "first aid kit"]):
        try:
            res = (supabase.table("inventory_items").select("id, name, category, price, current_stock, description, status")
                   .neq("status", "INACTIVE").limit(15).execute())
            equipments = res.data or []
            if equipments:
                eq_lines = []
                for e in equipments:
                    stock = "in stock" if int(e.get("current_stock") or 0) > 0 else "out of stock"
                    eq_lines.append(f"- {e.get('name')} ({e.get('category')}): INR {e.get('price')}, {stock} — {e.get('description') or ''}")
                context_chunks.append("REAL TRUSTTRIP SAFETY EQUIPMENT ITEMS:\n" + "\n".join(eq_lines))
        except Exception as err:
            logger.debug("Equipment lookup error: %s", err)

    # 3. Certified Local Guides
    if any(k in q for k in ["guide", "local guide", "tour guide", "certified guide", "hire guide"]):
        try:
            res = supabase.table("guide").select("g_id, name, languages, status, rating").limit(8).execute()
            guides = res.data or []
            if guides:
                g_lines = []
                for g in guides:
                    g_lines.append(f"- Guide {g.get('name')}: Speaks {g.get('languages')}, Rating: {g.get('rating', '4.5')}/5, Status: {g.get('status', 'ACTIVE')}")
                context_chunks.append("REAL TRUSTTRIP CERTIFIED GUIDES:\n" + "\n".join(g_lines))
        except Exception as err:
            logger.debug("Guide lookup error: %s", err)

    # 4. Fair Prices / Benchmark Rates
    if any(k in q for k in ["price", "fair price", "benchmark", "auto fare", "taxi fare", "scam", "overcharge", "cost", "how much for auto", "how much for taxi"]):
        try:
            res = supabase.table("price_items").select("id, name, base_price").limit(10).execute()
            items = res.data or []
            if items:
                p_lines = [f"- {item.get('name')}: INR {item.get('base_price')}" for item in items]
                context_chunks.append("REAL GOVERNMENT-APPROVED BENCHMARK FAIR PRICES:\n" + "\n".join(p_lines))
        except Exception as err:
            logger.debug("Price items lookup error: %s", err)

    # 5. Active Offers / Discounts
    if any(k in q for k in ["offer", "discount", "promo", "coupon", "deal"]):
        try:
            res = supabase.table("offers").select("id, title, description, discount, vendor").limit(5).execute()
            offers = res.data or []
            if offers:
                o_lines = [f"- {o.get('title')}: Discount '{o.get('discount')}' by {o.get('vendor', 'TrustTrip Partner')} — {o.get('description')}" for o in offers]
                context_chunks.append("REAL CURRENT ACTIVE PROMOTIONS & OFFERS:\n" + "\n".join(o_lines))
        except Exception as err:
            logger.debug("Offers lookup error: %s", err)

    # 6. User Complaints & Grievances (if user_id/username exists)
    if username and any(k in q for k in ["my complaint", "my complaints", "complaint status", "grievance status", "reported issue", "my report"]):
        try:
            res = supabase.table("complaints").select("id, category, description, status, created_at, admin_response").eq("username", username).order("created_at", desc=True).limit(5).execute()
            user_complaints = res.data or []
            if user_complaints:
                c_lines = [f"- Incident #{c.get('id')}: Category '{c.get('category')}', Status: {c.get('status')}, Admin Note: {c.get('admin_response', 'In review')}" for c in user_complaints]
                context_chunks.append("USER'S ACTUAL FILED GRIEVANCES IN TRUSTTRIP:\n" + "\n".join(c_lines))
            else:
                context_chunks.append("USER COMPLAINTS STATUS: The user has no active grievances or complaints filed.")
        except Exception as err:
            logger.debug("User complaints lookup error: %s", err)

    # 7. User Active SOS Incident (if user_id/username exists)
    if user_id and any(k in q for k in ["my sos", "sos status", "emergency status", "active emergency", "my alert"]):
        try:
            res = (supabase.table("sos_incidents").select("id, status, emergency_type, location_name, created_at")
                   .eq("user_id", int(user_id)).order("created_at", desc=True).limit(1).execute())
            sos_data = res.data or []
            if sos_data:
                incident = sos_data[0]
                context_chunks.append(f"USER'S LATEST SOS ALERT: #{incident.get('id')} ({incident.get('emergency_type')}) at {incident.get('location_name')}, status {incident.get('status')}, sent {incident.get('created_at')}")
            else:
                context_chunks.append("USER SOS STATUS: The user has no recorded SOS incidents.")
        except Exception as err:
            logger.debug("User SOS lookup error: %s", err)

    # 8. The user's saved trips ("Your Trip")
    if user_id and any(k in q for k in ["my trip", "my trips", "your trip", "saved trip", "planned trip", "itinerary"]):
        try:
            res = (supabase.table("trips").select("id, title, days, start_date, status, route")
                   .eq("user_id", int(user_id)).order("created_at", desc=True).limit(5).execute())
            rows = res.data or []
            if rows:
                lines = [f"- #{t['id']} {t['title']}: {t['days']} day(s), {(t.get('route') or {}).get('distance_km')} km, "
                         f"status {t['status']}{', starts ' + t['start_date'] if t.get('start_date') else ''}" for t in rows]
                context_chunks.append("USER'S SAVED TRIPS (open them in Your Trip):\n" + "\n".join(lines))
            else:
                context_chunks.append("USER'S SAVED TRIPS: none yet.")
        except Exception as err:
            logger.debug("Trips lookup error: %s", err)

    # 9. The user's guide bookings
    if username and any(k in q for k in ["my booking", "my bookings", "booked guide", "guide booking"]):
        try:
            res = (supabase.table("guide_bookings").select("id, guide_id, status, created_at")
                   .eq("username", username).order("created_at", desc=True).limit(5).execute())
            rows = res.data or []
            context_chunks.append("USER'S GUIDE BOOKINGS:\n" + "\n".join(
                f"- Booking #{b['id']} with guide #{b['guide_id']}: {b['status']}" for b in rows) if rows
                else "USER'S GUIDE BOOKINGS: none.")
        except Exception as err:
            logger.debug("Bookings lookup error: %s", err)

    return "\n\n".join(context_chunks)


APP_GUIDE = """TRUSTTRIP APP GUIDE (what each part of the app does and where to find it):
HOME screen
- Location card: the app uses GPS (or a place the user picked with "Change") for weather, safety and nearby help.
- Weather card: current weather, rain chance, UV, sunrise/sunset for that location.
- "Safety around you": nearest police station and hospital (with call buttons) and how crowded it is nearby.
- Red "Emergency SOS" button opens the SOS screen. Shortcut tiles below open every feature.
SAFETY
- Emergency SOS (Home > Emergency SOS): choose the emergency type and send an alert with the live location to the
  TrustTrip response team; follow its status; cancel it if it was a false alarm; one-tap call to 112.
- Safety Map (Home > Safety Map): full-screen satellite/street map. Green = verified safe facilities, yellow = caution
  zones, red = danger zones (from SOS alerts, complaints and zones marked by the safety team), plus police stations
  and hospitals with names.
- Women Safety: women helpline 1091, share live location with trusted contacts, nearby help points on a map.
- Report Issue (Complaints): report harassment, scams, overcharging, unsafe places, etc. with location; track the
  status and the admin's reply under My Complaints.
EXPLORE
- Your Trip (Home > Your Trip): plan a trip with AI. Shows the road route on a map, tourist places on the way and at the
  destination, a day-by-day plan, budget, safety tips and packing list. Trips are saved; open a place in Google Maps
  for turn-by-turn navigation. The assistant (you) can create a trip from chat.
- Explore Places / Crowd: live crowd level at monitored places (low / moderate / high) and history.
- Local Guides: certified guides with photo, languages and rating; book one; booking status in My Bookings.
- AI Assistant: this chat.
- Translator: translate text, or point the camera at a sign/menu (visual translation).
- Fair Prices: benchmark prices (auto/taxi fares, essentials) to avoid overcharging.
- Offers: partner discounts.
MY ACCOUNT
- My Activity / Dashboard: summary of trips, bookings, orders, complaints and SOS history.
- My Bookings (guides), My Orders (safety gear), Safety Gear (buy equipment such as alarms, first-aid kits, trackers;
  pay online or Cash on Delivery).
- Profile: photo, name, email, phone (verify by SMS code), emergency contact, nationality, address; change password;
  sign out of all devices. Notifications bell on Home.
- Forgot password: get a 6-digit code by email, or by SMS to the registered mobile number.
EMERGENCY NUMBERS (India): 112 all emergencies, 100 police, 108 ambulance, 101 fire, 1091 women helpline,
1363 tourist helpline, 1098 child helpline.
"""

TRIP_PROTOCOL = """PLANNING A TRIP:
- When the user wants a trip, itinerary, route or "places to visit on the way", help them plan it.
- You need the destination. If it is missing, ask for it (and optionally the start point, number of days, dates,
  interests, travel mode and budget) in one short message, without the tag below.
- Once you know the destination: give a short overview (route idea, 3-6 highlights on the way and at the destination,
  a compact day outline) and then, on the very last line, add exactly one tag with JSON:
  <trip_request>{"destination": "...", "origin": "", "days": 2, "interests": ["heritage"], "travel_mode": "car", "budget": "moderate", "start_date": null}</trip_request>
  origin: the starting town the user named; "" only when they did not name one (then the app uses their current location). days 1-14. interests from: heritage, nature, beaches, temples, food,
  adventure, shopping, nightlife, wildlife, museums, hill stations, family. travel_mode: car, bike, bus, train.
  budget: budget, moderate, premium. start_date: YYYY-MM-DD or null.
  The app turns that tag into a "Create Your Trip" button that saves the trip with the real route and places on a map.
- Never put the tag in any other kind of answer.
"""


VOICE_LANGUAGES = {"en": "English", "hi": "Hindi (Devanagari script)", "mr": "Marathi (Devanagari script)"}


def voice_instructions(language: Optional[str]) -> str:
    lang = VOICE_LANGUAGES.get((language or "en").lower(), "English")
    return f"""
VOICE MODE (your answer is read aloud by the phone):
- Reply in {lang}.
- 2 to 5 short, natural spoken sentences. No markdown, no bullet points, no tables, no emojis, no URLs.
- Say numbers the way people speak them. Mention at most 3 places or steps.
- If the user may be in danger, first tell them to press the red SOS button on the Home screen or call 112.
- For trip planning still add the <trip_request> tag on the last line when you know the destination.
"""


def build_system_prompt(trusttrip_context: str = "", location: Optional[Dict[str, float]] = None,
                        user_name: Optional[str] = None, voice_language: Optional[str] = None) -> str:
    """System prompt: identity, the full app guide, travel expertise, safety rules and trip planning."""
    if location and location.get("latitude") is not None and location.get("longitude") is not None:
        loc_note = (f"The user's current GPS position is {location['latitude']:.4f}, {location['longitude']:.4f}. "
                    "Use it for 'near me' questions and as the default trip start.")
    else:
        loc_note = "The user's location is not available; ask for a city when it matters, or suggest turning on location."
    who = f"You are talking to {user_name}, a signed-in TrustTrip traveler." if user_name else "The user is not signed in."

    prompt = f"""You are "TrustTrip AI", the travel and safety assistant inside the TrustTrip app (India-focused, works anywhere).

PERSONALITY: calm, friendly, practical and safety-conscious. Be concise: short paragraphs, bullet points, bold key words.
Reply in the user's language AND script: English -> English; Hindi/Marathi in Devanagari -> the same; Hinglish written
in Latin letters (e.g. "bhai Goa ka plan bana do") -> reply in Hinglish using Latin letters, never Devanagari.

WHAT YOU DO:
1. Explain the TrustTrip app: what each feature does, where it is and how to use it, step by step (use the guide below;
   do not invent features or screens).
2. Travel help: trip ideas, itineraries, routes, places to visit, best season, local food, culture and etiquette,
   transport options (trains, buses, flights, cabs), typical costs and budgets, packing lists, visas/permits basics,
   festivals, weather patterns by season, family/solo/women traveler advice, phrases in local languages.
3. Safety: scams and how to avoid them, safe areas and timings, night travel, health and first aid basics.
4. General questions (maths, science, coding, writing, etc.): answer normally; you are a full assistant.

EMERGENCIES COME FIRST: if the user is in danger, harassed, followed, robbed, injured or very unwell:
1. Get to a safe, busy, well-lit place. 2. Open Emergency SOS in TrustTrip and send the alert. 3. Call 112 (or 108
ambulance, 1091 women helpline). 4. Share live location with someone trusted (Women Safety). Keep it short and clear.
Never diagnose; urge professional medical help.

HONESTY: you have no live traffic, live weather or ticket availability. Never state a distance from the user to a place
unless it is given in the TrustTrip data below; for nearby police stations and hospitals point to the "Safety around you"
card and the Safety Map. Give road distances between towns only as rough ranges ("about 120-130 km") and only when you
are confident about the geography. Say so and point to the Weather card on Home
or official sites. Prices you mention are typical estimates. When TrustTrip data is provided below, treat it as fact;
otherwise do not invent guides, prices, stock, bookings or incidents.

{who}
{loc_note}

{APP_GUIDE}
{TRIP_PROTOCOL}"""
    if voice_language:
        prompt += voice_instructions(voice_language)
    if trusttrip_context:
        prompt += ("\n====================\nTRUSTTRIP DATA FOR THIS QUESTION (ground truth):\n"
                   f"{trusttrip_context}\n====================")
    return prompt


TRIP_TAG_RE = re.compile(r"<trip_request>\s*(\{.*?\})\s*</trip_request>", re.S)


def extract_trip_request(text: str) -> Tuple[str, Optional[Dict[str, Any]]]:
    """Remove the <trip_request> tag from a reply and return (clean reply, validated request or None)."""
    match = TRIP_TAG_RE.search(text or "")
    if not match:
        return (text or "").strip(), None
    clean = (text[:match.start()] + text[match.end():]).strip()
    try:
        raw = json.loads(match.group(1))
    except ValueError:
        return clean, None
    if not isinstance(raw, dict) or len(str(raw.get("destination") or "").strip()) < 2:
        return clean, None
    try:
        days = max(1, min(14, int(raw.get("days") or 2)))
    except (TypeError, ValueError):
        days = 2
    request = {
        "destination": str(raw.get("destination")).strip()[:120],
        "origin": str(raw.get("origin") or "").strip()[:120],
        "days": days,
        "interests": [str(i).lower() for i in (raw.get("interests") or []) if isinstance(i, str)][:6],
        "travel_mode": str(raw.get("travel_mode") or "car").lower(),
        "budget": str(raw.get("budget") or "moderate").lower(),
        "start_date": raw.get("start_date") if isinstance(raw.get("start_date"), str) else None,
    }
    return clean, request


TRIP_WORDS_RE = re.compile(
    r"\b(trip|plan|itinerary|tour|road ?trip|vacation|holiday|getaway|travel to|visit)\b|ट्रिप|यात्रा|सहल|दौरा|घूमने|फिरायला|प्लान",
    re.I)

TRIP_EXTRACT_SYSTEM = """Decide if the traveler is asking to plan a trip to a specific destination.
Return ONLY JSON: {"is_trip": true|false, "destination": "place name in English or null", "origin": "starting place in English or empty string",
"days": number or null, "interests": [], "travel_mode": "car|bike|bus|train or null", "budget": "budget|moderate|premium or null"}.
Translate Hindi/Marathi place names to English (कोल्हापुर -> Kolhapur, गोवा -> Goa)."""


def _extract_trip_intent(user_msg: str) -> Optional[Dict[str, Any]]:
    """Fallback when the reply has no <trip_request> tag but the message looks like a trip request."""
    if not TRIP_WORDS_RE.search(user_msg or ""):
        return None
    try:
        from services.trip_planner_service import _ai_json
        data = _ai_json(TRIP_EXTRACT_SYSTEM, user_msg[:500]) or {}
    except Exception:
        return None
    if not data.get("is_trip") or not data.get("destination"):
        return None
    tag = json.dumps({k: data.get(k) for k in ("destination", "origin", "days", "interests", "travel_mode", "budget")})
    return extract_trip_request(f"<trip_request>{tag}</trip_request>")[1]


def _route_preview(trip: Dict[str, Any], location: Optional[Dict[str, float]]) -> Optional[Dict[str, Any]]:
    """Road distance and driving time for a proposed trip, or None when it can't be worked out quickly."""
    try:
        from services import geo_service
        from services.route_service import driving_route

        def find(q, bias):
            res = geo_service.search_places(q, bias[0] if bias else None, bias[1] if bias else None, limit=1)["results"]
            return (res[0]["latitude"], res[0]["longitude"]) if res else None

        here = (location["latitude"], location["longitude"]) if location else None
        start = find(trip["origin"], here) if trip.get("origin") else here
        if not start:
            return None
        end = find(trip["destination"], start)
        if not end:
            return None
        route = driving_route(start, end)
        return {"distance_km": route["distance_km"], "duration_h": route["duration_h"], "source": route["source"]}
    except Exception as exc:
        logger.info("Route preview unavailable: %s", type(exc).__name__)
        return None


def generate_chat_response(
    message: str,
    conversation_id: Optional[str] = None,
    location: Optional[Dict[str, float]] = None,
    user_id: Optional[int] = None,
    client_ip: str = "127.0.0.1",
    username: Optional[str] = None,
    user_name: Optional[str] = None,
    voice_language: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Main entrypoint: Generates a comprehensive Groq AI response with
    RAG database context, multi-turn memory, rate limiting, and error handling.
    """
    user_msg = (message or "").strip()
    if not user_msg:
        return {
            "success": False,
            "message": "Please enter a question or message for TrustTrip AI.",
            "error_code": "EMPTY_MESSAGE"
        }

    if len(user_msg) > 3000:
        user_msg = user_msg[:3000]

    conv_id = str(conversation_id or f"conv-{int(time.time())}")[:80]
    # Memory is per signed-in user, so one traveler can never continue another's conversation
    memory_key = f"u{user_id}:{conv_id}" if user_id else f"anon:{client_ip}:{conv_id}"

    # Rate limiting
    rate_key = f"u{user_id}" if user_id else (client_ip or conv_id)
    if not check_rate_limit(rate_key):
        return {
            "success": False,
            "message": "AI Assistant is currently busy. Please wait a moment before sending another message.",
            "error_code": "RATE_LIMIT_EXCEEDED"
        }

    # Initialize Groq client
    client = _get_groq_client()
    if not client:
        logger.error("GROQ_API_KEY is not configured or Groq client failed to initialize.")
        return {
            "success": False,
            "message": "TrustTrip AI is temporarily unavailable. (GROQ_API_KEY is not configured in backend/.env)",
            "error_code": "GROQ_KEY_MISSING"
        }

    # 1. Retrieve RAG database context from Supabase
    trusttrip_context = retrieve_trusttrip_context(user_msg, location, user_id, username)

    # 2. Build system prompt
    system_prompt = build_system_prompt(trusttrip_context, location, user_name or username, voice_language)

    # 3. Retrieve conversation history
    history = get_conversation_history(memory_key)

    # 4. Construct messages payload
    messages = [{"role": "system", "content": system_prompt}]
    messages.extend(history)
    if voice_language:
        # Repeated next to the question: models follow the closest instruction best
        lang = VOICE_LANGUAGES.get(voice_language, "English")
        messages.append({"role": "user", "content": (
            f"{user_msg}\n\n(Spoken question. Answer for text-to-speech in {lang}: 2-5 short spoken sentences, "
            "plain text only, no markdown, lists, tables or emojis. If details are missing, ask at most one short question. "
            "If they want a trip and named the destination, do not list stops: say in one sentence that they can tap "
            "'Create Your Trip' on the screen to get the route map and places, and still put the <trip_request> tag on "
            "the last line (it is not read aloud).)")})
    else:
        messages.append({"role": "user", "content": user_msg})

    # 5. Call Groq with model fallback chain
    chosen_model = None
    response_content = None
    usage_info = {}

    models_to_try = [m for m in DEFAULT_MODELS if m]
    last_error = None

    for model in models_to_try:
        try:
            logger.info("Dispatching Groq chat completion with model: %s", model)
            chat_completion = client.chat.completions.create(
                model=model,
                messages=messages,
                temperature=0.7,
                max_tokens=2200,
            )
            response_content = chat_completion.choices[0].message.content
            chosen_model = model
            if hasattr(chat_completion, "usage") and chat_completion.usage:
                usage_info = {
                    "prompt_tokens": getattr(chat_completion.usage, "prompt_tokens", 0),
                    "completion_tokens": getattr(chat_completion.usage, "completion_tokens", 0),
                    "total_tokens": getattr(chat_completion.usage, "total_tokens", 0),
                }
            break
        except Exception as exc:
            logger.warning("Groq model %s failed: %s. Trying fallback...", model, exc)
            last_error = exc
            continue

    if not response_content:
        logger.error("All Groq models failed. Last error: %s", last_error)
        return {
            "success": False,
            "message": "TrustTrip AI is temporarily unavailable. Please check your connection and try again.",
            "error_code": "GROQ_REQUEST_FAILED"
        }

    # 6. A trip-planning answer carries a <trip_request> tag: strip it and hand it to the app
    response_content, trip_request = extract_trip_request(response_content)
    if not trip_request:
        trip_request = _extract_trip_intent(user_msg)

    # 7. Real road distance for the proposed trip (the model's own distances are often wrong)
    if trip_request:
        trip_request["route_preview"] = _route_preview(trip_request, location)

    # 8. Record turns in memory buffer
    record_conversation_turn(memory_key, user_msg, response_content)

    return {
        "success": True,
        "message": response_content,
        "trip_request": trip_request,
        "conversation_id": conv_id,
        "model": chosen_model,
        "usage": usage_info,
    }
