"""
Admin analytics, crowd zones, guide bookings (with traveler notification) and account
security endpoints, against tests/fake_supabase.py. Admin auth is patched per role.
"""

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from routes import admin_extra_routes
from services import admin_analytics_service, session_service
from tests.fake_supabase import FakeSupabase

ADMIN = ({"id": 1, "email": "admin@tt.test", "role": "ADMIN", "status": "ACTIVE"}, {"id": "u"})
INVENTORY = ({"id": 2, "email": "inv@tt.test", "role": "INVENTORY_MANAGER", "status": "ACTIVE"}, {"id": "v"})
AUTH = {"Authorization": "Bearer admin-token"}
NOW = datetime(2026, 11, 28, 12, 0, tzinfo=timezone.utc)


def t(days, hours=0):
    return (NOW - timedelta(days=days, hours=hours)).isoformat()


def seed():
    return {
        "users": [
            {"user_id": 1, "username": "asha", "created_at": t(2), "status": "ACTIVE", "phone_verified": True, "last_login_at": t(1),
             "failed_login_count": 0},
            {"user_id": 2, "username": "ravi", "created_at": t(10), "status": "SUSPENDED", "phone_verified": False,
             "failed_login_count": 3, "locked_until": (NOW + timedelta(minutes=10)).isoformat()},
            {"user_id": 3, "username": "old", "created_at": t(40), "status": "ACTIVE", "failed_login_count": 0},
        ],
        "equipment_orders": [
            {"id": 1, "user_id": 1, "equipment_id": 10, "quantity": 2, "total_price": 998, "status": "Confirmed", "payment_method": "razorpay", "created_at": t(1)},
            {"id": 2, "user_id": 1, "equipment_id": 10, "quantity": 1, "total_price": 499, "status": "Confirmed (COD)", "payment_method": "cod", "created_at": t(3)},
            {"id": 3, "user_id": 2, "equipment_id": 11, "quantity": 1, "total_price": 150, "status": "Cancelled", "payment_method": "cod", "created_at": t(4)},
            {"id": 4, "user_id": 2, "equipment_id": 11, "quantity": 1, "total_price": 100, "status": "Delivered", "payment_method": "cod", "created_at": t(40)},
        ],
        "inventory_items": [{"id": 10, "name": "Safety Alarm"}],
        "safety_equipment": [{"id": 11, "name": "Torch"}],
        "sos_incidents": [
            {"id": 1, "status": "RESOLVED", "emergency_type": "Medical", "latitude": 16.72, "longitude": 74.43, "created_at": t(1, 2),
             "acknowledged_at": t(1, 1), "username": "asha"},
            {"id": 2, "status": "ACTIVE", "emergency_type": "General SOS", "latitude": 16.72, "longitude": 74.43, "created_at": t(0, 1), "username": "asha"},
            {"id": 3, "status": "RESOLVED", "emergency_type": "General SOS", "created_at": t(35)},
        ],
        "complaints": [
            {"id": 1, "category": "Safety", "status": "Resolved", "latitude": 16.72, "longitude": 74.43, "created_at": t(2)},
            {"id": 2, "category": "Overpricing", "status": "Pending", "created_at": t(5)},
        ],
        "guide_bookings": [
            {"id": 5, "username": "asha", "guide_id": 1, "booking_date": (NOW + timedelta(days=2)).date().isoformat(), "status": "Booked", "created_at": t(1)},
            {"id": 6, "username": "ravi", "guide_id": 2, "booking_date": (NOW - timedelta(days=2)).date().isoformat(), "status": "Cancelled", "created_at": t(6)},
        ],
        "guide": [{"g_id": 1, "name": "Ramesh", "languages": "Marathi, Hindi", "status": "Booked"}, {"g_id": 2, "name": "Sunita", "status": "Available"}],
        "user_sessions": [
            {"id": 1, "user_id": 1, "username": "asha", "token_hash": "a" * 64, "created_at": t(1), "last_used_at": t(0),
             "expires_at": (NOW + timedelta(days=29)).isoformat(), "user_agent": "okhttp/4.12", "ip_address": "10.63.168.217"},
            {"id": 2, "user_id": 1, "username": "asha", "token_hash": "b" * 64, "created_at": t(3), "last_used_at": t(2),
             "expires_at": (NOW + timedelta(days=27)).isoformat(), "user_agent": "Mozilla/5.0"},
        ],
        "facilities": [{"id": 1, "name": "City Police", "category": "Police Station", "latitude": 16.7, "longitude": 74.4, "is_verified": True}],
        "geo_locations": [{"location_id": 9, "location_name": "Market", "latitude": 16.71, "longitude": 74.44, "radius_meters": 300, "capacity": 500, "status": "ACTIVE"}],
        "user_locations": [{"id": 1, "user_id": 1, "location_id": 9, "seen_at": t(0)}],
        "notifications": [],
        "audit_logs": [],
    }


