"""
Location engine (search, reverse geocoding, saved location), weather fields/fallback/stale
cache, Home summary, Dashboard aggregation and per-user isolation, SOS de-duplication and
the authenticated crowd location update. External HTTP providers are mocked; the database
is tests/fake_supabase.py (real filter/update evaluation).
"""

import os
import sys
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from routes import location_routes
from services import dashboard_service, geo_service, weather_service
from tests.auth_helpers import issue_token
from tests.fake_supabase import FakeSupabase


def _resp(status, body):
    r = MagicMock()
    r.status_code = status
    r.json.return_value = body
    return r


PHOTON = {"features": [
    {"geometry": {"coordinates": [74.4605, 16.6912]},
     "properties": {"osm_type": "N", "osm_id": 1, "name": "Ichalkaranji", "city": "Ichalkaranji", "state": "Maharashtra",
                    "country": "India", "countrycode": "IN", "postcode": "416115", "osm_value": "city"}},
    {"geometry": {"coordinates": [73.8567, 18.5204]},
     "properties": {"osm_type": "N", "osm_id": 2, "name": "Shaniwar Wada", "district": "Kasba Peth", "city": "Pune",
                    "state": "Maharashtra", "country": "India", "countrycode": "IN", "osm_value": "attraction"}},
    {"geometry": {"coordinates": [999, 999]}, "properties": {"name": "Broken"}},
]}
NOMINATIM_SEARCH = [{"lat": "18.5204", "lon": "73.8567", "osm_type": "node", "osm_id": 9, "name": "Pune",
                     "display_name": "Pune, Maharashtra, India",
                     "address": {"city": "Pune", "state": "Maharashtra", "country": "India", "country_code": "in"}}]
NOMINATIM_REVERSE = {"lat": "16.69", "lon": "74.46", "osm_type": "way", "osm_id": 5, "name": "",
                     "display_name": "Main Road, Ward 12, Ichalkaranji, Kolhapur, Maharashtra, 416115, India",
                     "address": {"road": "Main Road", "suburb": "Ward 12", "city": "Ichalkaranji", "state": "Maharashtra",
                                 "postcode": "416115", "country": "India", "country_code": "in"}}
OPEN_METEO = {
    "timezone": "Asia/Kolkata",
    "current": {"time": "2026-11-28T14:00", "temperature_2m": 29.4, "apparent_temperature": 31.2,
                "relative_humidity_2m": 48, "weather_code": 2, "wind_speed_10m": 12.3, "wind_direction_10m": 225,
                "precipitation": 0.0, "uv_index": 6.1, "is_day": 1},
    "daily": {"sunrise": ["2026-11-28T06:52"], "sunset": ["2026-11-28T18:01"], "uv_index_max": [7.5],
              "precipitation_probability_max": [10]},
}
MET = {"properties": {"timeseries": [{"time": "2026-11-28T08:00:00Z", "data": {
    "instant": {"details": {"air_temperature": 28.0, "relative_humidity": 50, "wind_speed": 4.0, "wind_from_direction": 90}},
    "next_1_hours": {"summary": {"symbol_code": "rain_day"}, "details": {"precipitation_amount": 1.4}}}}]}}


class Base(unittest.TestCase):
    def setUp(self):
        geo_service.clear_cache()
        weather_service.clear_cache()
        location_routes.SEARCH_LIMITER.reset()
        location_routes.REVERSE_LIMITER.reset()
        self.client = app.test_client()
        self.h1 = {"Authorization": f"Bearer {issue_token(1, 'asha')}"}
        self.h2 = {"Authorization": f"Bearer {issue_token(2, 'ravi')}"}
        # Nominatim's 1 req/s pacing would slow tests down
        self._sleep = patch.object(geo_service.time, "sleep")
        self._sleep.start()

    def tearDown(self):
        self._sleep.stop()


