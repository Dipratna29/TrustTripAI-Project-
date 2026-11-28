# Authentication, Account & Profile module

Covers registration, login/logout, 30-day sessions, SMS password recovery, phone verification,
change password, profile editing and profile photos for the TrustTrip Android app.

## Architecture

| Layer | Technology | Where |
|---|---|---|
| App | React Native 0.76 / Expo SDK 52, TypeScript | `frontend/src` |
| API | Flask 3, gunicorn on Render | `backend/` |
| Database | Supabase Postgres (accessed with the service-role key via PostgREST) | migrations in `backend/database/migrations` |
| Photo storage | Supabase Storage, public bucket `avatars` | `backend/services/profile_service.py` |
| SMS | Twilio REST API | `backend/services/sms_service.py` |

Travelers authenticate only through this API (custom `users` table). Supabase Auth is used only by the admin panel.

### Sessions
- `/login` and `/register` return a random 256-bit token (`tt_…`). The server stores only its SHA-256 hash in `user_sessions`.
- Sessions last at most **30 days** from sign-in. Every request is checked against the table (cached 15 s per worker), so logout, "sign out everywhere", password change/reset and admin suspension take effect immediately.
- The app keeps the token in **expo-secure-store** (Android Keystore). The non-secret profile cache stays in AsyncStorage for offline display.
- Cookies are not used: the client is a native app (no browser, so no CSRF surface for bearer tokens).

### Passwords
- **Argon2id** (`argon2-cffi`). Older Werkzeug scrypt/pbkdf2 hashes and one legacy plaintext row are still accepted and upgraded to Argon2id at the next successful login (disable with `PASSWORD_HASH_UPGRADE=false`).
- Policy (API + app): 8–128 chars, lowercase, uppercase, number, special character, no leading/trailing space, must not contain the username, not a common password.
- Brute force: 5 wrong passwords lock the account for 15 minutes. Unknown usernames are locked out identically (no user enumeration). There's also a 30 attempts / 15 min limit per IP. Unknown usernames spend the same Argon2 time as wrong passwords.

### One-time codes (password reset, phone verification)
6 random digits, stored as HMAC-SHA256 keyed with `SECRET_KEY`. Each code:
- is valid for **5 minutes** and works once; only the newest code is valid;
- allows **5 wrong attempts**;
- can be resent after a **60-second** cooldown, with at most 5 codes per hour per account.

Password reset flow: `request(phone)` → SMS → `verify(phone, code)` → short-lived signed `reset_token` (10 min) → `complete(reset_token, new password)` → every session revoked. The reset token is bound to the current password hash, so it works only once.

Responses never reveal whether a phone number has an account, with one exception: when Twilio itself fails while sending to an existing account, the API answers 502 instead of pretending the SMS was sent.

### Profile photos
Accepts JPG/PNG/WebP up to 5 MB.
- The type is detected from the file bytes, not the declared MIME type, and the image is decoded with Pillow. There's a 40-megapixel guard against decompression bombs.
- The image is auto-rotated, resized to at most 1024 px, and re-encoded as JPEG **without metadata** (EXIF GPS is removed).
- It's stored at `avatars/<user_id>/<uuid>.jpg`; the URL and path are saved on the user.
- When a photo is replaced or removed, the old object is deleted. If the database update fails, the new object is cleaned up.
- The app crops to a square with the system cropper, shows a preview, compresses on the phone, and uploads as multipart with a progress bar.

## Database migration 005

`backend/database/migrations/005_auth_sessions_and_profile.sql` is idempotent and additive only. It:
- adds `users.email`, `phone_verified_at`, `password_changed_at`, `failed_login_count`, `locked_until` and `profile_photo_path`;
- adds unique indexes on `lower(username)`, `lower(email)` and verified phone numbers;
- creates the `user_sessions` table;
- adds `purpose` and `target_phone` to `password_reset_codes`, plus a foreign key to `users`;
- turns on **RLS on `users` and `user_sessions`**;
- adds a `purge_old_sessions()` helper function.

Applied to the live Supabase project on 2026-11-28. Tested on PostgreSQL 18 by `backend/tests/test_auth_migration_sql.py`, including idempotency and legacy duplicate phones.

## API endpoints