class Base(unittest.TestCase):
    def setUp(self):
        self.db = FakeSupabase(seed())
        admin_extra_routes._analytics_cache.clear()
        session_service.clear_cache()
        self.patches = [
            patch("routes.admin_extra_routes.get_supabase", return_value=self.db),
            patch("services.admin_analytics_service.get_supabase", return_value=self.db),
            patch("services.safety_zones_service.get_supabase", return_value=self.db),
            patch("services.session_service.get_supabase", return_value=self.db),
            patch("routes.admin_extra_routes.log_audit"),
            patch("services.admin_analytics_service.get_locations_with_counts", return_value=[
                {"location_id": 9, "location_name": "Market", "latitude": 16.71, "longitude": 74.44, "radius_meters": 300,
                 "capacity": 500, "crowd_count": 410, "occupancy_percentage": 82, "crowd_status": "HIGH"}]),
            patch("services.crowd_service.get_locations_with_counts", return_value=[
                {"location_id": 9, "crowd_count": 410, "occupancy_percentage": 82, "crowd_status": "HIGH"}]),
        ]
        for p in self.patches:
            p.start()
        self.client = app.test_client()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    def as_admin(self, who=ADMIN):
        return patch("services.admin_service.validate_admin_token", return_value=who)


class AnalyticsTests(Base):
    def test_kpis_series_and_distributions_from_records(self):
        a = admin_analytics_service.build_analytics(30, supabase=self.db, now=NOW)
        k = a["kpis"]
        self.assertEqual((k["users_total"], k["new_users"], k["orders"], k["sos"], k["complaints"], k["bookings"]), (3, 2, 3, 2, 2, 2))
        self.assertEqual(k["revenue"], 1497.0)  # cancelled order excluded, old order outside period
        self.assertEqual((k["signed_in_now"], k["locked_accounts"], k["suspended_users"], k["verified_phones"]), (1, 1, 1, 1))
        self.assertEqual(k["sos_open"], 1)
        self.assertEqual(k["sos_median_response_min"], 60.0)
        self.assertEqual(k["complaint_resolution_rate"], 50.0)
        self.assertEqual(len(a["series"]), 30)
        self.assertEqual(sum(d["orders"] for d in a["series"]), 3)
        self.assertEqual(sum(d["revenue"] for d in a["series"]), 1497.0)
        pm = {d["name"]: d["value"] for d in a["distributions"]["payment_methods"]}
        self.assertEqual(pm, {"Online (Razorpay)": 1, "Cash on Delivery": 2})
        self.assertEqual(a["top_items"][0]["name"], "Safety Alarm")
        self.assertEqual(a["top_guides"], [{"name": "Ramesh", "bookings": 1}])
        self.assertEqual(sum(h["value"] for h in a["distributions"]["sos_by_hour"]), 2)
        self.assertEqual(a["crowd"][0]["status"], "HIGH")
        self.assertEqual(len(a["map"]["sos"]), 2)
        self.assertEqual([z["level"] for z in a["map"]["zones"]], ["caution"])  # 2 SOS + 1 safety complaint in one cell = 3 reports

    def test_endpoint_validation_cache_and_auth(self):
        self.assertEqual(self.client.get("/api/admin/analytics").status_code, 401)
        with self.as_admin():
            self.assertEqual(self.client.get("/api/admin/analytics?days=13", headers=AUTH).status_code, 400)
            with patch("routes.admin_extra_routes.build_analytics", return_value={"kpis": {}}) as build:
                a = self.client.get("/api/admin/analytics?days=7", headers=AUTH).get_json()
                b = self.client.get("/api/admin/analytics?days=7", headers=AUTH).get_json()
                self.client.get("/api/admin/analytics?days=7&refresh=1", headers=AUTH)
            self.assertEqual((a["cached"], b["cached"], build.call_count), (False, True, 2))


