-- =============================================================================
-- 006: Saved location per user + indexes for the Home / Dashboard queries
--
-- Idempotent and additive only (safe to run while the previous API build is live).
--   * user_location_preferences: the location a traveler confirmed (manual) or last detected
--     (GPS, stored rounded to ~110 m). One row per user; no location history is kept here.
--   * Indexes for per-user dashboard aggregation (orders, complaints, bookings, SOS, notifications).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.user_location_preferences (
    user_id          BIGINT PRIMARY KEY REFERENCES public.users(user_id) ON DELETE CASCADE,
    source           VARCHAR(10)  NOT NULL CHECK (source IN ('gps', 'manual')),
    latitude         DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude        DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    accuracy_m       REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
    name             VARCHAR(160) NOT NULL,
    area             VARCHAR(120),
    city             VARCHAR(120),
    state            VARCHAR(120),
    country          VARCHAR(80),
    country_code     VARCHAR(2),
    postcode         VARCHAR(20),
    display_address  VARCHAR(300),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_location_preferences ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')
       AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_location_preferences'
                       AND policyname = 'service_role_all_location_prefs') THEN
        CREATE POLICY service_role_all_location_prefs ON public.user_location_preferences
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

-- Per-user lookups used by /home/summary and /dashboard/summary
CREATE INDEX IF NOT EXISTS idx_equipment_orders_user_created ON public.equipment_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_username_created  ON public.complaints (username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_guide_bookings_username      ON public.guide_bookings (username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sos_incidents_user_created   ON public.sos_incidents (user_id, created_at DESC);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'is_read') THEN
        CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications (user_id) WHERE is_read = FALSE;
    END IF;
END $$;