class GeocodingTests(Base):
    def test_search_requires_sign_in(self):
        self.assertEqual(self.client.get("/location/search?q=pune").status_code, 401)
        self.assertEqual(self.client.get("/location/reverse?lat=1&lon=1").status_code, 401)

    def test_photon_search_is_normalized_and_cached(self):
        with patch.object(geo_service.requests, "get", return_value=_resp(200, PHOTON)) as get:
            a = self.client.get("/location/search?q=ichal&lat=16.7&lon=74.4", headers=self.h1).get_json()
            b = self.client.get("/location/search?q=Ichal&lat=16.7&lon=74.4", headers=self.h1).get_json()
        self.assertEqual(get.call_count, 1)
        self.assertTrue(b["cached"])
        self.assertEqual(a["provider"], "photon")
        first = a["results"][0]
        self.assertEqual((first["city"], first["state"], first["country"], first["country_code"]),
                         ("Ichalkaranji", "Maharashtra", "India", "IN"))
        self.assertEqual(len(a["results"]), 2)  # the invalid-coordinate feature is dropped, nothing invented
        self.assertEqual(a["results"][1]["area"], "Kasba Peth")
        sent = get.call_args.kwargs
        self.assertIn("TrustTrip", sent["headers"]["User-Agent"])
        self.assertEqual(sent["timeout"], geo_service.TIMEOUT)

    def test_search_falls_back_to_nominatim(self):
        with patch.object(geo_service.requests, "get", side_effect=[requests.Timeout(), requests.Timeout(),
                                                                     _resp(200, NOMINATIM_SEARCH)]):
            body = self.client.get("/location/search?q=pune", headers=self.h1).get_json()
        self.assertEqual(body["provider"], "nominatim")
        self.assertEqual(body["results"][0]["city"], "Pune")

    def test_search_failure_and_validation(self):
        with patch.object(geo_service.requests, "get", side_effect=requests.ConnectionError()):
            self.assertEqual(self.client.get("/location/search?q=pune", headers=self.h1).status_code, 503)
        self.assertEqual(self.client.get("/location/search?q=p", headers=self.h1).status_code, 400)
        self.assertEqual(self.client.get(f"/location/search?q={'x' * 201}", headers=self.h1).status_code, 400)

    def test_empty_results_are_not_an_error(self):
        with patch.object(geo_service.requests, "get", return_value=_resp(200, {"features": []})):
            body = self.client.get("/location/search?q=zzqqxx", headers=self.h1).get_json()
        self.assertEqual(body["results"], [])

    def test_reverse_geocoding_breakdown_and_fallback(self):
        with patch.object(geo_service.requests, "get", return_value=_resp(200, NOMINATIM_REVERSE)):
            place = self.client.get("/location/reverse?lat=16.6912&lon=74.4605", headers=self.h1).get_json()["place"]
        self.assertEqual((place["area"], place["city"], place["state"], place["country"], place["postcode"]),
                         ("Ward 12", "Ichalkaranji", "Maharashtra", "India", "416115"))
        self.assertEqual((place["latitude"], place["longitude"]), (16.6912, 74.4605))  # the asked point, not a centroid
        geo_service.clear_cache()
        with patch.object(geo_service.requests, "get", side_effect=[_resp(500, {}), _resp(200, {"features": PHOTON["features"][:1]})]):
            place = self.client.get("/location/reverse?lat=16.6912&lon=74.4605", headers=self.h1).get_json()["place"]
        self.assertEqual(place["provider"], "Photon (OpenStreetMap)")

    def test_reverse_invalid_and_unavailable(self):
        self.assertEqual(self.client.get("/location/reverse?lat=95&lon=10", headers=self.h1).status_code, 400)
        self.assertEqual(self.client.get("/location/reverse?lat=abc&lon=10", headers=self.h1).status_code, 400)
        with patch.object(geo_service.requests, "get", side_effect=requests.ConnectionError()):
            self.assertEqual(self.client.get("/location/reverse?lat=10&lon=10", headers=self.h1).status_code, 503)


