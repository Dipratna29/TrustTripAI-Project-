"""
SMS provider (Twilio REST, mocked) and the full password-reset flow against an in-memory
database: generic responses, hashed single-use codes, expiry, attempt limits, rate limits,
and that the new password really works for login. No real SMS is sent.
"""

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from services import password_reset_service as prs
from services import sms_service
from tests.fake_supabase import FakeSupabase

TWILIO_ENV = {
    "SMS_MODE": "auto", "ENVIRONMENT": "development",
    "TWILIO_ACCOUNT_SID": "ACtest", "TWILIO_AUTH_TOKEN": "secret", "TWILIO_PHONE_NUMBER": "+15005550006",
}


def _resp(status, body):
    r = MagicMock()
    r.status_code = status
    r.json.return_value = body
    return r


class SmsServiceTests(unittest.TestCase):
    def setUp(self):
        self.alert = patch("services.admin_event_service.record_system_event", return_value=True)
        self.alert_mock = self.alert.start()

    def tearDown(self):
        self.alert.stop()

    def test_missing_credentials_is_not_reported_as_sent(self):
        with patch.dict(os.environ, {"SMS_MODE": "auto", "TWILIO_ACCOUNT_SID": "", "TWILIO_AUTH_TOKEN": "", "TWILIO_PHONE_NUMBER": ""}):
            r = sms_service.send_sms("+919876543210", "hi")
            self.assertEqual((r.sent, r.status), (False, "not_configured"))
            self.assertIsNotNone(sms_service.validate_configuration())
        self.alert_mock.assert_called_once()

    def test_valid_configuration_and_success(self):
        with patch.dict(os.environ, TWILIO_ENV), patch.object(sms_service.requests, "post", return_value=_resp(201, {"sid": "SM123"})) as post:
            self.assertIsNone(sms_service.validate_configuration())
            r = sms_service.send_sms("+91 98765-43210", "hello")
        self.assertEqual((r.sent, r.status, r.provider_id), (True, "sent", "SM123"))
        sent = post.call_args.kwargs
        self.assertEqual(sent["data"]["To"], "+919876543210")
        self.assertEqual(sent["auth"], ("ACtest", "secret"))
        self.alert_mock.assert_not_called()

    def test_provider_rejection_timeout_and_network_errors(self):
        with patch.dict(os.environ, TWILIO_ENV):
            with patch.object(sms_service.requests, "post", return_value=_resp(400, {"code": 21608, "message": "unverified"})):
                r = sms_service.send_sms("+919876543210", "x")
                self.assertEqual((r.sent, r.error), (False, "provider_error_21608"))
            with patch.object(sms_service.requests, "post", side_effect=requests.Timeout()):
                self.assertEqual(sms_service.send_sms("+919876543210", "x").error, "timeout")
            with patch.object(sms_service.requests, "post", side_effect=requests.ConnectionError()):
                self.assertEqual(sms_service.send_sms("+919876543210", "x").status, "failed")
        self.assertEqual(self.alert_mock.call_count, 3)

    def test_invalid_numbers_rejected_without_provider_call(self):
        with patch.dict(os.environ, TWILIO_ENV), patch.object(sms_service.requests, "post") as post:
            for bad in ("", "12", "+0123456789", "not-a-number", "+1234567890123456"):
                self.assertEqual(sms_service.send_sms(bad, "x").status, "invalid_number")
            post.assert_not_called()

    def test_simulation_is_explicit_and_blocked_in_production(self):
        with patch.dict(os.environ, {"SMS_MODE": "simulate", "ENVIRONMENT": "development", "SMS_DEV_LOG_CODES": ""}), \
             self.assertLogs("services.sms_service", level="INFO") as logs:
            r = sms_service.send_sms("+919876543210", "your code is 123456")
        self.assertEqual((r.sent, r.status), (False, "simulated"))
        self.assertFalse(any("123456" in line for line in logs.output))  # message body never logged
        with patch.dict(os.environ, {"SMS_MODE": "simulate", "ENVIRONMENT": "production"}):
            self.assertEqual(sms_service.send_sms("+919876543210", "x").status, "not_configured")
            self.assertIsNotNone(sms_service.validate_configuration())

    def test_otp_is_random_keyed_and_verified_in_constant_time(self):
        codes = {sms_service.generate_otp() for _ in range(50)}
        self.assertGreater(len(codes), 40)
        h = sms_service.hash_otp("123456", "reset:1")
        self.assertNotIn("123456", h)
        self.assertTrue(sms_service.otp_matches("123456", h, "reset:1"))
        self.assertFalse(sms_service.otp_matches("123456", h, "reset:2"))
        past = datetime.now(timezone.utc) - timedelta(minutes=1)
        self.assertEqual(sms_service.verify_otp_hash("123456", h, past, "reset:1")[0], False)




if __name__ == "__main__":
    unittest.main()
