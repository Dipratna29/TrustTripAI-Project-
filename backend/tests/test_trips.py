"""
"Your Trip" planning and the assistant's trip hand-off, with the map, router and AI mocked:
places the AI suggests are kept only when they really lie on the route or near the destination,
trips belong to their owner, and the chat reply's <trip_request> tag becomes a structured request.
"""

import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from routes import trip_routes
from services import ai_service, route_service
from services import trip_planner_service as tps
from tests.auth_helpers import issue_token
from tests.fake_supabase import FakeSupabase

# Kolhapur -> Panaji (Goa) along a simplified line through Amboli
KOLHAPUR = {"name": "Kolhapur", "city": "Kolhapur", "state": "Maharashtra", "latitude": 16.705, "longitude": 74.243}
PANAJI = {"name": "Panaji", "city": "Panaji", "state": "Goa", "latitude": 15.4909, "longitude": 73.8278}
ROUTE = {"points": [[16.705, 74.243], [16.30, 74.10], [15.96, 74.00], [15.70, 73.95], [15.4909, 73.8278]],
         "distance_km": 205.4, "duration_h": 4.6, "source": "osrm"}
MAP = {
    "kolhapur": KOLHAPUR,
    "panaji": PANAJI,
    "goa": PANAJI,
    "amboli waterfall, amboli": {"name": "Amboli Waterfall", "city": "Amboli", "latitude": 15.958, "longitude": 74.003},
    "fort aguada, candolim": {"name": "Fort Aguada", "city": "Candolim", "latitude": 15.492, "longitude": 73.773},
    # A real place with the same name far away (Rajasthan): must be rejected as "on the way"
    "city palace, kolhapur": {"name": "City Palace", "city": "Jaipur", "latitude": 26.925, "longitude": 75.823},
}
AI_PLAN = {
    "title": "Kolhapur to Goa coastal getaway",
    "summary": "Drive through the Western Ghats to Goa.",
    "best_time": "October to March",
    "budget": {"estimate_per_person": "INR 7,000 - 10,000", "notes": "fuel, stay, food"},
    "places": [
        {"name": "Fort Aguada", "town": "Candolim", "category": "heritage", "where": "destination", "description": "Portuguese fort", "visit_hours": 1.5, "day": 2},
        {"name": "Amboli Waterfall", "town": "Amboli", "category": "nature", "where": "on_the_way", "description": "Monsoon falls", "visit_hours": 1, "day": 1},
        {"name": "City Palace", "town": "Kolhapur", "category": "heritage", "where": "on_the_way", "description": "x", "day": 1},
        {"name": "Atlantis Lost Temple", "town": "Goa", "category": "temple", "where": "destination", "description": "invented", "day": 2},
    ],
    "days": [{"day": 1, "title": "Ghats drive", "items": [{"time": "07:00", "activity": "Leave Kolhapur", "place": None},
                                                         {"time": "11:00", "activity": "Amboli Waterfall stop", "place": "Amboli Waterfall"}]},
             {"day": 2, "title": "North Goa", "items": [{"time": "9:30", "activity": "Fort Aguada", "place": "Fort Aguada"},
                                                       {"time": "late", "activity": "Sunset at the beach", "place": None}]},
             {"day": 3, "title": "extra day beyond request", "items": []}],
    "tips": ["Start early to cross the ghats in daylight."],
    "safety_tips": ["Avoid Amboli ghat at night in the monsoon."],
    "packing": ["Raincoat", "Sunscreen"],
}


def fake_search(query, bias_lat=None, bias_lon=None, limit=8):
    hit = MAP.get(query.lower())
    return {"results": [dict(hit, display_address=hit["name"])] if hit else [], "provider": "test"}