class PreferenceTests(Base):
    def setUp(self):
        super().setUp()
        self.db = FakeSupabase({"user_location_preferences": [], "user_locations": [], "geo_locations": [],
                                "crowd_settings": [], "crowd_snapshots": []})
        self.p = patch("services.location_preference_service.get_supabase", return_value=self.db)
        self.p.start()
        self.crowd = patch("services.crowd_service.get_supabase", return_value=self.db)
        self.crowd.start()

    def tearDown(self):
        self.crowd.stop()
        self.p.stop()
        super().tearDown()

    def put(self, headers, **body):
        payload = {"source": "manual", "latitude": 18.520430, "longitude": 73.856743, "name": "Shaniwar Wada",
                   "city": "Pune", "state": "Maharashtra", "country": "India", "country_code": "in"}
        payload.update(body)
        return self.client.put("/location/preference", json=payload, headers=headers)

    def test_save_restore_and_delete(self):
        self.assertIsNone(self.client.get("/location/preference", headers=self.h1).get_json()["location"])
        self.assertEqual(self.put(self.h1).status_code, 200)
        loc = self.client.get("/location/preference", headers=self.h1).get_json()["location"]
        self.assertEqual((loc["name"], loc["city"], loc["country_code"], loc["latitude"]), ("Shaniwar Wada", "Pune", "IN", 18.52043))
        self.put(self.h1, name="Kolhapur", latitude=16.7, longitude=74.24)  # replaces, no history
        self.assertEqual(len(self.db.tables["user_location_preferences"]), 1)
        self.assertEqual(self.client.delete("/location/preference", headers=self.h1).status_code, 200)
        self.assertIsNone(self.client.get("/location/preference", headers=self.h1).get_json()["location"])

    def test_gps_location_is_stored_coarse(self):
        self.put(self.h1, source="gps", latitude=16.691234, longitude=74.460567, accuracy_m=8.4)
        row = self.db.tables["user_location_preferences"][0]
        self.assertEqual((row["latitude"], row["longitude"], row["accuracy_m"]), (16.691, 74.461, 8.4))
        # A GPS fix is also a crowd check-in (precise, for zone presence); a manual pick is not
        check_in = self.db.tables["user_locations"][0]
        self.assertEqual((check_in["user_id"], check_in["latitude"], check_in["longitude"]), (1, 16.691234, 74.460567))
        self.put(self.h1)  # manual
        self.assertEqual(len(self.db.tables["user_locations"]), 1)

    def test_validation(self):
        for bad in ({"source": "wifi"}, {"latitude": 95}, {"longitude": "x"}, {"latitude": 0, "longitude": 0}, {"name": "  "}):
            res = self.put(self.h1, **bad)
            self.assertEqual(res.status_code, 400, bad)
        self.assertEqual(self.db.tables["user_location_preferences"], [])

    def test_users_only_see_their_own_location(self):
        self.put(self.h1)
        self.assertIsNone(self.client.get("/location/preference", headers=self.h2).get_json()["location"])
        self.assertEqual(self.client.get("/location/preference").status_code, 401)


class WeatherTests(Base):
    def test_open_meteo_full_fields(self):
        with patch.object(weather_service.requests, "get", return_value=_resp(200, OPEN_METEO)):
            w = self.client.get("/weather?lat=16.69&lon=74.46").get_json()
        for key, val in (("temperature_c", 29.4), ("feels_like_c", 31.2), ("humidity", 48), ("wind_kph", 12.3),
                         ("wind_direction", "SW"), ("precipitation_mm", 0.0), ("uv_index", 6.1),
                         ("sunrise", "2026-11-28T06:52"), ("sunset", "2026-11-28T18:01"), ("condition", "Partly cloudy"),
                         ("provider", "Open-Meteo"), ("stale", False)):
            self.assertEqual(w[key], val, key)
        self.assertIn("fetched_at", w)

    def test_met_norway_fallback(self):
        with patch.object(weather_service.requests, "get", side_effect=[_resp(503, {}), _resp(200, MET)]):
            w = self.client.get("/weather?lat=59.91&lon=10.75").get_json()
        self.assertEqual((w["provider"], w["condition"], w["wind_direction"], w["wind_kph"], w["precipitation_mm"]),
                         ("MET Norway", "Rain", "E", 14.4, 1.4))
        self.assertIsNone(w["feels_like_c"])  # not provided by MET Norway; never made up

    def test_stale_result_served_when_providers_fail(self):
        with patch.object(weather_service.requests, "get", return_value=_resp(200, OPEN_METEO)):
            self.client.get("/weather?lat=16.69&lon=74.46")
        key = (16.69, 74.46)
        ts, data = weather_service._cache[key]
        weather_service._cache[key] = (ts - weather_service.CACHE_TTL_SECONDS - 5, data)
        with patch.object(weather_service.requests, "get", side_effect=requests.ConnectionError()):
            w = self.client.get("/weather?lat=16.69&lon=74.46").get_json()
        self.assertTrue(w["success"] and w["stale"])
        weather_service._cache[key] = (time.time() - weather_service.STALE_MAX_SECONDS - 5, data)
        with patch.object(weather_service.requests, "get", side_effect=requests.ConnectionError()):
            self.assertEqual(self.client.get("/weather?lat=16.69&lon=74.46").status_code, 502)


