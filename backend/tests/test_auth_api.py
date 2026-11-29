"""
Authentication, account and profile API, end to end through Flask against an in-memory
database (tests/fake_supabase.py evaluates the real filters/updates). SMS sending and
Supabase Storage are replaced by recorders; everything else is the production code.

Covers registration, login/lockout, sessions (restore, expiry, logout, logout-all,
suspension), password reset by SMS code, phone verification, change password, profile
reads/updates/authorization and profile photo upload/replace/remove.
"""

import io
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import requests

from PIL import Image
from werkzeug.security import generate_password_hash

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from services import auth_service, passwords, session_service, sms_service
from services import password_reset_service as prs
from tests.fake_supabase import FakeSupabase

TWILIO_ENV = {
    "SMS_MODE": "auto", "ENVIRONMENT": "development",
    "TWILIO_ACCOUNT_SID": "ACtest", "TWILIO_AUTH_TOKEN": "secret", "TWILIO_PHONE_NUMBER": "+15005550006",
    # Independent of a developer's local .env
    "PASSWORD_HASH_UPGRADE": "true", "SMS_DEV_LOG_CODES": "",
}
NO_SMS_ENV = {"SMS_MODE": "auto", "TWILIO_ACCOUNT_SID": "", "TWILIO_AUTH_TOKEN": "", "TWILIO_PHONE_NUMBER": "",
              "TWILIO_MESSAGING_SERVICE_SID": ""}
STRONG = "Travel#2026"
NEW_STRONG = "Safer!Trip99"


def _jpeg(size=(400, 300), color=(200, 30, 30), exif_gps=False):
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    if exif_gps:
        exif = Image.Exif()
        exif[0x8825] = {1: "N", 2: (18.0, 31.0, 12.0)}  # GPSInfo
        exif[0x010F] = "PhoneMaker"
        img.save(buf, format="JPEG", exif=exif.tobytes())
    else:
        img.save(buf, format="JPEG")
    return buf.getvalue()


def _image(fmt, mode="RGB", size=(300, 300)):
    img = Image.new(mode, size, (10, 120, 200, 128) if mode == "RGBA" else (10, 120, 200))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


class AuthTestBase(unittest.TestCase):
    def setUp(self):
        for limiter in (auth_service.LOGIN_IP_LIMITER, auth_service.UNKNOWN_USER_LIMITER,
                        auth_service.REGISTER_IP_LIMITER, auth_service.REAUTH_LIMITER,
                        prs.REQUEST_LIMITER, prs.CONFIRM_LIMITER, prs.RESEND_COOLDOWN):
            limiter.reset()
        session_service.clear_cache()
        self.db = FakeSupabase({"users": [], "user_sessions": [], "password_reset_codes": []})
        self.storage = MagicMock()
        self.stored_objects = {}

        def upload(path, data, opts):
            self.stored_objects[path] = data
        bucket = self.storage.from_.return_value
        bucket.upload.side_effect = upload
        bucket.get_public_url.side_effect = lambda p: f"https://x.supabase.co/storage/v1/object/public/avatars/{p}?"
        bucket.remove.side_effect = lambda paths: [self.stored_objects.pop(p, None) for p in paths]
        self.db.storage = self.storage

        self.sent_codes = []

        def fake_send(phone, name, purpose, minutes, context):
            code = f"{482913 + len(self.sent_codes):06d}"
            self.sent_codes.append((phone, code, purpose))
            return (sms_service.SmsResult(True, "sent", "SMx"), sms_service.hash_otp(code, context),
                    datetime.now(timezone.utc) + timedelta(minutes=minutes))

        self.patches = [
            patch("services.auth_service.get_supabase", return_value=self.db),
            patch("services.session_service.get_supabase", return_value=self.db),
            patch("services.password_reset_service.get_supabase", return_value=self.db),
            patch("services.profile_service.get_supabase", return_value=self.db),
            patch("services.auth_service.send_welcome_sms", return_value=(False, "not_configured")),
            patch.object(prs, "send_otp_sms", side_effect=fake_send),
            patch.dict(os.environ, TWILIO_ENV),
        ]
        for p in self.patches:
            p.start()
        self.client = app.test_client()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    # helpers -------------------------------------------------------------
    def register(self, **overrides):
        body = {"username": "asha_k", "name": "Asha Kulkarni", "email": "Asha@Example.com",
                "country_code": "+91", "phone_number": "98765 43210",
                "password": STRONG, "confirm_password": STRONG}
        body.update(overrides)
        return self.client.post("/register", json=body)

    def login(self, username="asha_k", password=STRONG):
        return self.client.post("/login", json={"username": username, "password": password})

    def auth(self, token):
        return {"Authorization": f"Bearer {token}"}

    def user_row(self, username="asha_k"):
        return next(u for u in self.db.tables["users"] if u["username"] == username)

    def signed_in(self):
        res = self.register()
        self.assertEqual(res.status_code, 201, res.get_json())
        return res.get_json()["token"]


