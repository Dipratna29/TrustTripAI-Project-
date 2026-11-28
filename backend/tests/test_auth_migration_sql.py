"""
Runs migration 005 (auth sessions + profile) against a real PostgreSQL server, on top of the
minimal Supabase fixture and migration 004, with legacy data shaped like the live database
(duplicate unverified phone numbers, mixed-case usernames, no emails).

Requires a disposable Postgres (each test creates and drops its own database).
Set TEST_PG_DSN, e.g. postgresql://postgres@localhost:54329/postgres
Skipped when no server is reachable. Never point it at production.
"""

import os
import unittest
import uuid
from pathlib import Path

try:
    import psycopg
    from psycopg import errors as pg_errors
except ImportError:  # pragma: no cover
    psycopg = None

BASE = Path(__file__).resolve().parent.parent
FIXTURE = (BASE / "tests" / "fixtures" / "supabase_minimal_schema.sql").read_text(encoding="utf-8")
M004 = (BASE / "database" / "migrations" / "004_admin_events_and_password_reset.sql").read_text(encoding="utf-8")
M005 = (BASE / "database" / "migrations" / "005_auth_sessions_and_profile.sql").read_text(encoding="utf-8")
DSN = os.environ.get("TEST_PG_DSN", "postgresql://postgres@localhost:54329/postgres")


def _server_available():
    if psycopg is None:
        return False
    try:
        with psycopg.connect(DSN, connect_timeout=3):
            return True
    except Exception:
        return False


