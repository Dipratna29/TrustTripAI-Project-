"""
Crowd-zone presence and the admin User Map against an in-memory database:
users count in every zone that contains their latest GPS position seen within the crowd interval,
manually chosen places never count, and the admin endpoints need `users:read`.
"""

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from services import crowd_service, user_presence_service as ups
from tests.fake_supabase import FakeSupabase

ADMIN = ({"id": 1, "email": "admin@tt.test", "role": "ADMIN", "status": "ACTIVE"}, {"id": "u"})
INVENTORY = ({"id": 2, "email": "inv@tt.test", "role": "INVENTORY_MANAGER", "status": "ACTIVE"}, {"id": "v"})
AUTH = {"Authorization": "Bearer admin-token"}

# Two overlapping zones in Kolhapur and one far away
DKTE = {"location_id": 1, "location_name": "DKTE", "latitude": 16.6822, "longitude": 74.4709, "radius_meters": 1000,
        "capacity": 100, "status": "ACTIVE"}
CAMPUS = {"location_id": 2, "location_name": "Campus Gate", "latitude": 16.6830, "longitude": 74.4712,
          "radius_meters": 300, "capacity": 10, "status": "ACTIVE"}
GATEWAY = {"location_id": 3, "location_name": "Gateway of India", "latitude": 18.9220, "longitude": 72.8347,
           "radius_meters": 1000, "capacity": 500, "status": "ACTIVE"}
CLOSED = {"location_id": 4, "location_name": "Closed", "latitude": 16.6822, "longitude": 74.4709, "radius_meters": 1000,
          "capacity": 100, "status": "INACTIVE"}


def ago(minutes):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


def seed():
    return {
        "users": [
            {"user_id": 10, "name": "Asha", "username": "asha", "profile_photo_url": "https://x/a.jpg", "status": "ACTIVE"},
            {"user_id": 11, "name": "Ravi", "username": "ravi", "status": "ACTIVE"},
            {"user_id": 12, "name": "Meera", "username": "meera", "status": "ACTIVE"},
            {"user_id": 13, "name": "Old", "username": "old", "status": "ACTIVE"},
            {"user_id": 14, "name": "Nowhere", "username": "nowhere", "status": "ACTIVE"},
            {"user_id": 15, "name": "Gone", "username": "gone", "status": "ACTIVE", "is_deleted": True},
            {"user_id": 16, "name": "Closed", "username": "closed", "status": "DELETED"},
        ],
        "geo_locations": [DKTE, CAMPUS, GATEWAY, CLOSED],
        "user_locations": [
            # Asha: an old check-in in Mumbai, then a recent one at the campus gate (inside both Kolhapur zones)
            {"id": 1, "user_id": 10, "latitude": 18.9221, "longitude": 72.8348, "location_id": 3, "seen_at": ago(120)},
            {"id": 2, "user_id": 10, "latitude": 16.6831, "longitude": 74.4713, "location_id": 1, "seen_at": ago(5)},
            # Old: inside DKTE but last seen 3 hours ago (not live)
            # (16.6780 is ~470 m from the DKTE centre and ~560 m from the campus gate)
            {"id": 3, "user_id": 13, "latitude": 16.6780, "longitude": 74.4709, "location_id": 1, "seen_at": ago(180)},
            # A deleted account, outside every zone
            {"id": 4, "user_id": 15, "latitude": 17.0, "longitude": 74.0, "location_id": None, "seen_at": ago(1)},
            {"id": 5, "user_id": 16, "latitude": 17.0, "longitude": 74.0, "location_id": None, "seen_at": ago(1)},
        ],
        "user_location_preferences": [
            # Ravi: a recent GPS save near DKTE (outside the 300 m campus zone)
            {"user_id": 11, "source": "gps", "latitude": 16.689, "longitude": 74.471, "accuracy_m": 20,
             "name": "Ichalkaranji", "city": "Ichalkaranji", "display_address": "Ichalkaranji, Maharashtra",
             "updated_at": ago(10)},
            # Meera: picked Gateway of India by hand; she must not count as being there
            {"user_id": 12, "source": "manual", "latitude": 18.9220, "longitude": 72.8347, "name": "Gateway of India",
             "city": "Mumbai", "display_address": None, "updated_at": ago(2)},
            # Asha's saved GPS place, older than her check-in: names the check-in, doesn't replace it
            {"user_id": 10, "source": "gps", "latitude": 16.683, "longitude": 74.471, "name": "DKTE Campus",
             "city": "Ichalkaranji", "display_address": None, "updated_at": ago(30)},
        ],
        "crowd_settings": [{"key": "update_interval_minutes", "value": "30"}],
        "crowd_snapshots": [],
    }