# ---------------------------------------------------------------------------
class RegistrationTests(AuthTestBase):
    def test_valid_registration_signs_in_and_stores_argon2_hash(self):
        res = self.register()
        self.assertEqual(res.status_code, 201)
        body = res.get_json()
        self.assertTrue(body["token"].startswith("tt_"))
        self.assertEqual(body["user"]["email"], "asha@example.com")
        self.assertEqual(body["user"]["full_phone_number"], "+919876543210")
        self.assertNotIn("password", body["user"])
        row = self.user_row()
        self.assertTrue(row["password"].startswith("$argon2id$"))
        self.assertNotIn(STRONG, str(row))
        stored = self.db.tables["user_sessions"][0]
        self.assertNotEqual(stored["token_hash"], body["token"])  # only the hash is stored
        self.assertEqual(self.client.get("/auth/session", headers=self.auth(body["token"])).status_code, 200)

    def test_duplicate_username_ignoring_case(self):
        self.register()
        res = self.register(username="ASHA_K", email="other@example.com", phone_number="9123456789")
        self.assertEqual(res.status_code, 409)
        self.assertIn("username", res.get_json()["errors"])

    def test_duplicate_email(self):
        self.register()
        res = self.register(username="ravi", email="asha@EXAMPLE.com", phone_number="9123456789")
        self.assertEqual(res.status_code, 409)
        self.assertIn("email", res.get_json()["errors"])

    def test_duplicate_phone(self):
        self.register()
        res = self.register(username="ravi", email="ravi@example.com", phone_number="+91 98765-43210", country_code="")
        self.assertEqual(res.status_code, 409)
        self.assertIn("phone", res.get_json()["errors"])

    def test_invalid_email(self):
        for bad in ("asha", "asha@", "asha@example", "a b@example.com", "asha@@example.com"):
            res = self.register(email=bad)
            self.assertEqual(res.status_code, 400, bad)
            self.assertIn("email", res.get_json()["errors"])

    def test_invalid_phone(self):
        for code, number in (("+91", "12345"), ("+91", "0000000000"), ("+91", "abcdefghij"), ("", "9876543210"), ("+999", "123456789")):
            res = self.register(country_code=code, phone_number=number)
            self.assertEqual(res.status_code, 400, (code, number))
            self.assertIn("phone", res.get_json()["errors"])

    def test_phone_supports_other_country_codes(self):
        res = self.register(country_code="+1", phone_number="(415) 555-2671")
        self.assertEqual(res.status_code, 201, res.get_json())
        self.assertEqual(res.get_json()["user"]["full_phone_number"], "+14155552671")
        self.assertEqual(res.get_json()["user"]["country_code"], "+1")

    def test_weak_passwords(self):
        for bad in ("Short#1", "alllowercase#1", "ALLUPPER#123", "NoNumber#here", "NoSpecial123", "Asha_k#2026x", "Password@123"):
            res = self.register(password=bad, confirm_password=bad)
            self.assertEqual(res.status_code, 400, bad)
            self.assertIn("password", res.get_json()["errors"], bad)

    def test_password_mismatch(self):
        res = self.register(confirm_password=STRONG + "x")
        self.assertEqual(res.status_code, 400)
        self.assertIn("confirm_password", res.get_json()["errors"])

    def test_empty_fields_report_every_problem(self):
        res = self.client.post("/register", json={})
        self.assertEqual(res.status_code, 400)
        errors = res.get_json()["errors"]
        for field in ("username", "name", "email", "phone", "password"):
            self.assertIn(field, errors)
        self.assertEqual(self.db.tables["users"], [])

    def test_invalid_username_and_name(self):
        for bad in ("ab", "1asha", "asha k", "asha..k", "admin", "a" * 31):
            self.assertIn("username", self.register(username=bad).get_json().get("errors", {}), bad)
        for bad in ("A", "Asha123", "<script>"):
            self.assertIn("name", self.register(name=bad).get_json().get("errors", {}), bad)
        self.assertEqual(self.register(name="आशा कुलकर्णी").status_code, 201)

    def test_database_unique_violation_race_returns_409(self):
        real_table = self.db.table

        def table(name):
            q = real_table(name)
            if name == "users":
                orig = q.insert
                def insert(payload):
                    orig(payload)
                    q.execute = MagicMock(side_effect=Exception('duplicate key value violates unique constraint "users_email_lower_uidx" (23505)'))
                    return q
                q.insert = insert
            return q
        with patch.object(self.db, "table", side_effect=table):
            res = self.register()
        self.assertEqual(res.status_code, 409)
        self.assertIn("email", res.get_json()["errors"])