class DashboardTests(Base):
    def setUp(self):
        super().setUp()
        today = datetime.now(timezone.utc).date()
        t = lambda d: (datetime.now(timezone.utc) - timedelta(days=d)).isoformat()
        self.db = FakeSupabase({
            "equipment_orders": [
                {"id": 1, "user_id": 1, "equipment_id": 10, "quantity": 1, "total_price": 499, "status": "Pending", "created_at": t(5), "updated_at": t(5)},
                {"id": 2, "user_id": 1, "equipment_id": 10, "quantity": 2, "total_price": 998, "status": "Confirmed (COD)", "created_at": t(4), "updated_at": t(3)},
                {"id": 3, "user_id": 1, "equipment_id": 11, "quantity": 1, "total_price": 150, "status": "Delivered", "created_at": t(10), "updated_at": t(2)},
                {"id": 4, "user_id": 1, "equipment_id": 11, "quantity": 1, "total_price": 150, "status": "Cancelled", "created_at": t(9), "updated_at": t(8)},
                {"id": 5, "user_id": 2, "equipment_id": 11, "quantity": 9, "total_price": 9, "status": "Pending", "created_at": t(1)},
            ],
            "inventory_items": [{"id": 10, "name": "Pepper Spray"}],
            "safety_equipment": [{"id": 11, "name": "Torch"}],
            "complaints": [
                {"id": 7, "username": "asha", "category": "Overcharging", "status": "Pending", "created_at": t(6), "updated_at": t(6)},
                {"id": 8, "username": "asha", "category": "Harassment", "status": "In_Progress", "created_at": t(7), "updated_at": t(1)},
                {"id": 9, "username": "asha", "category": "Theft", "status": "Resolved", "created_at": t(20), "updated_at": t(15)},
                {"id": 10, "username": "asha", "category": "Spam", "status": "Rejected", "created_at": t(21), "updated_at": t(20)},
                {"id": 11, "username": "ravi", "category": "Other", "status": "Pending", "created_at": t(1)},
            ],
            "guide_bookings": [
                {"id": 20, "username": "asha", "guide_id": 1, "booking_date": (today + timedelta(days=3)).isoformat(), "status": "Booked", "created_at": t(2)},
                {"id": 21, "username": "asha", "guide_id": 1, "booking_date": (today - timedelta(days=3)).isoformat(), "status": "Booked", "created_at": t(9)},
                {"id": 22, "username": "asha", "guide_id": 2, "booking_date": today.isoformat(), "status": "Cancelled", "created_at": t(3)},
                {"id": 23, "username": "ravi", "guide_id": 2, "booking_date": today.isoformat(), "status": "Booked", "created_at": t(1)},
            ],
            "guide": [{"g_id": 1, "name": "Ramesh"}, {"g_id": 2, "name": "Sunita"}],
            "notifications": [
                {"notification_id": 1, "user_id": 1, "is_read": False, "notification_type": "safety_alert", "title": "Crowd alert", "created_at": t(0)},
                {"notification_id": 2, "user_id": 1, "is_read": False, "notification_type": "offer", "title": "Sale", "created_at": t(0)},
                {"notification_id": 3, "user_id": 1, "is_read": True, "notification_type": "emergency", "title": "Old", "created_at": t(5)},
                {"notification_id": 4, "user_id": 2, "is_read": False, "notification_type": "emergency", "title": "Ravi's", "created_at": t(0)},
            ],
            "sos_incidents": [
                {"id": 30, "user_id": 1, "status": "RESOLVED", "created_at": t(30)},
                {"id": 31, "user_id": 2, "status": "ACTIVE", "created_at": t(0)},
            ],
        })
        self.p = patch("services.dashboard_service.get_supabase", return_value=self.db)
        self.p.start()

    def tearDown(self):
        self.p.stop()
        super().tearDown()

    def test_counts_match_records_and_are_user_specific(self):
        body = self.client.get("/dashboard/summary", headers=self.h1).get_json()
        self.assertEqual(body["orders"]["counts"],
                         {"total": 4, "pending": 1, "confirmed": 1, "completed": 1, "cancelled": 1})
        self.assertEqual(body["complaints"]["counts"],
                         {"total": 4, "open": 1, "in_progress": 1, "resolved": 1, "rejected": 1})
        self.assertEqual(body["bookings"]["counts"],
                         {"total": 3, "pending": 0, "confirmed": 0, "upcoming": 1, "completed": 1, "cancelled": 1})
        self.assertNotIn(5, [o["id"] for o in body["orders"]["recent"]])
        self.assertNotIn(11, [c["id"] for c in body["complaints"]["recent"]])
        self.assertNotIn(23, [b["id"] for b in body["bookings"]["recent"]])
        names = {o["id"]: o["item_name"] for o in body["orders"]["recent"]}
        self.assertEqual((names[1], names[3]), ("Pepper Spray", "Torch"))
        self.assertEqual(body["bookings"]["recent"][0]["guide_name"], "Ramesh")
        self.assertEqual(body["complaints"]["recent"][0]["reference"], "CMP-7")

    def test_activity_timeline_sorted_and_paginated(self):
        body = self.client.get("/dashboard/summary?activity_limit=4", headers=self.h1).get_json()
        items = body["activity"]["items"]
        self.assertEqual(len(items), 4)
        self.assertTrue(body["activity"]["has_more"])
        self.assertEqual([i["at"] for i in items], sorted([i["at"] for i in items], reverse=True))
        self.assertTrue(any(i["title"].startswith("Complaint in progress") for i in items))
        more = self.client.get(f"/dashboard/summary?activity_limit=4&activity_offset=4", headers=self.h1).get_json()
        self.assertNotEqual(more["activity"]["items"][0], items[0])

    def test_user_without_records(self):
        h = {"Authorization": f"Bearer {issue_token(99, 'nobody')}"}
        body = self.client.get("/dashboard/summary", headers=h).get_json()
        self.assertEqual(body["orders"]["counts"]["total"], 0)
        self.assertEqual(body["activity"]["items"], [])

    def test_home_summary(self):
        body = self.client.get("/home/summary", headers=self.h1).get_json()
        self.assertEqual(body["unread_notifications"], 2)
        self.assertIsNone(body["active_sos"])  # only a RESOLVED incident exists for asha
        self.assertEqual([a["title"] for a in body["safety_alerts"]], ["Crowd alert"])
        ravi = self.client.get("/home/summary", headers=self.h2).get_json()
        self.assertEqual(ravi["active_sos"]["id"], 31)
        self.assertEqual([a["title"] for a in ravi["safety_alerts"]], ["Ravi's"])

    def test_requires_sign_in(self):
        self.assertEqual(self.client.get("/dashboard/summary").status_code, 401)
        self.assertEqual(self.client.get("/home/summary").status_code, 401)

    def test_bucket_rules(self):
        self.assertEqual(dashboard_service.order_bucket("Shipped"), "confirmed")
        self.assertEqual(dashboard_service.order_bucket("Refunded"), "cancelled")
        self.assertEqual(dashboard_service.complaint_bucket("Closed"), "resolved")
        self.assertEqual(dashboard_service.booking_bucket("Pending", None), "pending")
        self.assertEqual(dashboard_service.booking_bucket("Booked", date(2000, 1, 1)), "completed")