class Base(unittest.TestCase):
    def setUp(self):
        self.db = FakeSupabase(seed())
        self.patches = [
            patch("services.crowd_service.get_supabase", return_value=self.db),
            patch("routes.admin_presence_routes.get_supabase", return_value=self.db),
        ]
        for p in self.patches:
            p.start()
        self.client = app.test_client()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    def as_admin(self, who=ADMIN):
        return patch("services.admin_service.validate_admin_token", return_value=who)


class CrowdCountTests(Base):
    def test_counts_use_latest_gps_position_inside_each_zone(self):
        counts = {z["location_id"]: z["crowd_count"] for z in crowd_service.get_locations_with_counts()}
        # Asha (recent, inside both) and Ravi (GPS save, inside DKTE only); Old is stale, Meera is manual,
        # Asha's old Mumbai check-in is superseded. The INACTIVE zone is not listed.
        self.assertEqual(counts, {1: 2, 2: 1, 3: 0})

    def test_check_in_snapshot_uses_the_same_count(self):
        crowd_service.record_user_location(11, 16.6830, 74.4712)  # Ravi walks to the campus gate
        snap = self.db.tables["crowd_snapshots"][-1]
        self.assertEqual((snap["location_id"], snap["crowd_count"]), (1, 2))
        counts = {z["location_id"]: z["crowd_count"] for z in crowd_service.get_locations_with_counts()}
        self.assertEqual(counts[2], 2)


class UserMapTests(Base):
    def test_last_known_locations_for_all_users(self):
        with self.as_admin():
            res = self.client.get("/api/admin/user-map", headers=AUTH)
        self.assertEqual(res.status_code, 200, res.get_json())
        body = res.get_json()
        people = {p["user_id"]: p for p in body["users"]}
        self.assertNotIn(15, people)  # deleted account
        self.assertNotIn(16, people)  # account closed by the user
        self.assertNotIn(14, people)  # never shared a location
        asha = people[10]
        self.assertEqual((asha["source"], asha["live"], asha["place"]), ("gps", True, "DKTE Campus, Ichalkaranji"))
        self.assertEqual(sorted(asha["zones"]), ["Campus Gate", "DKTE"])
        self.assertEqual(asha["profile_photo_url"], "https://x/a.jpg")
        self.assertEqual((people[13]["live"], people[13]["zones"]), (False, ["DKTE"]))
        self.assertEqual((people[12]["source"], people[12]["live"], people[12]["zones"]), ("manual", False, []))
        self.assertEqual(body["summary"], {"total_users": 5, "with_location": 3, "manual_only": 1, "live": 2,
                                           "in_zones": 2, "without_location": 1})
        self.assertEqual([z["location_id"] for z in body["zones"]], [1, 2, 3])
        self.assertEqual(body["live_minutes"], 30)

    def test_zone_people(self):
        with self.as_admin():
            res = self.client.get("/api/admin/crowd-zones/1/people", headers=AUTH)
            self.assertEqual(sorted(p["name"] for p in res.get_json()["people"]), ["Asha", "Ravi"])
            gate = self.client.get("/api/admin/crowd-zones/2/people", headers=AUTH).get_json()["people"]
            self.assertEqual([p["user_id"] for p in gate], [10])
            self.assertEqual(self.client.get("/api/admin/crowd-zones/99/people", headers=AUTH).status_code, 404)

    def test_needs_users_read(self):
        with self.as_admin(INVENTORY):
            self.assertEqual(self.client.get("/api/admin/user-map", headers=AUTH).status_code, 403)
            self.assertEqual(self.client.get("/api/admin/crowd-zones/1/people", headers=AUTH).status_code, 403)


if __name__ == "__main__":
    unittest.main()