class CrowdZoneTests(Base):
    def test_crud_and_validation(self):
        with self.as_admin():
            listed = self.client.get("/api/admin/crowd-zones", headers=AUTH).get_json()["data"]
            self.assertEqual((listed[0]["crowd_status"], listed[0]["occupancy_percentage"]), ("HIGH", 82))
            bad = self.client.post("/api/admin/crowd-zones", json={"location_name": "", "latitude": 95, "longitude": 74}, headers=AUTH)
            self.assertEqual(bad.status_code, 400)
            self.assertIn("latitude", bad.get_json()["errors"])
            created = self.client.post("/api/admin/crowd-zones", headers=AUTH, json={
                "location_name": " Panchganga  Ghat ", "latitude": 16.6912, "longitude": 74.4605, "radius_meters": 400, "capacity": 800})
            self.assertEqual(created.status_code, 201)
            zid = created.get_json()["data"]["location_id"]
            self.assertEqual(created.get_json()["data"]["location_name"], "Panchganga Ghat")
            upd = self.client.patch(f"/api/admin/crowd-zones/{zid}", json={"capacity": 1200, "status": "inactive"}, headers=AUTH)
            self.assertEqual((upd.status_code, upd.get_json()["data"]["status"]), (200, "INACTIVE"))
            self.assertEqual(self.client.delete("/api/admin/crowd-zones/9", headers=AUTH).status_code, 200)
            self.assertIsNone(self.db.tables["user_locations"][0]["location_id"])  # history detached, not deleted
            self.assertEqual(self.client.delete("/api/admin/crowd-zones/999", headers=AUTH).status_code, 404)

    def test_permission_required(self):
        with self.as_admin(INVENTORY):
            self.assertEqual(self.client.post("/api/admin/crowd-zones", json={}, headers=AUTH).status_code, 403)


class GuideBookingTests(Base):
    def test_list_with_guide_names_and_filters(self):
        with self.as_admin():
            body = self.client.get("/api/admin/guide-bookings", headers=AUTH).get_json()
            self.assertEqual(body["total"], 2)
            self.assertEqual(body["data"][0]["guide_name"], "Ramesh")
            self.assertEqual(body["data"][0]["reference"], "GB-5")
            only = self.client.get("/api/admin/guide-bookings?status=Cancelled", headers=AUTH).get_json()
            self.assertEqual([b["id"] for b in only["data"]], [6])

    def test_status_change_notifies_traveler(self):
        with self.as_admin(), patch("services.notification_service.send_notification_to_user") as notify:
            res = self.client.patch("/api/admin/guide-bookings/5", json={"status": "confirmed"}, headers=AUTH)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.get_json()["traveler_notified"])
        self.assertEqual(self.db.tables["guide_bookings"][0]["status"], "Confirmed")
        kwargs = notify.call_args.kwargs
        self.assertEqual(kwargs["user_id"], 1)
        self.assertIn("GB-5 with Ramesh", kwargs["notification_data"]["body"])
        self.assertEqual(self.db.tables["guide"][0]["status"], "Booked")
        with self.as_admin(), patch("services.notification_service.send_notification_to_user"):
            self.client.patch("/api/admin/guide-bookings/5", json={"status": "Completed"}, headers=AUTH)
        self.assertEqual(self.db.tables["guide"][0]["status"], "Available")  # guide free again in the app
        with self.as_admin():
            self.assertEqual(self.client.patch("/api/admin/guide-bookings/5", json={"status": "teleported"}, headers=AUTH).status_code, 400)
            self.assertEqual(self.client.patch("/api/admin/guide-bookings/999", json={"status": "Completed"}, headers=AUTH).status_code, 404)