class SosAndCrowdTests(Base):
    def setUp(self):
        super().setUp()
        self.db = FakeSupabase({"sos_incidents": [], "geo_locations": [], "user_locations": []})
        self.patches = [patch("services.sos_service.get_supabase", return_value=self.db),
                        patch("services.crowd_service.get_supabase", return_value=self.db),
                        patch("services.notification_service.send_notification_to_user")]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        super().tearDown()

    def test_duplicate_sos_is_not_created(self):
        body = {"latitude": 16.69, "longitude": 74.46, "emergency_type": "Medical"}
        first = self.client.post("/sos/trigger", json=body, headers=self.h1)
        second = self.client.post("/sos/trigger", json=body, headers=self.h1)
        self.assertEqual((first.status_code, second.status_code), (201, 200))
        self.assertTrue(second.get_json()["already_active"])
        self.assertEqual(len(self.db.tables["sos_incidents"]), 1)

    def test_crowd_update_requires_sign_in_and_ignores_body_user(self):
        self.assertEqual(self.client.post("/crowd/location-update", json={"user_id": 1, "latitude": 1, "longitude": 1}).status_code, 401)
        res = self.client.post("/crowd/location-update", json={"user_id": 2, "latitude": 16.69, "longitude": 74.46}, headers=self.h1)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.db.tables["user_locations"][0]["user_id"], 1)
        self.assertEqual(self.client.post("/crowd/location-update", json={"latitude": 95, "longitude": 1}, headers=self.h1).status_code, 400)