class Base(unittest.TestCase):
    def setUp(self):
        trip_routes.PLAN_LIMITER.reset()
        self.db = FakeSupabase({"trips": []})
        self.client = app.test_client()
        self.h1 = {"Authorization": f"Bearer {issue_token(1, 'asha')}"}
        self.h2 = {"Authorization": f"Bearer {issue_token(2, 'ravi')}"}
        self.ai = AI_PLAN
        self.patches = [
            patch("services.trip_planner_service.get_supabase", return_value=self.db),
            patch("services.geo_service.search_places", side_effect=fake_search),
            patch("services.trip_planner_service.driving_route", return_value=ROUTE),
            patch("services.trip_planner_service._ai_json", side_effect=lambda *_: self.ai),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    def plan(self, headers=None, **body):
        payload = {"origin": "Kolhapur", "destination": "Goa", "days": 2, "interests": ["beaches", "heritage", "nonsense"]}
        payload.update(body)
        return self.client.post("/trips/plan", json=payload, headers=headers or self.h1)


class PlanTests(Base):
    def test_plan_keeps_only_places_that_are_really_on_the_route(self):
        res = self.plan()
        self.assertEqual(res.status_code, 201, res.get_json())
        trip = res.get_json()["trip"]
        self.assertEqual(trip["title"], "Kolhapur to Goa coastal getaway")
        self.assertEqual(trip["interests"], ["beaches", "heritage"])
        names = [(p["name"], p["where"], p["order"]) for p in trip["places"]]
        # Amboli (on the way) first, then Fort Aguada (destination); the far-away City Palace and the
        # invented temple are dropped.
        self.assertEqual(names, [("Amboli Waterfall", "on_the_way", 1), ("Fort Aguada", "destination", 2)])
        amboli = trip["places"][0]
        self.assertLess(amboli["km_off_route"], 2)
        self.assertGreater(amboli["km_from_start"], 50)
        plan = trip["plan"]
        self.assertEqual(len(plan["days"]), 2)  # never more days than asked for
        self.assertEqual([i["time"] for i in plan["days"][1]["items"]], ["9:30", None])
        self.assertEqual(plan["budget"]["level"], "moderate")
        self.assertTrue(plan["ai"])
        self.assertEqual(trip["route"]["distance_km"], 205.4)
        self.assertEqual(self.db.tables["trips"][0]["user_id"], 1)

    def test_current_location_is_the_default_start(self):
        res = self.plan(origin="", location={"latitude": 16.7207, "longitude": 74.4877}, origin_label="Yadrav")
        self.assertEqual(res.status_code, 201, res.get_json())
        self.assertEqual(res.get_json()["trip"]["origin"], {"name": "Yadrav", "latitude": 16.7207, "longitude": 74.4877})
        missing = self.plan(origin="")
        self.assertEqual((missing.status_code, list(missing.get_json()["errors"])), (400, ["origin"]))

    def test_trip_is_saved_with_a_simple_plan_when_the_ai_is_down(self):
        self.ai = None
        res = self.plan(days=3)
        self.assertEqual(res.status_code, 201)
        trip = res.get_json()["trip"]
        self.assertEqual((trip["places"], len(trip["plan"]["days"]), trip["plan"]["ai"]), ([], 3, False))
        self.assertIn("205.4 km", trip["plan"]["days"][0]["items"][0]["activity"])
        self.assertTrue(trip["plan"]["safety_tips"])

    def test_validation(self):
        for body, field in (({"destination": ""}, "destination"), ({"days": 0}, "days"), ({"days": 30}, "days"),
                            ({"start_date": "20/12/2026"}, "start_date")):
            res = self.plan(**body)
            self.assertEqual(res.status_code, 400, body)
            self.assertIn(field, res.get_json()["errors"])
        unknown = self.plan(destination="Atlantis")
        self.assertEqual((unknown.status_code, list(unknown.get_json()["errors"])), (400, ["destination"]))
        same = self.plan(destination="Kolhapur")
        self.assertEqual(same.status_code, 400)
        with patch.dict(MAP, {"london": {"name": "London", "city": "London", "latitude": 51.5, "longitude": -0.12}}):
            far = self.plan(destination="London")
        self.assertEqual(far.status_code, 400)
        self.assertIn("road trips", far.get_json()["message"])
        self.assertEqual(self.db.tables["trips"], [])

    def test_sign_in_required_and_rate_limited(self):
        self.assertEqual(self.client.post("/trips/plan", json={}).status_code, 401)
        for _ in range(trip_routes.PLAN_LIMITER.max_calls):
            self.plan(destination="")
        self.assertEqual(self.plan().status_code, 429)


class OwnershipTests(Base):
    def test_list_get_update_delete_only_own_trips(self):
        trip_id = self.plan().get_json()["trip"]["id"]
        mine = self.client.get("/trips", headers=self.h1).get_json()["trips"]
        self.assertEqual((len(mine), mine[0]["place_count"], mine[0]["distance_km"]), (1, 2, 205.4))
        self.assertNotIn("route", mine[0])
        self.assertEqual(self.client.get("/trips", headers=self.h2).get_json()["trips"], [])
        self.assertEqual(self.client.get(f"/trips/{trip_id}", headers=self.h2).status_code, 404)
        self.assertEqual(self.client.patch(f"/trips/{trip_id}", json={"status": "ONGOING"}, headers=self.h2).status_code, 404)
        self.assertEqual(self.client.delete(f"/trips/{trip_id}", headers=self.h2).status_code, 404)
        upd = self.client.patch(f"/trips/{trip_id}", json={"status": "ongoing", "title": "Goa!"}, headers=self.h1)
        self.assertEqual((upd.status_code, upd.get_json()["trip"]["status"], upd.get_json()["trip"]["title"]), (200, "ONGOING", "Goa!"))
        self.assertEqual(self.client.patch(f"/trips/{trip_id}", json={"status": "LOST"}, headers=self.h1).status_code, 400)
        self.assertEqual(self.client.delete(f"/trips/{trip_id}", headers=self.h1).status_code, 200)
        self.assertEqual(self.client.get(f"/trips/{trip_id}", headers=self.h1).status_code, 404)


class TripTagTests(unittest.TestCase):
    def test_tag_is_removed_and_parsed(self):
        reply = ('Here is a plan for **Goa**.\n- Day 1: drive via Amboli\n'
                 '<trip_request>{"destination": "Goa", "origin": "", "days": 40, "interests": ["beaches", 5], '
                 '"travel_mode": "Car", "budget": "budget", "start_date": "2026-12-20"}</trip_request>')
        clean, req = ai_service.extract_trip_request(reply)
        self.assertNotIn("trip_request", clean)
        self.assertTrue(clean.endswith("via Amboli"))
        self.assertEqual(req, {"destination": "Goa", "origin": "", "days": 14, "interests": ["beaches"],
                               "travel_mode": "car", "budget": "budget", "start_date": "2026-12-20"})

    def test_no_or_bad_tag(self):
        self.assertEqual(ai_service.extract_trip_request("Hello!"), ("Hello!", None))
        self.assertEqual(ai_service.extract_trip_request("x <trip_request>{bad json}</trip_request>")[1], None)
        self.assertEqual(ai_service.extract_trip_request('x <trip_request>{"days": 2}</trip_request>'), ("x", None))

    def test_chat_identity_comes_from_the_session_only(self):
        client = app.test_client()
        h = {"Authorization": f"Bearer {issue_token(7, 'meera')}"}
        with patch("routes.ai_routes.generate_chat_response",
                   return_value={"success": True, "message": "ok", "trip_request": None}) as gen:
            client.post("/api/ai/chat", json={"message": "my complaints", "user_id": "999"}, headers=h)
            client.post("/api/ai/chat", json={"message": "hi", "user_id": "999"})
        self.assertEqual((gen.call_args_list[0].kwargs["user_id"], gen.call_args_list[0].kwargs["username"]), (7, "meera"))
        self.assertEqual((gen.call_args_list[1].kwargs["user_id"], gen.call_args_list[1].kwargs["username"]), (None, None))


class NamesakeTests(unittest.TestCase):
    def test_attraction_name_must_not_match_a_village_of_the_same_name(self):
        self.assertTrue(tps._namesake("Khandala Viewpoint", {"name": "Khandala", "type": "village"}))
        self.assertFalse(tps._namesake("Khandala Viewpoint", {"name": "Khandala Viewpoint", "type": "viewpoint"}))
        self.assertFalse(tps._namesake("Amboli", {"name": "Amboli", "type": "village"}))
        self.assertFalse(tps._namesake("Sawantwadi Palace", {"name": "Sawantwadi Palace", "type": "attraction"}))


class RouteMathTests(unittest.TestCase):
    def test_distance_to_route_and_sampling(self):
        line = [(16.0, 74.0), (16.0, 75.0)]
        off, along = route_service.distance_to_route_km((16.1, 74.5), line)
        self.assertAlmostEqual(off, 11.06, delta=0.2)
        self.assertAlmostEqual(along, 53.5, delta=3)
        pts = route_service.sample_along(line, 30)
        self.assertEqual((pts[0], pts[-1]), (line[0], line[1]))

    def test_router_fallback_when_osrm_is_down(self):
        import requests
        with patch.object(route_service.requests, "get", side_effect=requests.ConnectionError("down")):
            r = route_service.driving_route((16.705, 74.243), (15.4909, 73.8278))
        self.assertEqual((r["source"], len(r["points"])), ("estimate", 2))
        self.assertGreater(r["distance_km"], 140)


if __name__ == "__main__":
    unittest.main()


class VoiceModeTests(unittest.TestCase):
    def test_voice_flag_adds_spoken_answer_rules_in_the_chosen_language(self):
        client = app.test_client()
        with patch("routes.ai_routes.generate_chat_response",
                   return_value={"success": True, "message": "ok", "trip_request": None}) as gen:
            client.post("/api/ai/chat", json={"message": "hi", "voice": True, "voice_language": "HI"})
            client.post("/api/ai/chat", json={"message": "hi", "voice_language": "hi"})
        self.assertEqual(gen.call_args_list[0].kwargs["voice_language"], "hi")
        self.assertIsNone(gen.call_args_list[1].kwargs["voice_language"])  # text chat unchanged
        prompt = ai_service.build_system_prompt("", None, "Asha", "mr")
        self.assertIn("VOICE MODE", prompt)
        self.assertIn("Marathi", prompt)
        self.assertNotIn("VOICE MODE", ai_service.build_system_prompt("", None, "Asha"))


class TripIntentFallbackTests(unittest.TestCase):
    def test_trip_request_is_extracted_when_the_reply_has_no_tag(self):
        fake = {"is_trip": True, "destination": "Goa", "origin": "Kolhapur", "days": 2, "interests": ["beaches"],
                "travel_mode": None, "budget": None}
        with patch("services.trip_planner_service._ai_json", return_value=fake) as call:
            req = ai_service._extract_trip_intent("मुझे कोल्हापुर से गोवा दो दिन की ट्रिप प्लान करनी है")
        self.assertEqual(call.call_count, 1)
        self.assertEqual((req["destination"], req["origin"], req["days"], req["travel_mode"]), ("Goa", "Kolhapur", 2, "car"))

    def test_no_extra_ai_call_for_ordinary_questions_or_non_trips(self):
        with patch("services.trip_planner_service._ai_json", return_value={"is_trip": False}) as call:
            self.assertIsNone(ai_service._extract_trip_intent("How do I send an SOS?"))
            self.assertEqual(call.call_count, 0)
            self.assertIsNone(ai_service._extract_trip_intent("plan my day in the office"))
            self.assertEqual(call.call_count, 1)
