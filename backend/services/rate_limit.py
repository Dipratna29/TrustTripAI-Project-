"""
Simple sliding-window rate limiter (per process). Good enough to blunt abuse of costly
endpoints (OCR, password reset requests) on a small deployment; security-critical
limits (OTP attempts) are additionally enforced in the database.
"""

import threading
import time
from collections import defaultdict, deque


class RateLimiter:
    def __init__(self, max_calls: int, window_seconds: int):
        self.max_calls = max_calls
        self.window = window_seconds
        self._calls = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            q = self._calls[key]
            while q and now - q[0] > self.window:
                q.popleft()
            if len(q) >= self.max_calls:
                return False
            q.append(now)
            return True

    def reset(self):
        with self._lock:
            self._calls.clear()


class Cooldown:
    """At most one action per key every `seconds` (e.g. SMS resend). Per process."""

    def __init__(self, seconds: int):
        self.seconds = seconds
        self._last = {}
        self._lock = threading.Lock()

    def remaining(self, key: str) -> int:
        with self._lock:
            last = self._last.get(key)
        if last is None:
            return 0
        left = self.seconds - (time.monotonic() - last)
        return max(0, int(left + 0.999))

    def hit(self, key: str) -> None:
        with self._lock:
            if len(self._last) > 10000:
                self._last.clear()
            self._last[key] = time.monotonic()

    def reset(self):
        with self._lock:
            self._last.clear()