| Method & path | Auth | Purpose |
|---|---|---|
| `POST /register` | – | Create the account and sign in (`username, name, email, country_code, phone_number, password, confirm_password`) |
| `POST /login` | – | Username **or email** + password → `token`, `expires_at`, `user` |
| `GET /auth/session` | ✔ | Restore the session on app start (401 expired, 403 blocked) |
| `POST /auth/logout` | ✔ | Revoke this session |
| `POST /auth/logout-all` | ✔ | Revoke every session of the user |
| `POST /auth/password/change` | ✔ | `current_password, new_password, confirm_password`; signs out the user's other devices |
| `POST /auth/password-reset/request` | – | `phone` (E.164); returns `resend_after`, `expires_in` |
| `POST /auth/password-reset/verify` | – | `phone, code` → `reset_token` |
| `POST /auth/password-reset/complete` | – | `reset_token, new_password, confirm_password` |
| `POST /auth/password-reset/confirm` | – | One-step reset kept for app 1.1.0 |
| `POST /auth/phone/verify/request` | ✔ | Send a code to the account's number |
| `POST /auth/phone/verify/confirm` | ✔ | `code` → number verified |
| `GET /profile/me` | ✔ | Public profile (allow-listed fields) |
| `PATCH /profile/me` | ✔ | Update `name, nationality, address, emergency_contact`; `email` / `country_code+phone_number` need `current_password`. Username is read-only. |
| `POST /profile/me/photo` | ✔ | Multipart field `photo` (or legacy JSON `image_base64`) |
| `DELETE /profile/me/photo` | ✔ | Remove the photo |
| `GET/PUT /profile/<username>`, `POST/DELETE /profile/<username>/photo` | ✔ own only | Kept for app 1.1.0 |

Error shape: `{"success": false, "error": "<code>", "message": "...", "errors": {"field": "..."}}`. 429 responses include `retry_after` and a `Retry-After` header.

## Environment variables (backend)

| Variable | Required | Notes |
|---|---|---|
| `SECRET_KEY` | yes | ≥ 32 random chars; also keys OTP hashes and reset tokens. Keep it stable. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | yes | Backend only, never in the app |
| `ENVIRONMENT` | yes | `production` on Render, `development` locally |
| `SMS_MODE` | – | `auto` (default: Twilio if configured), `twilio`, or `simulate` (dev only, refused in production) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | for SMS | |
| `TWILIO_PHONE_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID` | for SMS | E.164 sender, or a Messaging Service (recommended for India DLT) |
| `SMS_DEV_LOG_CODES` | – | `true` writes simulated SMS (including codes) to the log. **Only honoured when `ENVIRONMENT=development`.** |
| `PASSWORD_HASH_UPGRADE` | – | `false` keeps scrypt hashes untouched (use locally while an older API shares the database) |

## Twilio setup
1. Create a Twilio account and buy or verify a sender number. For Indian numbers, register a DLT entity and template, or use a Messaging Service approved for India.
2. On Render → `trusttrip-api` → **Environment**, set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` (or `TWILIO_MESSAGING_SERVICE_SID`). Keep `SMS_MODE=auto`.
3. On a Twilio trial account, add each test phone under *Verified Caller IDs*.

Without Twilio, password reset and phone verification answer **503 "SMS service is not configured"**. Delivery failures raise an "SMS delivery failing" alert in the admin Notification Center.

## Storage setup
The `avatars` bucket was created by migration 003 (public read). The API creates it if missing. Nothing else is needed; the API writes with the service-role key.

## Tests

| Suite | Result |
|---|---|
| Backend unit/API tests: `cd backend; venv\Scripts\python -m pytest tests` | **158 passed** (61 new auth/profile cases + 9 migration cases on PostgreSQL 18) |
| App: `cd frontend; npx tsc --noEmit; npx jest` | typecheck clean, **27 passed** (7 new validation cases) |
| Live end-to-end against the local API, the live database and live storage | **37/37 passed** (registration, duplicates, weak password, session restore, generic login errors, profile update, email change re-auth, cross-user 403, photo upload/EXIF strip/replace/delete/GIF rejection, logout, reset request/cooldown/verify/complete, single-use code and token, old session revoked, change password, phone verification, logout-all) |

The migration tests need a disposable PostgreSQL: `initdb` + `pg_ctl -o "-p 54329"`, or set `TEST_PG_DSN`. Without one they're skipped.

## Running locally
```powershell
cd E:\CAPSTONE\TrustTrip\backend; .\venv\Scripts\python.exe -m pip install -r requirements.txt; .\venv\Scripts\python.exe app.py
```
```powershell
cd E:\CAPSTONE\TrustTrip\frontend; npm install; $env:APP_VARIANT = 'development'; npx expo start --dev-client
```
See `docs/ANDROID_USB_TESTING.md` for building and installing the "TrustTrip Dev" app on a phone.

## Deployment notes
- Deploy the API (push to `main` → Render) **together with** the new APK (`eas build -p android --profile preview`, versionCode 3).
- After deploying:
  - Users of app 1.1.0 are asked to sign in once (old signed tokens are no longer accepted). Login, profile and photo keep working in 1.1.0.
  - Registration in 1.1.0 fails, because it doesn't collect an email.
- Remove `PASSWORD_HASH_UPGRADE=false` (or never set it) on Render.

## Known limitations
- **No email verification:** there's no email provider in the stack. An email change requires the current password instead.
- **Username can't be changed:** complaints, bookings and other tables reference it as text.
- **Shared legacy phone number:** two existing accounts share one number. Password reset refuses that number until an admin fixes one of the accounts.
- **Limits are per worker:** in-process rate limits and the session cache apply per gunicorn worker. The security-critical limits (account lockout, OTP attempts, hourly code cap) are enforced in the database.
- **Lint:** `npx expo lint` fails on a pre-existing config issue (`eslint-config-expo/flat` is missing).