# ---------------------------------------------------------------------------
class LoginTests(AuthTestBase):
    def setUp(self):
        super().setUp()
        self.register()
        self.db.tables["user_sessions"].clear()

    def test_valid_login_and_session_restore(self):
        res = self.login()
        self.assertEqual(res.status_code, 200)
        token = res.get_json()["token"]
        me = self.client.get("/auth/session", headers=self.auth(token))
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.get_json()["user"]["username"], "asha_k")
        expires = datetime.fromisoformat(res.get_json()["expires_at"])
        self.assertAlmostEqual((expires - datetime.now(timezone.utc)).days, 29, delta=1)

    def test_login_case_insensitive_username_and_email(self):
        self.assertEqual(self.login("ASHA_K").status_code, 200)
        self.assertEqual(self.login("asha@example.com").status_code, 200)

    def test_wrong_password_and_unknown_user_get_the_same_answer(self):
        a, b = self.login(password="Wrong#Pass1"), self.login(username="nobody_here")
        self.assertEqual((a.status_code, b.status_code), (401, 401))
        self.assertEqual(a.get_json()["message"], b.get_json()["message"])
        self.assertEqual(a.get_json()["message"], auth_service.GENERIC_LOGIN_ERROR)

    def test_lockout_after_five_failures_then_unlock(self):
        for _ in range(auth_service.MAX_FAILED_LOGINS - 1):
            self.assertEqual(self.login(password="Wrong#Pass1").status_code, 401)
        self.assertEqual(self.login(password="Wrong#Pass1").status_code, 429)
        self.assertEqual(self.login().status_code, 429)  # correct password refused while locked
        self.user_row()["locked_until"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        self.assertEqual(self.login().status_code, 200)
        self.assertEqual(self.user_row()["failed_login_count"], 0)

    def test_unknown_usernames_lock_out_identically(self):
        codes = [self.login(username="ghost_user").status_code for _ in range(auth_service.MAX_FAILED_LOGINS + 1)]
        self.assertEqual(codes[-1], 429)
        self.assertEqual(self.login(username="ghost_user").get_json()["message"], auth_service.LOCKED_MESSAGE)

    def test_legacy_scrypt_and_plaintext_hashes_upgrade_to_argon2(self):
        self.db.tables["users"].append({"user_id": 50, "username": "old1", "password": generate_password_hash("OldPass123"), "status": "ACTIVE"})
        self.db.tables["users"].append({"user_id": 51, "username": "old2", "password": "1234", "status": "ACTIVE"})
        self.assertEqual(self.login("old1", "OldPass123").status_code, 200)
        self.assertEqual(self.login("old2", "1234").status_code, 200)
        self.assertTrue(self.user_row("old1")["password"].startswith("$argon2id$"))
        self.assertTrue(self.user_row("old2")["password"].startswith("$argon2id$"))
        self.assertEqual(self.login("old2", "1234").status_code, 200)

    def test_hash_upgrade_can_be_disabled_while_old_api_shares_the_db(self):
        legacy = generate_password_hash("OldPass123")
        self.db.tables["users"].append({"user_id": 52, "username": "old3", "password": legacy, "status": "ACTIVE"})
        with patch.dict(os.environ, {"PASSWORD_HASH_UPGRADE": "false"}):
            self.assertEqual(self.login("old3", "OldPass123").status_code, 200)
        self.assertEqual(self.user_row("old3")["password"], legacy)

    def test_suspended_account_cannot_sign_in(self):
        self.user_row()["status"] = "SUSPENDED"
        res = self.login()
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.db.tables["user_sessions"], [])

    def test_empty_credentials(self):
        self.assertEqual(self.client.post("/login", json={"username": "", "password": ""}).status_code, 400)


# ---------------------------------------------------------------------------
class SessionTests(AuthTestBase):
    def test_unauthorized_access(self):
        for headers in ({}, self.auth("garbage"), self.auth("tt_unknownunknownunknown")):
            res = self.client.get("/profile/me", headers=headers)
            self.assertEqual(res.status_code, 401)
            self.assertEqual(res.get_json()["error"], "unauthorized")

    def test_expired_session_rejected(self):
        token = self.signed_in()
        session_service.clear_cache()
        self.db.tables["user_sessions"][0]["expires_at"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        self.assertEqual(self.client.get("/auth/session", headers=self.auth(token)).status_code, 401)

    def test_logout_revokes_only_this_session_immediately(self):
        token = self.signed_in()
        other = self.login().get_json()["token"]
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(token)).status_code, 200)  # cached
        self.assertEqual(self.client.post("/auth/logout", headers=self.auth(token)).status_code, 200)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(token)).status_code, 401)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(other)).status_code, 200)

    def test_logout_all_devices(self):
        token = self.signed_in()
        other = self.login().get_json()["token"]
        self.assertEqual(self.client.post("/auth/logout-all", headers=self.auth(token)).get_json()["revoked"], 2)
        for t in (token, other):
            self.assertEqual(self.client.get("/profile/me", headers=self.auth(t)).status_code, 401)

    def test_admin_suspension_revokes_sessions(self):
        token = self.signed_in()
        from services import admin_service
        with patch.object(admin_service, "get_supabase", return_value=self.db), \
             patch.object(admin_service, "log_audit"), patch.object(admin_service, "send_notification_to_user"):
            admin_service.update_user_status(self.user_row()["user_id"], "SUSPENDED", "test", {"id": 1})
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(token)).status_code, 401)

    def test_blocked_account_on_session_restore(self):
        token = self.signed_in()
        self.user_row()["status"] = "DEACTIVATED"
        self.assertEqual(self.client.get("/auth/session", headers=self.auth(token)).status_code, 403)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(token)).status_code, 401)