class SecurityTests(Base):
    def test_overview(self):
        with self.as_admin(), patch.object(admin_extra_routes, "_now", return_value=NOW):
            d = self.client.get("/api/admin/security/overview", headers=AUTH).get_json()["data"]
        self.assertEqual(d["active_sessions"], 2)
        self.assertEqual(d["signed_in_users"][0]["sessions"], 2)
        self.assertEqual(d["signed_in_users"][0]["devices"], ["Android app", "Browser"])
        self.assertEqual([u["username"] for u in d["locked_accounts"]], ["ravi"])
        self.assertEqual(d["failed_sign_ins"][0]["failed_login_count"], 3)

    def test_user_sessions_masked_unlock_and_revoke(self):
        with self.as_admin():
            d = self.client.get("/api/admin/users/1/security", headers=AUTH).get_json()["data"]
            self.assertEqual(d["sessions"][0]["ip"], "10.63.x.x")
            self.assertNotIn("token_hash", d["sessions"][0])
            self.assertEqual(self.client.post("/api/admin/users/2/unlock", headers=AUTH).status_code, 200)
            self.assertIsNone(self.db.tables["users"][1]["locked_until"])
            r = self.client.post("/api/admin/users/1/sessions/revoke", headers=AUTH).get_json()
            self.assertEqual(r["revoked"], 2)
            self.assertTrue(all(s.get("revoked_at") for s in self.db.tables["user_sessions"]))

    def test_inventory_manager_cannot_touch_accounts(self):
        with self.as_admin(INVENTORY):
            self.assertEqual(self.client.post("/api/admin/users/1/sessions/revoke", headers=AUTH).status_code, 403)
            self.assertEqual(self.client.get("/api/admin/security/overview", headers=AUTH).status_code, 403)


if __name__ == "__main__":
    unittest.main()


class AdminAuthOutageTests(unittest.TestCase):
    """A Supabase timeout while checking an admin token must not sign the admin out."""

    def setUp(self):
        self.client = app.test_client()

    def _sb(self, side_effect):
        from unittest.mock import MagicMock
        sb = MagicMock()
        sb.auth.get_user.side_effect = side_effect
        return sb

    def test_timeout_returns_503_not_401(self):
        with patch("services.admin_service.get_supabase", return_value=self._sb(Exception("The read operation timed out"))):
            res = self.client.get("/api/admin/analytics", headers=AUTH)
        self.assertEqual((res.status_code, res.get_json()["error"]), (503, "auth_unavailable"))

    def test_single_timeout_is_retried(self):
        from unittest.mock import MagicMock
        user = MagicMock(); user.user.id = "u"; user.user.email = "admin@tt.test"
        sb = self._sb([Exception("The read operation timed out"), user])
        sb.table.return_value.select.return_value.or_.return_value.limit.return_value.execute.return_value.data = [
            {"id": 1, "email": "admin@tt.test", "role": "ADMIN", "status": "ACTIVE", "user_id": "u"}]
        with patch("services.admin_service.get_supabase", return_value=sb), \
             patch("routes.admin_extra_routes.build_analytics", return_value={"kpis": {}}):
            admin_extra_routes._analytics_cache.clear()
            res = self.client.get("/api/admin/analytics", headers=AUTH)
        self.assertEqual(res.status_code, 200)

    def test_invalid_token_still_401(self):
        with patch("services.admin_service.get_supabase", return_value=self._sb(Exception("invalid JWT: signature is invalid"))):
            self.assertEqual(self.client.get("/api/admin/analytics", headers=AUTH).status_code, 401)


