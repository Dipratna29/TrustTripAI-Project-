"""
Runs migration 006 (saved location + dashboard indexes) on a disposable PostgreSQL, on top of
the minimal fixture and migrations 004/005. Skipped without a server (set TEST_PG_DSN).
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
MIGRATIONS = [
    (BASE / "database" / "migrations" / name).read_text(encoding="utf-8")
    for name in ("004_admin_events_and_password_reset.sql", "005_auth_sessions_and_profile.sql",
                 "006_location_preferences_and_dashboard.sql", "007_admin_safety_zones.sql", "008_guide_and_item_photos.sql")
]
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
class TestLocationMigration(unittest.TestCase):
    def setUp(self):
        self.dbname = f"tt_loc_{uuid.uuid4().hex[:10]}"
        with psycopg.connect(DSN, autocommit=True) as admin:
            admin.execute(f'CREATE DATABASE "{self.dbname}"')
        self.conn = psycopg.connect(DSN.rsplit("/", 1)[0] + f"/{self.dbname}", autocommit=True)
        self.conn.execute(FIXTURE)
        self.conn.execute(
            "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS full_phone_number VARCHAR(60);"
            "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN DEFAULT FALSE;"
            "ALTER TABLE public.guide_bookings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();"
            "ALTER TABLE public.equipment_orders ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();"
        )
        for sql in MIGRATIONS:
            self.conn.execute(sql)
        self.conn.execute(MIGRATIONS[-1])  # idempotent
        self.conn.execute("INSERT INTO public.users (username, password) VALUES ('asha', 'h')")
        self.uid = self.conn.execute("SELECT user_id FROM public.users WHERE username = 'asha'").fetchone()[0]

    def tearDown(self):
        self.conn.close()
        with psycopg.connect(DSN, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{self.dbname}" WITH (FORCE)')

    def insert(self, **over):
        row = {"user_id": self.uid, "source": "manual", "latitude": 16.7, "longitude": 74.4, "name": "Ichalkaranji"}
        row.update(over)
        cols = ", ".join(row)
        self.conn.execute(f"INSERT INTO public.user_location_preferences ({cols}) VALUES ({', '.join(['%s'] * len(row))})",
                          tuple(row.values()))

    def test_one_row_per_user_and_constraints(self):
        self.insert()
        with self.assertRaises(pg_errors.UniqueViolation):
            self.insert()
        self.conn.execute("DELETE FROM public.user_location_preferences")
        for bad in ({"source": "wifi"}, {"latitude": 91}, {"longitude": -181}, {"accuracy_m": -1}):
            with self.assertRaises(pg_errors.CheckViolation):
                self.insert(**bad)
        with self.assertRaises(pg_errors.ForeignKeyViolation):
            self.insert(user_id=999999)

    def test_cascade_delete_and_rls(self):
        self.insert()
        rls = self.conn.execute("SELECT relrowsecurity FROM pg_class WHERE relname = 'user_location_preferences'").fetchone()[0]
        self.assertTrue(rls)
        self.conn.execute("DELETE FROM public.users WHERE user_id = %s", (self.uid,))
        self.assertEqual(self.conn.execute("SELECT count(*) FROM public.user_location_preferences").fetchone()[0], 0)

    def test_admin_zone_tables(self):
        self.conn.execute("INSERT INTO public.admin_safety_zones (title, level, latitude, longitude, reason) "
                          "VALUES ('Dark underpass', 'danger', 16.7, 74.4, 'Repeated thefts reported to police')")
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute("INSERT INTO public.admin_safety_zones (title, level, latitude, longitude, reason) "
                              "VALUES ('x', 'deadly', 16.7, 74.4, 'r')")
        with self.assertRaises(pg_errors.CheckViolation):
            self.conn.execute("INSERT INTO public.admin_safety_zones (title, level, latitude, longitude, radius_m, reason) "
                              "VALUES ('x', 'caution', 16.7, 74.4, 10, 'r')")
        self.conn.execute("INSERT INTO public.safety_zone_overrides (cell_id, reason) VALUES ('cell:3344:14887', 'test data')")
        with self.assertRaises(pg_errors.UniqueViolation):
            self.conn.execute("INSERT INTO public.safety_zone_overrides (cell_id) VALUES ('cell:3344:14887')")
        rls = dict(self.conn.execute("SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('admin_safety_zones','safety_zone_overrides')").fetchall())
        self.assertTrue(all(rls.values()) and len(rls) == 2)

    def test_photo_columns(self):
        cols = {(r[0], r[1]) for r in self.conn.execute(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('guide', 'inventory_items')").fetchall()}
        for c in (("guide", "photo_url"), ("guide", "photo_path"), ("inventory_items", "image_url"), ("inventory_items", "image_path")):
            self.assertIn(c, cols)

    def test_dashboard_indexes_exist(self):
        names = {r[0] for r in self.conn.execute("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'").fetchall()}
        for idx in ("idx_equipment_orders_user_created", "idx_complaints_username_created",
                    "idx_guide_bookings_username", "idx_sos_incidents_user_created"):
            self.assertIn(idx, names)


if __name__ == "__main__":
    unittest.main()
