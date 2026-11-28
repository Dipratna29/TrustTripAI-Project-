-- =============================================================================
-- 008: Photos for guides and inventory items (uploaded by admins, shown in the app)
--
-- Idempotent and additive only.
--   * guide.photo_url / photo_path: public URL + storage object key (bucket "media")
--   * inventory_items.image_path: storage object key of an uploaded image, so a replaced
--     image can be deleted (image_url already exists; external URLs keep working)
-- =============================================================================

ALTER TABLE public.guide           ADD COLUMN IF NOT EXISTS photo_url  TEXT;
ALTER TABLE public.guide           ADD COLUMN IF NOT EXISTS photo_path TEXT;
ALTER TABLE public.inventory_items ADD COLUMN IF NOT EXISTS image_url  TEXT;
ALTER TABLE public.inventory_items ADD COLUMN IF NOT EXISTS image_path TEXT;

-- Public bucket for admin-uploaded images (the API creates it too if it is missing)
DO $$
BEGIN
    -- Dynamic SQL: storage.buckets only exists on Supabase (plain Postgres would fail to plan it)
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
        EXECUTE 'INSERT INTO storage.buckets (id, name, public) VALUES (''media'', ''media'', true) ON CONFLICT (id) DO NOTHING';
    END IF;
END $$;