# ---------------------------------------------------------------------------
class PasswordResetTests(AuthTestBase):
    PHONE = "+919876543210"

    def setUp(self):
        super().setUp()
        self.token = self.signed_in()

    def request_code(self, phone=PHONE):
        return self.client.post("/auth/password-reset/request", json={"phone": phone})

    def verify(self, code, phone=PHONE):
        return self.client.post("/auth/password-reset/verify", json={"phone": phone, "code": code})

    def complete(self, reset_token, pw=NEW_STRONG, confirm=NEW_STRONG):
        return self.client.post("/auth/password-reset/complete",
                                json={"reset_token": reset_token, "new_password": pw, "confirm_password": confirm})

    def full_reset(self):
        self.assertEqual(self.request_code().status_code, 200)
        res = self.verify(self.sent_codes[-1][1])
        self.assertEqual(res.status_code, 200, res.get_json())
        return res.get_json()["reset_token"]

    def test_successful_reset_changes_password_and_revokes_sessions(self):
        reset_token = self.full_reset()
        self.assertEqual(self.complete(reset_token).status_code, 200)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(self.token)).status_code, 401)
        self.assertEqual(self.login(password=STRONG).status_code, 401)
        self.assertEqual(self.login(password=NEW_STRONG).status_code, 200)

    def test_generic_response_and_only_real_accounts_get_sms(self):
        a, b = self.request_code("+919123456789"), self.request_code()
        self.assertEqual((a.status_code, b.status_code), (200, 200))
        self.assertEqual(a.get_json()["message"], b.get_json()["message"])
        self.assertEqual(len(self.sent_codes), 1)

    def test_code_is_hashed_and_expires_in_five_minutes(self):
        self.request_code()
        row = self.db.tables["password_reset_codes"][0]
        self.assertNotIn(self.sent_codes[0][1], str(row))
        ttl = datetime.fromisoformat(row["expires_at"]) - datetime.now(timezone.utc)
        self.assertTrue(timedelta(minutes=4) < ttl <= timedelta(minutes=5))
        self.assertEqual(row["purpose"], "password_reset")

    def test_invalid_code_counts_attempts_then_locks(self):
        self.request_code()
        first = self.verify("000000")
        self.assertEqual(first.status_code, 400)
        self.assertIn("4 attempts left", first.get_json()["message"])
        for _ in range(prs.MAX_ATTEMPTS - 1):
            self.verify("000000")
        self.assertEqual(self.verify(self.sent_codes[-1][1]).status_code, 400)

    def test_expired_code(self):
        self.request_code()
        self.db.tables["password_reset_codes"][0]["expires_at"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        res = self.verify(self.sent_codes[-1][1])
        self.assertEqual((res.status_code, res.get_json()["error"]), (400, "code_expired"))

    def test_resend_cooldown(self):
        self.request_code()
        res = self.request_code()
        self.assertEqual(res.status_code, 429)
        self.assertGreater(res.get_json()["retry_after"], 50)
        self.assertEqual(len(self.sent_codes), 1)
        prs.RESEND_COOLDOWN.reset()
        self.db.tables["password_reset_codes"][0]["created_at"] = (datetime.now(timezone.utc) - timedelta(seconds=61)).isoformat()
        self.assertEqual(self.request_code().status_code, 200)
        self.assertEqual(len(self.sent_codes), 2)
        self.assertEqual(self.verify(self.sent_codes[0][1]).status_code, 400)  # old code invalidated

    def test_code_and_reset_token_are_single_use(self):
        reset_token = self.full_reset()
        self.assertEqual(self.verify(self.sent_codes[-1][1]).status_code, 400)
        self.assertEqual(self.complete(reset_token).status_code, 200)
        res = self.complete(reset_token, "Another#Pass77", "Another#Pass77")
        self.assertEqual((res.status_code, res.get_json()["error"]), (400, "reset_used"))

    def test_expired_or_forged_reset_token(self):
        reset_token = self.full_reset()
        with patch.object(prs, "RESET_TOKEN_MAX_AGE", -1):
            self.assertEqual(self.complete(reset_token).get_json()["error"], "reset_expired")
        self.assertEqual(self.complete(reset_token[:-3] + "abc").get_json()["error"], "reset_invalid")

    def test_new_password_validation(self):
        reset_token = self.full_reset()
        self.assertIn("new_password", self.complete(reset_token, "weak", "weak").get_json()["errors"])
        self.assertIn("confirm_password", self.complete(reset_token, NEW_STRONG, "Mismatch#1x").get_json()["errors"])

    def test_twilio_not_configured(self):
        with patch.dict(os.environ, NO_SMS_ENV):
            res = self.request_code()
        self.assertEqual((res.status_code, res.get_json()["error"]), (503, "sms_not_configured"))
        self.assertEqual(self.sent_codes, [])

    def test_twilio_failure_stores_no_code(self):
        with patch.object(prs, "send_otp_sms", return_value=(sms_service.SmsResult(False, "failed", error="timeout"), "h",
                                                             datetime.now(timezone.utc))):
            res = self.request_code()
        self.assertEqual((res.status_code, res.get_json()["error"]), (502, "sms_failed"))
        self.assertEqual(self.db.tables["password_reset_codes"], [])

    def test_legacy_account_with_national_digits_only(self):
        # Accounts from before country codes were stored: mob="8329976922", no full_phone_number
        self.db.tables["users"].append({"user_id": 77, "username": "legacy_user", "name": "Legacy", "mob": "8329976922",
                                        "status": "ACTIVE", "password": generate_password_hash("OldPass123")})
        self.assertEqual(self.request_code("+918329976922").status_code, 200)
        self.assertEqual(self.sent_codes[-1][0], "+918329976922")
        res = self.verify(self.sent_codes[-1][1], "+918329976922")
        self.assertEqual(res.status_code, 200, res.get_json())
        # A different country code with the same digits must not match the legacy (+91) account
        prs.RESEND_COOLDOWN.reset()
        before = len(self.sent_codes)
        self.request_code("+18329976922")
        self.assertEqual(len(self.sent_codes), before)

    def test_legacy_one_step_confirm_for_old_app(self):
        self.client.post("/auth/password-reset/request", json={"identifier": "asha_k"})
        res = self.client.post("/auth/password-reset/confirm",
                               json={"identifier": "asha_k", "code": self.sent_codes[-1][1], "new_password": NEW_STRONG})
        self.assertEqual(res.status_code, 200, res.get_json())
        self.assertEqual(self.login(password=NEW_STRONG).status_code, 200)

    def test_dev_log_opt_in_only_in_development(self):
        with patch.dict(os.environ, {"SMS_MODE": "simulate", "ENVIRONMENT": "development", "SMS_DEV_LOG_CODES": "true"}), \
             self.assertLogs("services.sms_service", level="INFO") as logs:
            sms_service.send_sms("+919876543210", "your code is 135790")
        self.assertTrue(any("135790" in line for line in logs.output))
        with patch.dict(os.environ, {"SMS_MODE": "simulate", "ENVIRONMENT": "staging", "SMS_DEV_LOG_CODES": "true"}), \
             self.assertLogs("services.sms_service", level="INFO") as logs:
            sms_service.send_sms("+919876543210", "your code is 135790")
        self.assertFalse(any("135790" in line for line in logs.output))


# ---------------------------------------------------------------------------
class AccountSecurityTests(AuthTestBase):
    def test_change_password_keeps_current_session_only(self):
        token = self.signed_in()
        other = self.login().get_json()["token"]
        bad = self.client.post("/auth/password/change", headers=self.auth(token),
                               json={"current_password": "Wrong#Pass1", "new_password": NEW_STRONG, "confirm_password": NEW_STRONG})
        self.assertEqual(bad.status_code, 401)
        same = self.client.post("/auth/password/change", headers=self.auth(token),
                                json={"current_password": STRONG, "new_password": STRONG, "confirm_password": STRONG})
        self.assertEqual(same.status_code, 400)
        ok = self.client.post("/auth/password/change", headers=self.auth(token),
                              json={"current_password": STRONG, "new_password": NEW_STRONG, "confirm_password": NEW_STRONG})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(token)).status_code, 200)
        self.assertEqual(self.client.get("/profile/me", headers=self.auth(other)).status_code, 401)
        self.assertEqual(self.login(password=NEW_STRONG).status_code, 200)

    def test_phone_verification(self):
        token = self.signed_in()
        self.assertEqual(self.client.post("/auth/phone/verify/request", headers=self.auth(token)).status_code, 200)
        phone, code, _ = self.sent_codes[-1]
        self.assertEqual(phone, "+919876543210")
        self.assertEqual(self.client.post("/auth/phone/verify/confirm", headers=self.auth(token), json={"code": "000000"}).status_code, 400)
        res = self.client.post("/auth/phone/verify/confirm", headers=self.auth(token), json={"code": code})
        self.assertEqual(res.status_code, 200)
        self.assertTrue(self.user_row()["phone_verified"])
        self.assertEqual(self.client.post("/auth/phone/verify/request", headers=self.auth(token)).get_json()["error"], "already_verified")

    def test_phone_verification_requires_sms_service(self):
        token = self.signed_in()
        with patch.dict(os.environ, NO_SMS_ENV):
            res = self.client.post("/auth/phone/verify/request", headers=self.auth(token))
        self.assertEqual(res.status_code, 503)


