"""Read-only PostgREST requests are retried once on a dropped connection; writes never are."""

import os
import sys
import unittest
from unittest.mock import MagicMock

import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import database.supabase_client  # noqa: F401  (installs the retry)
from postgrest._sync import request_builder as rb


class TransientRetryTests(unittest.TestCase):
    def test_get_is_retried_once(self):
        ok = MagicMock(is_success=True)
        req = MagicMock(http_method="GET")
        req.send = MagicMock(side_effect=[httpx.RemoteProtocolError("Server disconnected"), ok])
        self.assertIs(rb.send_with_retry(req), ok)
        self.assertEqual(req.send.call_count, 2)

    def test_second_failure_is_raised(self):
        req = MagicMock(http_method="GET")
        req.send = MagicMock(side_effect=httpx.RemoteProtocolError("Server disconnected"))
        with self.assertRaises(httpx.RemoteProtocolError):
            rb.send_with_retry(req)
        self.assertEqual(req.send.call_count, 2)

    def test_writes_are_not_retried(self):
        for method in ("POST", "PATCH", "DELETE"):
            req = MagicMock(http_method=method)
            req.send = MagicMock(side_effect=httpx.RemoteProtocolError("Server disconnected"))
            with self.assertRaises(httpx.RemoteProtocolError):
                rb.send_with_retry(req)
            self.assertEqual(req.send.call_count, 1, method)


if __name__ == "__main__":
    unittest.main()