class SafetyMapManagerTests(Base):
    """Admin adds/removes spots; the traveler app's /location/safety-zones reflects it."""

    def setUp(self):
        super().setUp()
        self.db.tables.update({"admin_safety_zones": [], "safety_zone_overrides": []})
        # 4 SOS in one cell near Korochi -> an automatic danger zone
        self.db.tables["sos_incidents"] += [
            {"id": 100 + i, "status": "RESOLVED", "latitude": 16.7226, "longitude": 74.4372, "created_at": datetime.now(timezone.utc).isoformat()}
            for i in range(4)]
        self.extra = [patch("routes.admin_safety_routes.get_supabase", return_value=self.db),
                      patch("routes.admin_safety_routes.log_audit")]
        for p in self.extra:
            p.start()
        from tests.auth_helpers import issue_token
        self.traveler = {"Authorization": f"Bearer {issue_token(1, 'asha')}"}
        from routes import location_routes
        location_routes.ZONES_LIMITER.reset()

    def tearDown(self):
        for p in self.extra:
            p.stop()
        super().tearDown()

    def app_zones(self):
        with patch("services.safety_zones_service.get_locations_with_counts", return_value=[]):
            return self.client.get("/location/safety-zones?lat=16.7231&lon=74.437", headers=self.traveler).get_json()["zones"]

    def test_mark_edit_and_delete_admin_zone(self):
        body = {"title": "Dark underpass", "level": "danger", "latitude": 16.73, "longitude": 74.44, "radius_m": 250,
                "reason": "Repeated thefts reported to the local police"}
        with self.as_admin():
            bad = self.client.post("/api/admin/safety-zones", json={**body, "level": "deadly", "reason": ""}, headers=AUTH)
            self.assertEqual(bad.status_code, 400)
            self.assertIn("reason", bad.get_json()["errors"])
            created = self.client.post("/api/admin/safety-zones", json=body, headers=AUTH)
            self.assertEqual(created.status_code, 201)
            zid = created.get_json()["data"]["id"]
        app_zone = next(z for z in self.app_zones() if z["id"] == f"admin:{zid}")
        self.assertEqual((app_zone["kind"], app_zone["level"], app_zone["title"]), ("admin", "danger", "Dark underpass"))
        self.assertIn("Marked by TrustTrip", app_zone["reason"])
        with self.as_admin():
            self.client.patch(f"/api/admin/safety-zones/{zid}", json={"active": False}, headers=AUTH)
        self.assertFalse(any(z["id"] == f"admin:{zid}" for z in self.app_zones()))  # inactive -> gone from the app
        with self.as_admin():
            spots = self.client.get("/api/admin/safety-spots", headers=AUTH).get_json()["data"]
            self.assertEqual(spots["admin_zones"][0]["active"], False)  # admins still see it
            self.assertEqual(self.client.delete(f"/api/admin/safety-zones/{zid}", headers=AUTH).status_code, 200)
            self.assertEqual(self.client.delete(f"/api/admin/safety-zones/{zid}", headers=AUTH).status_code, 404)

    def test_hide_and_unhide_automatic_zone(self):
        cell = next(z["id"] for z in self.app_zones() if z["kind"] == "reports")
        with self.as_admin():
            self.assertEqual(self.client.post("/api/admin/safety-zones/hidden", json={"cell_id": "drop table"}, headers=AUTH).status_code, 400)
            self.assertEqual(self.client.post("/api/admin/safety-zones/hidden", json={"cell_id": cell, "reason": "test data"}, headers=AUTH).status_code, 200)
        self.assertFalse(any(z["id"] == cell for z in self.app_zones()))
        with self.as_admin():
            spots = self.client.get("/api/admin/safety-spots", headers=AUTH).get_json()["data"]
            self.assertTrue(next(z for z in spots["report_zones"] if z["id"] == cell)["hidden"])
            self.assertEqual(self.client.delete(f"/api/admin/safety-zones/hidden/{cell}", headers=AUTH).status_code, 200)
        self.assertTrue(any(z["id"] == cell for z in self.app_zones()))

    def test_spots_lists_every_layer_and_needs_permission(self):
        with self.as_admin():
            d = self.client.get("/api/admin/safety-spots", headers=AUTH).get_json()["data"]
        self.assertEqual({k: len(d[k]) > 0 for k in ("sos", "complaints", "facilities", "crowd", "report_zones")},
                         {"sos": True, "complaints": True, "facilities": True, "crowd": True, "report_zones": True})
        with self.as_admin(INVENTORY):
            self.assertEqual(self.client.get("/api/admin/safety-spots", headers=AUTH).status_code, 403)
            self.assertEqual(self.client.post("/api/admin/safety-zones", json={}, headers=AUTH).status_code, 403)