@unittest.skipUnless(_server_available(), "No disposable PostgreSQL server (set TEST_PG_DSN)")
class TestAuthMigration(unittest.TestCase):
    def setUp(self):
        self.dbname = f"tt_auth_{uuid.uuid4().hex[:10]}"
        with psycopg.connect(DSN, autocommit=True) as admin:
            admin.execute(f'CREATE DATABASE "{self.dbname}"')
        self.conn = psycopg.connect(DSN.rsplit("/", 1)[0] + f"/{self.dbname}", autocommit=True)
        self.conn.execute(FIXTURE)
        self.conn.execute(M004)
        # Columns migration 001 added on the live database
        self.conn.execute(
            "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS full_phone_number VARCHAR(60);"
            "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN DEFAULT FALSE;"
            "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'ACTIVE';"
        )
        # Legacy rows like production: two accounts share one unverified phone, no email column yet
        self.conn.execute(
            "INSERT INTO public.users (username, password, name, mob) VALUES "
            "('Asha', 'scrypt:x', 'Asha', '+919876543210'), ('ravi', 'scrypt:y', 'Ravi', '+919876543210')"
        )
        self.conn.execute("UPDATE public.users SET full_phone_number = mob")
        self.conn.execute(M005)
        self.conn.execute(M005)  # idempotent

    def tearDown(self):
        self.conn.close()
        with psycopg.connect(DSN, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{self.dbname}" WITH (FORCE)')

    def q(self, sql, params=None):
        return self.conn.execute(sql, params or ()).fetchall()

    def uid(self, username):
        return self.q("SELECT user_id FROM public.users WHERE username = %s", (username,))[0][0]

    def test_columns_and_defaults(self):
        cols = {r[0] for r in self.q("SELECT column_name FROM information_schema.columns WHERE table_name = 'users'")}
        for c in ("email", "phone_verified_at", "password_changed_at", "failed_login_count", "locked_until", "profile_photo_path"):
            self.assertIn(c, cols)
        self.assertEqual(self.q("SELECT failed_login_count FROM public.users WHERE username = 'Asha'")[0][0], 0)

    def test_legacy_duplicate_unverified_phones_survive(self):
        self.assertEqual(self.q("SELECT count(*) FROM public.users WHERE full_phone_number = '+919876543210'")[0][0], 2)

    def test_username_unique_ignoring_case(self):
        with self.assertRaises(pg_errors.UniqueViolation):
            self.conn.execute("INSERT INTO public.users (username, password) VALUES ('asha', 'h')")

    def test_email_unique_ignoring_case_and_format(self):
        self.conn.execute("UPDATE public.users SET email = 'asha@example.com' WHERE username = 'Asha'")
        with self.assertRaises(pg_errors.UniqueViolation):
            self.conn.execute("UPDATE public.users SET email = 'asha@example.com' WHERE username = 'ravi'")
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute("UPDATE public.users SET email = 'Ravi@Example.com' WHERE username = 'ravi'")
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute("UPDATE public.users SET email = 'not-an-email' WHERE username = 'ravi'")

    def test_verified_phone_numbers_are_unique(self):
        self.conn.execute("UPDATE public.users SET phone_verified = TRUE WHERE username = 'Asha'")
        with self.assertRaises(pg_errors.UniqueViolation):
            self.conn.execute("UPDATE public.users SET phone_verified = TRUE WHERE username = 'ravi'")

    def test_sessions_token_unique_and_cascade_delete(self):
        uid = self.uid("ravi")
        self.conn.execute(
            "INSERT INTO public.user_sessions (user_id, username, token_hash, expires_at) "
            "VALUES (%s, 'ravi', repeat('a', 64), NOW() + INTERVAL '30 days')", (uid,))
        with self.assertRaises(pg_errors.UniqueViolation):
            self.conn.execute(
                "INSERT INTO public.user_sessions (user_id, username, token_hash, expires_at) "
                "VALUES (%s, 'ravi', repeat('a', 64), NOW() + INTERVAL '30 days')", (uid,))
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute(
                "INSERT INTO public.user_sessions (user_id, username, token_hash, expires_at) "
                "VALUES (%s, 'ravi', repeat('b', 64), NOW() - INTERVAL '1 day')", (uid,))
        with self.assertRaises(pg_errors.ForeignKeyViolation):
            self.conn.execute(
                "INSERT INTO public.user_sessions (user_id, username, token_hash, expires_at) "
                "VALUES (999999, 'ghost', repeat('c', 64), NOW() + INTERVAL '1 day')")
        self.conn.execute("DELETE FROM public.users WHERE user_id = %s", (uid,))
        self.assertEqual(self.q("SELECT count(*) FROM public.user_sessions")[0][0], 0)

    def test_otp_purpose_and_foreign_key(self):
        uid = self.uid("Asha")
        self.conn.execute(
            "INSERT INTO public.password_reset_codes (user_id, code_hash, expires_at, purpose, target_phone) "
            "VALUES (%s, 'h', NOW() + INTERVAL '5 minutes', 'phone_verify', '+919876543210')", (uid,))
        self.assertEqual(self.q("SELECT purpose FROM public.password_reset_codes")[0][0], "phone_verify")
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute(
                "INSERT INTO public.password_reset_codes (user_id, code_hash, expires_at, purpose) "
                "VALUES (%s, 'h', NOW(), 'other')", (uid,))
        with self.assertRaises(pg_errors.ForeignKeyViolation):
            self.conn.execute(
                "INSERT INTO public.password_reset_codes (user_id, code_hash, expires_at) VALUES (999999, 'h', NOW())")

    def test_rls_enabled_and_anon_has_no_access(self):
        rls = dict(self.q("SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('users', 'user_sessions')"))
        self.assertTrue(rls["users"] and rls["user_sessions"])
        if self.q("SELECT 1 FROM pg_roles WHERE rolname = 'anon'"):
            self.conn.execute("GRANT SELECT ON public.users TO anon")
            self.conn.execute("SET ROLE anon")
            try:
                self.assertEqual(self.q("SELECT count(*) FROM public.users")[0][0], 0)
            finally:
                self.conn.execute("RESET ROLE")

    def test_purge_old_sessions(self):
        uid = self.uid("Asha")
        self.conn.execute(
            "INSERT INTO public.user_sessions (user_id, username, token_hash, created_at, expires_at) VALUES "
            "(%s, 'Asha', repeat('1', 64), NOW() - INTERVAL '90 days', NOW() - INTERVAL '60 days'),"
            "(%s, 'Asha', repeat('2', 64), NOW(), NOW() + INTERVAL '30 days')", (uid, uid))
        self.assertEqual(self.q("SELECT public.purge_old_sessions()")[0][0], 1)
        self.assertEqual(self.q("SELECT count(*) FROM public.user_sessions")[0][0], 1)


if __name__ == "__main__":
    unittest.main()