# ---------------------------------------------------------------------------
class ProfileTests(AuthTestBase):
    def setUp(self):
        super().setUp()
        self.token = self.signed_in()
        self.h = self.auth(self.token)

    def patch_me(self, **body):
        return self.client.patch("/profile/me", headers=self.h, json=body)

    def test_fetch_profile_has_only_public_fields(self):
        res = self.client.get("/profile/me", headers=self.h)
        self.assertEqual(res.status_code, 200)
        user = res.get_json()["user"]
        for secret in ("password", "failed_login_count", "locked_until", "profile_photo_path"):
            self.assertNotIn(secret, user)
        self.assertEqual(user["email"], "asha@example.com")
        self.assertIn("created_at", user)
        self.assertEqual(res.get_json()["username"], "asha_k")  # app 1.1.0 shape still present

    def test_update_profile_persists(self):
        res = self.patch_me(name="Asha  Kulkarni-Rao", address="12 MG Road, Pune", emergency_contact="+91 91234 56789", nationality="Indian")
        self.assertEqual(res.status_code, 200, res.get_json())
        row = self.user_row()
        self.assertEqual((row["name"], row["address"], row["emergency_contact"], row["nationality"]),
                         ("Asha Kulkarni-Rao", "12 MG Road, Pune", "+91 91234 56789", "Indian"))

    def test_invalid_input(self):
        for body, field in (({"name": "A1"}, "name"), ({"emergency_contact": "call me"}, "emergency_contact"),
                            ({"address": "x" * 301}, "address"), ({"nationality": "1234"}, "nationality")):
            res = self.patch_me(**body)
            self.assertEqual(res.status_code, 400, body)
            self.assertIn(field, res.get_json()["errors"])

    def test_username_cannot_change(self):
        res = self.patch_me(username="someone_else")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.user_row()["username"], "asha_k")

    def test_email_change_requires_current_password(self):
        self.assertEqual(self.patch_me(email="new@example.com").status_code, 401)
        self.assertEqual(self.patch_me(email="new@example.com", current_password="Wrong#Pass1").status_code, 401)
        res = self.patch_me(email="New@Example.com", current_password=STRONG)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.user_row()["email"], "new@example.com")

    def test_duplicate_email_and_phone(self):
        self.register(username="ravi", email="ravi@example.com", phone_number="9123456789")
        self.assertEqual(self.patch_me(email="ravi@example.com", current_password=STRONG).status_code, 409)
        res = self.patch_me(country_code="+91", phone_number="9123456789", current_password=STRONG)
        self.assertEqual(res.status_code, 409)
        self.assertIn("phone", res.get_json()["errors"])

    def test_phone_change_marks_number_unverified(self):
        self.user_row()["phone_verified"] = True
        res = self.patch_me(country_code="+91", phone_number="9988776655", current_password=STRONG)
        self.assertEqual(res.status_code, 200, res.get_json())
        row = self.user_row()
        self.assertEqual((row["full_phone_number"], row["phone_verified"]), ("+919988776655", False))

    def test_cannot_read_or_modify_another_users_profile(self):
        self.register(username="ravi", email="ravi@example.com", phone_number="9123456789")
        self.assertEqual(self.client.get("/profile/ravi", headers=self.h).status_code, 403)
        self.assertEqual(self.client.put("/profile/ravi", headers=self.h, json={"name": "Hacked"}).status_code, 403)
        self.assertEqual(self.client.post("/profile/ravi/photo", headers=self.h,
                                          data={"photo": (io.BytesIO(_jpeg()), "a.jpg")}).status_code, 403)
        self.assertEqual(self.user_row("ravi")["name"], "Asha Kulkarni")  # default name from register()

    def test_legacy_username_route_updates_own_profile(self):
        res = self.client.put("/profile/asha_k", headers=self.h, json={"name": "Asha K", "address": "Pune"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.user_row()["address"], "Pune")


# ---------------------------------------------------------------------------
class ProfilePhotoTests(AuthTestBase):
    def setUp(self):
        super().setUp()
        self.h = self.auth(self.signed_in())

    def upload(self, raw, name="photo.jpg"):
        return self.client.post("/profile/me/photo", headers=self.h, data={"photo": (io.BytesIO(raw), name)},
                                content_type="multipart/form-data")

    def test_valid_upload_is_reencoded_without_gps_metadata(self):
        res = self.upload(_jpeg((3000, 2000), exif_gps=True))
        self.assertEqual(res.status_code, 200, res.get_json())
        row = self.user_row()
        self.assertTrue(row["profile_photo_path"].startswith(f"{row['user_id']}/"))
        self.assertEqual(res.get_json()["profile_photo_url"], row["profile_photo_url"])
        stored = Image.open(io.BytesIO(self.stored_objects[row["profile_photo_path"]]))
        self.assertEqual(stored.format, "JPEG")
        self.assertLessEqual(max(stored.size), 1024)
        self.assertEqual(len(stored.getexif()), 0)

    def test_png_with_transparency_and_webp_accepted(self):
        self.assertEqual(self.upload(_image("PNG", "RGBA"), "a.png").status_code, 200)
        self.assertEqual(self.upload(_image("WEBP"), "a.webp").status_code, 200)

    def test_invalid_formats_rejected(self):
        self.assertEqual(self.upload(_image("GIF"), "a.gif").status_code, 415)
        self.assertEqual(self.upload(b"\xff\xd8\xff" + b"not really a jpeg" * 20, "fake.jpg").status_code, 415)
        self.assertEqual(self.upload(b"<html>hi</html>", "x.jpg").status_code, 415)
        self.assertEqual(self.stored_objects, {})

    def test_oversized_image_rejected(self):
        big = _jpeg() + b"\0" * (5 * 1024 * 1024)
        self.assertEqual(self.upload(big).status_code, 413)

    def test_replace_deletes_old_file(self):
        self.upload(_jpeg())
        first = self.user_row()["profile_photo_path"]
        self.upload(_jpeg(color=(0, 255, 0)))
        second = self.user_row()["profile_photo_path"]
        self.assertNotEqual(first, second)
        self.assertNotIn(first, self.stored_objects)
        self.assertIn(second, self.stored_objects)

    def test_remove_photo(self):
        self.upload(_jpeg())
        res = self.client.delete("/profile/me/photo", headers=self.h)
        self.assertEqual(res.status_code, 200)
        row = self.user_row()
        self.assertIsNone(row["profile_photo_url"])
        self.assertIsNone(row["profile_photo_path"])
        self.assertEqual(self.stored_objects, {})

    def test_storage_failure(self):
        self.storage.from_.return_value.upload.side_effect = Exception("storage down")
        res = self.upload(_jpeg())
        self.assertEqual(res.status_code, 502)
        self.assertIsNone(self.user_row().get("profile_photo_url"))

    def test_legacy_base64_upload(self):
        import base64
        res = self.client.post("/profile/asha_k/photo", headers=self.h,
                               json={"image_base64": base64.b64encode(_jpeg()).decode(), "mime_type": "image/jpeg"})
        self.assertEqual(res.status_code, 200)

    def test_no_file(self):
        self.assertEqual(self.client.post("/profile/me/photo", headers=self.h, json={}).status_code, 400)


class PasswordPolicyUnitTests(unittest.TestCase):
    def test_verify_formats(self):
        self.assertTrue(passwords.verify_password(passwords.hash_password("Abc#12345"), "Abc#12345"))
        self.assertTrue(passwords.verify_password(generate_password_hash("x1"), "x1"))
        self.assertTrue(passwords.verify_password("legacy", "legacy"))
        self.assertFalse(passwords.verify_password("legacy", "Legacy"))
        self.assertFalse(passwords.verify_password("$argon2id$garbage", "x"))
        self.assertFalse(passwords.verify_password(None, "x"))


if __name__ == "__main__":
    unittest.main()


VERIFY_SID = "VA" + "0" * 32


class FakeTwilioVerify:
    """In-memory stand-in for the Twilio Verify REST API (codes are created on 'Twilio's' side)."""

    def __init__(self):
        self.codes, self.started, self.down = {}, [], False

    def post(self, url, data=None, auth=None, timeout=None):
        if self.down:
            raise requests.ConnectionError("down")
        assert url.startswith(f"https://verify.twilio.com/v2/Services/{VERIFY_SID}/"), url
        resp = MagicMock()
        if url.endswith("/Verifications"):
            code = f"{715300 + len(self.started):06d}"
            self.codes[data["To"]] = code
            self.started.append((data["To"], data["Channel"]))
            resp.status_code, resp.json.return_value = 201, {"sid": "VE1", "status": "pending"}
        elif data["To"] not in self.codes:
            resp.status_code, resp.json.return_value = 404, {"code": 20404}
        elif data["Code"] == self.codes[data["To"]]:
            del self.codes[data["To"]]  # approved verifications are consumed
            resp.status_code, resp.json.return_value = 200, {"status": "approved"}
        else:
            resp.status_code, resp.json.return_value = 200, {"status": "pending"}
        return resp


class TwilioVerifyTests(AuthTestBase):
    """With TWILIO_VERIFY_SERVICE_SID set, Twilio generates, texts and checks the codes."""
    PHONE = "+919876543210"

    def setUp(self):
        super().setUp()
        self.twilio = FakeTwilioVerify()
        self.extra = [
            patch.dict(os.environ, {"TWILIO_VERIFY_SERVICE_SID": VERIFY_SID, "TWILIO_PHONE_NUMBER": ""}),
            patch.object(sms_service.requests, "post", side_effect=self.twilio.post),
            patch("services.admin_event_service.record_system_event", return_value=True),
        ]
        for p in self.extra:
            p.start()
        self.token = self.signed_in()

    def tearDown(self):
        for p in reversed(self.extra):
            p.stop()
        super().tearDown()

    def verify(self, code):
        return self.client.post("/auth/password-reset/verify", json={"phone": self.PHONE, "code": code})

    def test_reset_uses_verify_and_never_stores_the_code(self):
        self.assertEqual(self.client.post("/auth/password-reset/request", json={"phone": self.PHONE}).status_code, 200)
        self.assertEqual(self.twilio.started, [(self.PHONE, "sms")])
        self.assertEqual(self.sent_codes, [])  # the plain-SMS path was not used
        row = self.db.tables["password_reset_codes"][0]
        self.assertEqual(row["code_hash"], prs.VERIFY_MARKER)
        res = self.verify(self.twilio.codes[self.PHONE])
        self.assertEqual(res.status_code, 200, res.get_json())
        reset_token = res.get_json()["reset_token"]
        res = self.client.post("/auth/password-reset/complete", json={
            "reset_token": reset_token, "new_password": NEW_STRONG, "confirm_password": NEW_STRONG})
        self.assertEqual(res.status_code, 200, res.get_json())
        self.assertEqual(self.login(password=NEW_STRONG).status_code, 200)

    def test_wrong_codes_count_attempts_and_lock(self):
        self.client.post("/auth/password-reset/request", json={"phone": self.PHONE})
        first = self.verify("000000")
        self.assertIn("4 attempts left", first.get_json()["message"])
        for _ in range(prs.MAX_ATTEMPTS - 1):
            self.verify("000000")
        self.assertEqual(self.verify(self.twilio.codes[self.PHONE]).status_code, 400)

    def test_twilio_outage_on_check_does_not_use_up_an_attempt(self):
        self.client.post("/auth/password-reset/request", json={"phone": self.PHONE})
        code = self.twilio.codes[self.PHONE]
        self.twilio.down = True
        res = self.verify(code)
        self.assertEqual((res.status_code, res.get_json()["error"]), (502, "sms_failed"))
        self.assertEqual(self.db.tables["password_reset_codes"][0]["attempts"], 0)
        self.twilio.down = False
        self.assertEqual(self.verify(code).status_code, 200)

    def test_send_failure_reports_sms_failed(self):
        self.twilio.down = True
        res = self.client.post("/auth/password-reset/request", json={"phone": self.PHONE})
        self.assertEqual((res.status_code, res.get_json()["error"]), (502, "sms_failed"))

    def test_phone_verification_uses_verify(self):
        h = self.auth(self.token)
        self.assertEqual(self.client.post("/auth/phone/verify/request", headers=h).status_code, 200)
        self.assertEqual(self.twilio.started[-1], (self.PHONE, "sms"))
        bad = self.client.post("/auth/phone/verify/confirm", headers=h, json={"code": "000000"})
        self.assertEqual(bad.status_code, 400)
        res = self.client.post("/auth/phone/verify/confirm", headers=h, json={"code": self.twilio.codes[self.PHONE]})
        self.assertEqual(res.status_code, 200, res.get_json())


class TwilioVerifyConfigTests(unittest.TestCase):
    BASE = {"SMS_MODE": "auto", "ENVIRONMENT": "production", "TWILIO_ACCOUNT_SID": "ACtest",
            "TWILIO_AUTH_TOKEN": "secret", "TWILIO_PHONE_NUMBER": "", "TWILIO_MESSAGING_SERVICE_SID": ""}

    def test_verify_alone_is_a_valid_configuration(self):
        with patch.dict(os.environ, {**self.BASE, "TWILIO_VERIFY_SERVICE_SID": VERIFY_SID}):
            self.assertIsNone(sms_service.validate_configuration())
            self.assertTrue(sms_service.verify_configured())

    def test_malformed_service_sid_is_reported(self):
        with patch.dict(os.environ, {**self.BASE, "TWILIO_VERIFY_SERVICE_SID": "MG123"}):
            self.assertIn("TWILIO_VERIFY_SERVICE_SID", sms_service.validate_configuration())

    def test_simulate_mode_never_calls_verify(self):
        with patch.dict(os.environ, {**self.BASE, "ENVIRONMENT": "development", "SMS_MODE": "simulate",
                                     "TWILIO_VERIFY_SERVICE_SID": VERIFY_SID}):
            self.assertFalse(sms_service.verify_configured())

    def test_rejection_alert_carries_twilio_code(self):
        resp = MagicMock(status_code=400)
        resp.json.return_value = {"code": 60200}
        with patch.dict(os.environ, {**self.BASE, "TWILIO_VERIFY_SERVICE_SID": VERIFY_SID}), \
                patch.object(sms_service.requests, "post", return_value=resp), \
                patch("services.admin_event_service.record_system_event", return_value=True) as alert:
            result = sms_service.verify_start("+919876543210", "password reset")
        self.assertEqual((result.sent, result.error), (False, "provider_error_60200"))
        self.assertEqual(alert.call_args.kwargs["metadata"]["error_code"], "provider_error_60200")

    def test_trial_welcome_sms_rejection_raises_no_alert(self):
        resp = MagicMock(status_code=400)
        resp.json.return_value = {"code": 572006}
        env = {**self.BASE, "TWILIO_PHONE_NUMBER": "+15005550006"}
        with patch.dict(os.environ, env), patch.object(sms_service.requests, "post", return_value=resp), \
                patch("services.admin_event_service.record_system_event", return_value=True) as alert:
            self.assertFalse(sms_service.send_welcome_sms("+919876543210", "Asha")[0])
            resp.json.return_value = {"code": 572002}  # trial number not assigned to this recipient
            self.assertFalse(sms_service.send_welcome_sms("+919876543210", "Asha")[0])
            alert.assert_not_called()
            resp.json.return_value = {"code": 572006}
            sms_service.send_sms("+919876543210", "hello", purpose="password reset")
            alert.assert_called_once()


class EmailPasswordResetTests(AuthTestBase):
    """Reset by email through Brevo (mocked); phone reset keeps working for app 1.2.0."""
    EMAIL = "asha@example.com"
    BREVO_ENV = {"BREVO_API_KEY": "xkeysib-test", "EMAIL_FROM": "no-reply@trusttrip.test", "EMAIL_FROM_NAME": ""}

    def setUp(self):
        super().setUp()
        self.mails = []

        def fake_post(url, json=None, headers=None, timeout=None):
            self.assertEqual(url, "https://api.brevo.com/v3/smtp/email")
            self.assertEqual(headers["api-key"], "xkeysib-test")
            self.mails.append(json)
            resp = MagicMock(status_code=201)
            resp.json.return_value = {"messageId": "<m1@brevo>"}
            return resp

        self.extra = [
            patch.dict(os.environ, self.BREVO_ENV),
            patch("services.email_service.requests.post", side_effect=fake_post),
            patch("services.admin_event_service.record_system_event", return_value=True),
        ]
        for p in self.extra:
            p.start()
        self.signed_in()

    def tearDown(self):
        for p in reversed(self.extra):
            p.stop()
        super().tearDown()

    def mailed_code(self):
        import re as _re
        return _re.search(r"\b(\d{6})\b", self.mails[-1]["textContent"]).group(1)

    def request_code(self, email=EMAIL):
        return self.client.post("/auth/password-reset/request", json={"email": email})

    def test_full_reset_by_email(self):
        res = self.request_code("  Asha@Example.COM ")
        self.assertEqual(res.status_code, 200, res.get_json())
        self.assertEqual(res.get_json()["channel"], "email")
        mail = self.mails[-1]
        self.assertEqual(mail["to"], [{"email": self.EMAIL, "name": "Asha Kulkarni"}])
        self.assertEqual(mail["sender"], {"name": "TrustTrip", "email": "no-reply@trusttrip.test"})
        code = self.mailed_code()
        self.assertIn(code, mail["htmlContent"])
        self.assertEqual(self.sent_codes, [])  # no SMS
        row = self.db.tables["password_reset_codes"][0]
        self.assertNotIn(code, str(row))  # stored hashed only
        self.assertIsNone(row["target_phone"])
        res = self.client.post("/auth/password-reset/verify", json={"email": self.EMAIL, "code": code})
        self.assertEqual(res.status_code, 200, res.get_json())
        res = self.client.post("/auth/password-reset/complete", json={
            "reset_token": res.get_json()["reset_token"], "new_password": NEW_STRONG, "confirm_password": NEW_STRONG})
        self.assertEqual(res.status_code, 200, res.get_json())
        self.assertEqual(self.login(password=NEW_STRONG).status_code, 200)

    def test_unknown_email_gets_same_answer_and_no_mail(self):
        a, b = self.request_code("nobody@example.com"), self.request_code()
        self.assertEqual((a.status_code, b.status_code), (200, 200))
        self.assertEqual(a.get_json()["message"], b.get_json()["message"])
        self.assertEqual(len(self.mails), 1)

    def test_wrong_codes_lock_and_code_is_single_use(self):
        self.request_code()
        code = self.mailed_code()
        bad = self.client.post("/auth/password-reset/verify", json={"email": self.EMAIL, "code": "000000"})
        self.assertIn("4 attempts left", bad.get_json()["message"])
        ok = self.client.post("/auth/password-reset/verify", json={"email": self.EMAIL, "code": code})
        self.assertEqual(ok.status_code, 200)
        again = self.client.post("/auth/password-reset/verify", json={"email": self.EMAIL, "code": code})
        self.assertEqual(again.status_code, 400)

    def test_invalid_email_and_cooldown(self):
        res = self.request_code("asha@")
        self.assertEqual((res.status_code, res.get_json()["error"]), (400, "validation_failed"))
        self.request_code()
        self.assertEqual(self.request_code().status_code, 429)

    def test_brevo_rejection_reports_email_failed(self):
        with patch("services.email_service.requests.post",
                   return_value=MagicMock(status_code=401, json=MagicMock(return_value={"code": "unauthorized"}))):
            res = self.request_code()
        self.assertEqual((res.status_code, res.get_json()["error"]), (502, "email_failed"))
        self.assertEqual(self.db.tables["password_reset_codes"], [])

    def test_production_without_brevo_says_not_configured(self):
        with patch.dict(os.environ, {"ENVIRONMENT": "production", "BREVO_API_KEY": "", "EMAIL_FROM": ""}):
            res = self.request_code()
        self.assertEqual((res.status_code, res.get_json()["error"]), (503, "email_not_configured"))

    def test_phone_reset_still_works(self):
        res = self.client.post("/auth/password-reset/request", json={"phone": "+919876543210"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json()["channel"], "sms")
        self.assertEqual(len(self.sent_codes), 1)
        self.assertEqual(self.mails, [])
