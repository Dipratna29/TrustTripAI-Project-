# Deploying TrustTrip on free tiers

| Part | Free host | What you get |
| --- | --- | --- |
| Database, auth, photo storage | **Supabase** (Free plan) | Postgres + Storage bucket `avatars` |
| Flask API (`backend/`) | **Render** (Free web service) | `https://trusttrip-api-r5vu.onrender.com` |
| Admin panel (`admin/`) | **Vercel** or **Netlify** (Hobby/Free) | Static Vite site |
| Android app (`frontend/`) | **Expo EAS Build** (Free plan) | Installable APK / Play Store AAB |

Maps use OpenStreetMap/CARTO tiles through Leaflet, and translation falls back across Google → MyMemory → Groq, so neither needs a paid key.

---

## 1. Supabase

1. Create a project and open **SQL Editor**.
2. Run, in order:
   - `backend/database/supabase_schema.sql`
   - `backend/database/admin_schema.sql`
   - `backend/database/migrations/001_admin_tables.sql`
   - `backend/database/migrations/002_razorpay_payment_integration.sql`
   - `backend/database/migrations/003_cod_and_profile_photo.sql` (Cash on Delivery columns, `users.profile_photo_url`, public `avatars` bucket)
   - `backend/database/migrations/004_admin_events_and_password_reset.sql` (admin Notification Center: `admin_events` table and triggers, missing order columns, `password_reset_codes`).
   - `backend/database/migrations/005_auth_sessions_and_profile.sql` (server-side sessions, account lockout, email, unique indexes, RLS on `users`; see `docs/AUTH_AND_PROFILE.md`).
   - `backend/database/migrations/006_location_preferences_and_dashboard.sql` (saved traveler location, dashboard indexes).
   - `backend/database/migrations/007_admin_safety_zones.sql` (admin-marked danger/caution zones and hidden automatic zones for the Safety Map Manager).
   - `backend/database/migrations/008_guide_and_item_photos.sql` (guide photos and inventory images uploaded from the admin panel; creates the public `media` storage bucket).
   - `backend/database/migrations/009_trips.sql` ("Your Trip": AI-planned trips with route, places and day plan). All migrations are idempotent: re-running one is safe.
3. **Project Settings → API**: copy the Project URL and the `service_role` key (backend only, never ship it in the app).

## 2. Backend API on Render

1. Push the repo to GitHub.
2. Render → **New → Blueprint** → choose the repo. `render.yaml` creates the `trusttrip-api` service (Python 3.12, gunicorn, health check `/`).
3. Fill the prompted secrets:
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (required)
   - `GROQ_API_KEY` (AI assistant and translation fallback)
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (optional: without them online payment is disabled and Cash on Delivery still works)
   - `CORS_ORIGINS`: your admin URL, e.g. `https://trusttrip-admin.vercel.app`
   - `SECRET_KEY` is generated automatically. It signs user sessions, so keep it stable.
4. Check `https://<your-service>.onrender.com/health`. It should return `{"status": "ok"}`.

> The free Render instance sleeps after about 15 minutes idle, and the first request then takes about 30–50 s. The app's request timeout is 30 s and the screens show retry states. For a demo, open `/health` a minute beforehand.

Local run:

```bash
cd backend && python -m venv venv && venv/Scripts/activate && pip install -r requirements.txt
cp .env.example .env   # fill values
python app.py
```

Tests: `python -m unittest discover -s tests`

## 3. Admin panel on Vercel

1. Vercel → **New Project** → root directory `admin`, framework preset **Vite**.
2. Environment variables: `VITE_BACKEND_URL=https://trusttrip-api-r5vu.onrender.com`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (the anon key).
3. Deploy. `admin/vercel.json` (or `public/_redirects` on Netlify) handles client-side routes.
4. Add the resulting URL to the API's `CORS_ORIGINS`.

## 4. Android app with EAS

```bash
cd frontend
npm install
npm install -g eas-cli
eas login
eas init                      # links the project (writes extra.eas.projectId)
```

Set your API URL in `eas.json` (`preview`/`production` → `env.API_BASE_URL`), then:

```bash
eas build -p android --profile preview      # installable APK for testing / demo
eas build -p android --profile production   # AAB for Google Play
```

Important:

- This update adds native modules (`react-native-webview`, `expo-image-picker`) and removes `react-native-maps`. **Rebuild the dev client** (`npx expo run:android` or `eas build --profile development`). An old dev client will crash on the new map and photo screens.
- The Android package id is now `com.trusttrip.app` (was `com.anonymous.TrustTrip`). Regenerate native folders once with `npx expo prebuild --clean`.
- Release builds require an `https://` API URL. `src/config/constants.js` refuses plain HTTP outside development.
- Users signed in on an old build are asked to sign in once more, because the app now uses signed session tokens.

## 5. Security checklist before going public

- [ ] **Rotate the Razorpay test key/secret** that were committed in `backend/.env.example` in git history (now replaced with placeholders).
- [ ] Never commit `.env` files (already git-ignored).
- [ ] Keep `RAZORPAY_MODE=test` until you complete Razorpay KYC. Switch to `live` keys only then.
- [ ] Set `CORS_ORIGINS` to the admin URL only.
- [ ] Password reset is not automated yet. The Forgot Password screen tells users to contact support.

## 6. Optional integrations (added with the notification / visual-translation update)

| Feature | What to configure | Without it |
| --- | --- | --- |
| Android push notifications | Firebase project → Android app `com.trusttrip.app` → download `google-services.json`; `eas env:create --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --environment preview --environment production`; `eas credentials` → Android → upload the **FCM V1 service-account key**. Rebuild the APK. | In-app notifications and local alerts still work; remote push tokens can't be created ("Default FirebaseApp is not initialized"). |
| Email (password reset) | Render env: `BREVO_API_KEY` (Brevo → SMTP & API → API keys) and `EMAIL_FROM` (a sender address verified in Brevo); optional `EMAIL_FROM_NAME`. Uses Brevo's HTTPS API, so it works where SMTP ports are blocked. | Email reset answers "email codes are not available" and suggests the phone option; an admin "Email delivery failing" alert is raised. |
| SMS (password reset, phone verification, welcome) | Render env: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `SMS_MODE=twilio`, and `TWILIO_VERIFY_SERVICE_SID` (Twilio Console → Verify → Services; Twilio generates, texts and checks the codes, works on trial accounts and handles Indian DLT). `TWILIO_PHONE_NUMBER` (or `TWILIO_MESSAGING_SERVICE_SID`) is only needed for the welcome SMS, which trial accounts cannot send. | Reset requests return the generic message but no code is sent; an admin "SMS delivery failing" alert is raised. |
| Cloud OCR fallback | `OCR_SPACE_API_KEY` (free key from ocr.space) | Visual translation uses on-device ML Kit only (requires the native APK). |
| Admin real-time updates | Migration 004 adds `admin_events` to the `supabase_realtime` publication | The admin site polls every 20 s. |

Push delivery receipts: an admin with `notifications:write` can call `POST /api/admin/push/receipts/check` to update delivery status and deactivate dead device tokens.

Live integration scripts (`backend/test_*.py`) create real data. They only run with `TRUSTTRIP_LIVE_TESTS=1` plus `TEST_ADMIN_EMAIL`/`TEST_ADMIN_PASSWORD`/`TEST_TRAVELER_USERNAME`/`TEST_TRAVELER_PASSWORD`; point them at a separate Supabase test project.