if __name__ == "__main__":
    unittest.main()


class NearbySafetyPointsTests(Base):
    PHOTON_POLICE = {"features": [
        {"geometry": {"coordinates": [74.4605, 16.6912]}, "properties": {"osm_type": "N", "osm_id": 11, "name": "Shivaji Nagar Police Station",
                                                                          "street": "Mehatar Lane", "city": "Ichalkaranji", "postcode": "416115"}},
        {"geometry": {"coordinates": [74.44, 16.72]}, "properties": {"osm_type": "N", "osm_id": 12}},  # unnamed: dropped
        {"geometry": {"coordinates": [75.9, 17.9]}, "properties": {"osm_type": "N", "osm_id": 13, "name": "Far Away Police"}},  # outside radius
    ]}
    PHOTON_HOSP = {"features": [
        {"geometry": {"coordinates": [74.45, 16.71]}, "properties": {"osm_type": "W", "osm_id": 21, "name": "IGM Hospital"}}]}
    OVERPASS = {"elements": [
        {"type": "node", "id": 31, "lat": 16.70, "lon": 74.45, "tags": {"amenity": "police", "name": "Gaon Bhag Police Chowki", "phone": "+91 230 2432 100;112"}},
        {"type": "way", "id": 32, "center": {"lat": 16.71, "lon": 74.44}, "tags": {"amenity": "police"}},
    ]}

    def setUp(self):
        super().setUp()
        from services import nearby_places_service
        self.svc = nearby_places_service
        self.svc.clear_cache()
        location_routes.NEARBY_LIMITER.reset()

    def test_photon_results_are_real_named_and_sorted(self):
        with patch.object(self.svc.requests, "get", side_effect=[_resp(200, self.PHOTON_HOSP), _resp(200, self.PHOTON_POLICE)]) as get:
            body = self.client.get("/location/nearby?lat=16.7231&lon=74.437", headers=self.h1).get_json()
        names = [p["name"] for p in body["places"]]
        self.assertEqual(names, ["IGM Hospital", "Shivaji Nagar Police Station"])  # unnamed + far away dropped, sorted by distance
        police = body["places"][1]
        self.assertEqual((police["category"], police["source"], police["is_verified"]), ("Police Station", "openstreetmap", False))
        self.assertEqual(police["address"], "Mehatar Lane, Ichalkaranji, 416115")
        params = get.call_args_list[1].kwargs["params"]
        self.assertEqual((params["osm_tag"], params["lat"], params["lon"]), ("amenity:police", 16.72, 74.44))  # coarse centre only

    def test_cached_per_cell(self):
        with patch.object(self.svc.requests, "get", side_effect=[_resp(200, self.PHOTON_POLICE)]) as get:
            self.client.get("/location/nearby?lat=16.7231&lon=74.437&types=police", headers=self.h1)
            again = self.client.get("/location/nearby?lat=16.7249&lon=74.4351&types=police", headers=self.h1).get_json()
        self.assertEqual(get.call_count, 1)
        self.assertTrue(again["cached"])

    def test_overpass_fallback_when_photon_fails(self):
        with patch.object(self.svc.requests, "get", side_effect=requests.Timeout()), \
             patch.object(self.svc.requests, "post", return_value=_resp(200, self.OVERPASS)):
            body = self.client.get("/location/nearby?lat=16.72&lon=74.44&types=police", headers=self.h1).get_json()
        self.assertEqual([p["name"] for p in body["places"]], ["Gaon Bhag Police Chowki"])
        self.assertEqual(body["places"][0]["phone"], "+91 230 2432 100")

    def test_all_sources_down_and_validation(self):
        with patch.object(self.svc.requests, "get", side_effect=requests.Timeout()), \
             patch.object(self.svc.requests, "post", side_effect=requests.ConnectionError()):
            self.assertEqual(self.client.get("/location/nearby?lat=16.72&lon=74.44", headers=self.h1).status_code, 503)
        self.assertEqual(self.client.get("/location/nearby?lat=95&lon=74.44", headers=self.h1).status_code, 400)
        self.assertEqual(self.client.get("/location/nearby?lat=x&lon=74.44", headers=self.h1).status_code, 400)
        self.assertEqual(self.client.get("/location/nearby?lat=16.72&lon=74.44").status_code, 401)