class AdminMediaTests(Base):
    """Guide photos and inventory images uploaded by admins (stored in the 'media' bucket)."""

    def setUp(self):
        super().setUp()
        from unittest.mock import MagicMock
        self.stored = {}
        storage = MagicMock()
        bucket = storage.from_.return_value
        bucket.upload.side_effect = lambda path, data, opts: self.stored.__setitem__(path, data)
        bucket.get_public_url.side_effect = lambda p: f"https://x.supabase.co/storage/v1/object/public/media/{p}?"
        bucket.remove.side_effect = lambda paths: [self.stored.pop(p, None) for p in paths]
        self.db.storage = storage
        self.db.tables["inventory_items"] = [{"id": 10, "name": "Safety Alarm", "image_url": "https://images.unsplash.com/x.jpg", "image_path": None}]
        self.extra = [patch("routes.admin_media_routes.get_supabase", return_value=self.db),
                      patch("routes.admin_media_routes.log_audit")]
        for p in self.extra:
            p.start()

    def tearDown(self):
        for p in self.extra:
            p.stop()
        super().tearDown()

    def _jpeg(self, color=(10, 120, 200)):
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (600, 400), color).save(buf, format="JPEG")
        return buf.getvalue()

    def upload(self, url, field, raw, name="a.jpg"):
        import io
        return self.client.post(url, headers=AUTH, data={field: (io.BytesIO(raw), name)}, content_type="multipart/form-data")

    def test_guide_photo_upload_replace_remove(self):
        with self.as_admin():
            r1 = self.upload("/api/admin/guides/1/photo", "photo", self._jpeg())
            self.assertEqual(r1.status_code, 200, r1.get_json())
            first = self.db.tables["guide"][0]["photo_path"]
            self.assertTrue(first.startswith("guides/1/"))
            self.assertEqual(self.db.tables["guide"][0]["photo_url"], r1.get_json()["photo_url"])
            self.upload("/api/admin/guides/1/photo", "photo", self._jpeg((200, 30, 30)))
            self.assertNotIn(first, self.stored)  # replaced file deleted
            self.assertEqual(self.client.delete("/api/admin/guides/1/photo", headers=AUTH).status_code, 200)
            self.assertIsNone(self.db.tables["guide"][0]["photo_url"])
            self.assertEqual(self.stored, {})
            self.assertEqual(self.upload("/api/admin/guides/1/photo", "photo", b"GIF89a not an image", "x.gif").status_code, 415)
            self.assertEqual(self.upload("/api/admin/guides/999/photo", "photo", self._jpeg()).status_code, 404)

    def test_inventory_image_keeps_external_urls_safe(self):
        with self.as_admin(INVENTORY):  # inventory managers may change item images
            r = self.upload("/api/admin/inventory/10/image", "image", self._jpeg())
            self.assertEqual(r.status_code, 200, r.get_json())
            item = self.db.tables["inventory_items"][0]
            self.assertTrue(item["image_path"].startswith("inventory/10/"))
            self.assertEqual(len(self.stored), 1)  # the old Unsplash URL had no path: nothing to delete
            self.assertEqual(self.client.delete("/api/admin/inventory/10/image", headers=AUTH).status_code, 200)
            self.assertEqual(self.stored, {})
            # ...but not guide photos
            self.assertEqual(self.upload("/api/admin/guides/1/photo", "photo", self._jpeg()).status_code, 403)

    def test_typed_image_url_replaces_uploaded_file(self):
        from services import admin_service
        with self.as_admin(INVENTORY):
            self.upload("/api/admin/inventory/10/image", "image", self._jpeg())
        uploaded = self.db.tables["inventory_items"][0]["image_url"]
        self.assertEqual(len(self.stored), 1)
        with patch.object(admin_service, "get_supabase", return_value=self.db), patch.object(admin_service, "log_audit"):
            # Saving the form unchanged keeps the uploaded file
            admin_service.update_inventory_item(10, {"name": "Safety Alarm", "image_url": uploaded}, {})
            self.assertEqual(len(self.stored), 1)
            # A hand-typed URL replaces it: the file is deleted and the path forgotten
            admin_service.update_inventory_item(10, {"name": "Safety Alarm", "image_url": "https://cdn.example.com/alarm.jpg"}, {})
        item = self.db.tables["inventory_items"][0]
        self.assertEqual(item["image_url"], "https://cdn.example.com/alarm.jpg")
        self.assertIsNone(item["image_path"])
        self.assertEqual(self.stored, {})

    def test_users_list_never_contains_password_hashes(self):
        from services import admin_service
        self.db.tables["users"][0]["password"] = "$argon2id$secret"
        self.db.tables["users"][0]["profile_photo_url"] = "https://x/avatars/1/a.jpg"
        with patch.object(admin_service, "get_supabase", return_value=self.db):
            res = admin_service.list_users(1, 50)
        self.assertTrue(all("password" not in u for u in res["users"]))
        self.assertEqual(res["users"][0]["profile_photo_url"], "https://x/avatars/1/a.jpg")