class TransientDbErrorTests(Base):
    def test_summary_retries_once_on_dropped_connection(self):
        class RemoteProtocolError(Exception):
            pass
        calls = {"n": 0}

        def flaky(user_id):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RemoteProtocolError("Server disconnected")
            return {"unread_notifications": 0, "active_sos": None, "safety_alerts": []}
        with patch("routes.dashboard_routes.home_summary", side_effect=flaky):
            res = self.client.get("/home/summary", headers=self.h1)
        self.assertEqual((res.status_code, calls["n"]), (200, 2))


class SafetyZonesTests(Base):
    def setUp(self):
        super().setUp()
        now = datetime.now(timezone.utc)
        t = lambda d: (now - timedelta(days=d)).isoformat()
        sos = [{"id": i, "latitude": 16.7226 + i * 0.0001, "longitude": 74.4372, "status": "RESOLVED", "created_at": t(3)} for i in range(4)]
        sos += [
            {"id": 10, "latitude": 16.7226, "longitude": 74.4372, "status": "CANCELLED", "created_at": t(1)},   # not counted
            {"id": 11, "latitude": 16.7226, "longitude": 74.4372, "status": "RESOLVED", "created_at": t(200)},  # too old
            {"id": 12, "latitude": 16.6501, "longitude": 74.3001, "status": "ACTIVE", "created_at": t(1)},      # single report: hidden
            {"id": 13, "latitude": 18.52, "longitude": 73.85, "status": "ACTIVE", "created_at": t(1)},          # far away
        ]
        complaints = [
            {"id": 20, "latitude": 16.7001, "longitude": 74.4501, "category": "Harassment / Safety", "status": "Pending", "created_at": t(5)},
            {"id": 21, "latitude": 16.7002, "longitude": 74.4502, "category": "Women Safety", "status": "Resolved", "created_at": t(6)},
            {"id": 22, "latitude": 16.7003, "longitude": 74.4503, "category": "Overpricing", "status": "Pending", "created_at": t(6)},  # not safety
            {"id": 23, "latitude": 16.7003, "longitude": 74.4503, "category": "Safety", "status": "Rejected", "created_at": t(6)},     # rejected
        ]
        self.db = FakeSupabase({"sos_incidents": sos, "complaints": complaints})
        self.patches = [
            patch("services.safety_zones_service.get_supabase", return_value=self.db),
            patch("services.safety_zones_service.get_locations_with_counts", return_value=[
                {"location_id": 1, "location_name": "Market Square", "latitude": 16.71, "longitude": 74.44, "crowd_status": "MODERATE",
                 "occupancy_percentage": 62, "radius_meters": 250},
                {"location_id": 2, "location_name": "Gateway of India", "latitude": 18.92, "longitude": 72.83, "crowd_status": "HIGH"},
            ]),
        ]
        for p in self.patches:
            p.start()
        from routes import location_routes as lr
        lr.ZONES_LIMITER.reset()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        super().tearDown()

    def test_zone_levels_privacy_and_filters(self):
        body = self.client.get("/location/safety-zones?lat=16.7231&lon=74.437", headers=self.h1).get_json()
        zones = {z["id"]: z for z in body["zones"]}
        reports = [z for z in body["zones"] if z["kind"] == "reports"]
        self.assertEqual(sorted((z["level"], z["reports"]) for z in reports), [("caution", 2), ("danger", 4)])
        danger = next(z for z in reports if z["level"] == "danger")
        self.assertEqual((danger["sos_count"], danger["complaint_count"]), (4, 0))
        self.assertIn("4 SOS alerts in the last 90 days", danger["reason"])
        for z in reports:  # only aggregated cell data, never a raw incident
            self.assertEqual(set(z) - {"id", "kind", "level", "latitude", "longitude", "radius_m", "reports", "sos_count",
                                       "complaint_count", "last_report_date", "title", "reason"}, set())
        self.assertEqual(zones["crowd:1"]["level"], "caution")
        self.assertNotIn("crowd:2", zones)  # monitored place outside the radius
        self.assertEqual(body["zones"][0]["level"], "danger")  # most severe first

    def test_validation_and_auth(self):
        self.assertEqual(self.client.get("/location/safety-zones?lat=95&lon=1", headers=self.h1).status_code, 400)
        self.assertEqual(self.client.get("/location/safety-zones?lat=16.7&lon=74.4").status_code, 401)
