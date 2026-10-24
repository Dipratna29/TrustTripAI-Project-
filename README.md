# TrustTrip AI 🛡️✈️

**A travel-safety companion for tourists in India.** TrustTrip combines a React Native mobile app, a Flask REST API and a React admin console to keep travelers safe and informed: one-tap SOS with live GPS, live crowd levels, an AI travel assistant, fair-price checks, verified guides, women-safety facilities, visual and voice translation, and a safety-equipment store with Razorpay or Cash on Delivery.

![Expo](https://img.shields.io/badge/Expo-52-000020?logo=expo)
![React Native](https://img.shields.io/badge/React%20Native-0.76-61DAFB?logo=react)
![Flask](https://img.shields.io/badge/Flask-3.1-000000?logo=flask)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python)
![Supabase](https://img.shields.io/badge/Supabase-Postgres-3ECF8E?logo=supabase)
![Vite](https://img.shields.io/badge/Admin-React%20%2B%20Vite-646CFF?logo=vite)
![Version](https://img.shields.io/badge/app-v1.1.0-blue)

---

## Table of contents

- [Features](#features)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Repository structure](#repository-structure)
- [Getting started (local)](#getting-started-local)
- [Environment variables](#environment-variables)
- [API overview](#api-overview)
- [Admin roles & permissions](#admin-roles--permissions)
- [Testing](#testing)
- [Deployment](#deployment)
- [Security notes](#security-notes)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)

---

## Features

### 📱 Traveler app (`frontend/`)

| Feature | What it does |
| --- | --- |
| **SOS emergency** | One tap sends a distress alert with live GPS coordinates to the backend (`sos_incidents`), shows status updates, and offers to call **112** if the server can't be reached. |
| **Crowd monitor** | Live crowd density per location, with a Leaflet / OpenStreetMap map, location detail and history. |
| **AI travel assistant** | Chatbot powered by **Groq** (Llama 3.3 70B with model fallback), with travel-safety expertise and context drawn from live app data. |
| **Translator** | Text, **voice** (speech-to-text) and **visual** translation: photograph a sign or menu → on-device ML Kit OCR (OCR.space cloud fallback) → edit → translate → read aloud. Providers fall back Google → MyMemory → Groq. |
| **Fair price check** | Reference prices for common goods and services to avoid overcharging. |
| **Verified guides** | Browse, book, cancel and rate local guides. |
| **Women safety** | Nearby verified facilities (police, hospitals, help centres) with distance computed on the phone and verified/stale labels. |
| **Safety equipment store** | Buy safety gear with **Razorpay** checkout or **Cash on Delivery**; track orders. |
| **Complaints** | File complaints and follow their status. |
| **Live weather & offers** | Current weather from Open-Meteo (MET Norway fallback) and currently valid published offers. |
| **Notifications** | In-app notification inbox plus Expo push notifications. |
| **Account** | Register/login with signed session tokens, profile photo, SMS-code password reset, language selection, light/dark theme. |

### 🖥️ Admin console (`admin/`)

Dashboard with stats and charts · user management · **inventory** (stock in/out, low-stock alerts, history) · orders & payments (reconcile, refund, status changes that restock on cancel) · **SOS incident handling** · complaints · guides · facilities · offers · price list · push notifications to users · real-time **Notification Center** (Supabase Realtime, 20 s polling fallback) · admin accounts with role-based access · audit logs · settings · CSV export · light/dark mode.

---

## Architecture

```
┌────────────────────────┐        HTTPS / JSON         ┌──────────────────────────┐
│  Mobile app (Expo RN)  │ ──────────────────────────▶ │                          │
│  Android / iOS / Web   │   signed session token      │   Flask REST API         │
└────────────────────────┘                             │   (backend/, gunicorn)   │
                                                       │                          │
┌────────────────────────┐        HTTPS / JSON         │  Groq · Razorpay · Expo  │
│  Admin console         │ ──────────────────────────▶ │  Push · Twilio · OCR ·   │
│  (React + Vite)        │   Supabase admin JWT        │  Open-Meteo · MyMemory   │
└──────────┬─────────────┘                             └────────────┬─────────────┘
           │  Realtime (admin_events)                               │ service_role
           └───────────────────────────▶  ┌──────────────────────┐ ◀┘
                                          │  Supabase            │
                                          │  Postgres · Auth ·   │
                                          │  Storage (avatars)   │
                                          └──────────────────────┘
```

- The **mobile app** talks only to the Flask API. Maps render through Leaflet in a WebView, so no Google Maps key is needed.
- The **admin console** signs in with Supabase Auth, then calls `/api/admin/*` with that JWT. The API checks the user against the `admin_users` table and enforces per-role permissions.
- The **backend** is the only component holding the Supabase `service_role` key and third-party secrets.

---

## Tech stack

| Layer | Technologies |
| --- | --- |
| Mobile | Expo SDK 52, React Native 0.76 (new architecture), TypeScript, React Navigation 7, Axios, expo-location, expo-notifications, expo-speech / expo-speech-recognition, ML Kit text recognition, react-native-webview (Leaflet), react-native-razorpay |
| Backend | Python 3.12, Flask 3.1, flask-cors, gunicorn, supabase-py, Groq SDK, Razorpay SDK, deep-translator, itsdangerous (session tokens) |
| Admin | React 18, Vite 6, TypeScript, Tailwind CSS, React Router 6, Recharts, lucide-react, supabase-js |
| Data | Supabase (PostgreSQL, Auth, Storage, Realtime), SQL migrations with triggers and RLS |
| Hosting | Render (API), Vercel / Netlify (admin), Expo EAS Build (Android APK / AAB) |

---

## Repository structure

```
TrustTripAI-Project-/
├── frontend/                 # Expo / React Native traveler app
│   ├── App.tsx
│   ├── app.json · app.config.js · eas.json
│   └── src/
│       ├── screens/          # Home, SOS, Crowd, Equipment, Guide, PriceCheck, women/, complaints/, ...
│       ├── components/       # common UI, map (Leaflet), translate (visual/voice)
│       ├── services/         # API, location, OCR, translation, payments, push
│       ├── context/          # Auth & Location providers
│       ├── navigation/       # AppNavigator (stack)
│       ├── config/           # API base URL, constants
│       └── theme/            # colors, typography, spacing
├── backend/                  # Flask REST API
│   ├── app.py                # app setup, blueprints, /health
│   ├── config.py
│   ├── routes/               # one blueprint per feature (auth, sos, crowd, payment, admin, ...)
│   ├── services/             # business logic & third-party integrations
│   ├── database/             # Supabase client, schemas, migrations/
│   ├── tests/                # unit tests (fake Supabase, mocked providers)
│   ├── create_admin.py       # CLI to provision an admin account
│   └── requirements.txt
├── admin/                    # React + Vite admin console
│   └── src/ (pages/, components/, context/, lib/, utils/)
├── docs/VERIFICATION_REPORT.md
├── DEPLOYMENT.md             # free-tier deployment guide
└── render.yaml               # Render blueprint for the API
```

---

## Getting started (local)

### Prerequisites

- Node.js 18+ and npm
- Python 3.12
- A free [Supabase](https://supabase.com) project
- Android Studio emulator or a physical Android device. A **development build** is required: Expo Go can't load the native modules (ML Kit, Razorpay, speech recognition).

### 1. Database (Supabase)

In the Supabase **SQL Editor**, run these files in order (the migrations are idempotent):

```
backend/database/supabase_schema.sql
backend/database/admin_schema.sql
backend/database/migrations/001_admin_tables.sql
backend/database/migrations/002_razorpay_payment_integration.sql
backend/database/migrations/003_cod_and_profile_photo.sql
backend/database/migrations/004_admin_events_and_password_reset.sql
```

### 2. Backend API

```bash
cd backend
python -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env              # fill in SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SECRET_KEY, GROQ_API_KEY, ...
python app.py                     # http://localhost:5000
```

Check it: `curl http://localhost:5000/health` → `{"status": "ok", ...}`

Create your first admin account:

```bash
python create_admin.py you@example.com "a-strong-password" "Your Name" SUPER_ADMIN
```

### 3. Admin console

```bash
cd admin
npm install
cp .env.example .env              # VITE_BACKEND_URL=http://localhost:5000, VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY
npm run dev                       # http://localhost:3000
```

### 4. Mobile app

```bash
cd frontend
npm install
npx expo run:android              # builds and installs the dev client
# afterwards, just: npx expo start
```

The `development` EAS profile points the app at `http://10.0.2.2:5000` (your computer, as seen from the Android emulator). On a physical device, set `API_BASE_URL` to your computer's LAN IP. Release builds refuse plain HTTP and require an `https://` API URL.

---

## Environment variables

### Backend (`backend/.env`)

| Variable | Required | Purpose |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | ✅ | Database access (server only; never ship to clients) |
| `SECRET_KEY` | ✅ | Signs mobile session tokens; keep it stable |
| `GROQ_API_KEY`, `GROQ_MODEL` | Recommended | AI assistant and translation fallback |
| `RAZORPAY_MODE`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Optional | Online payments (Cash on Delivery works without them) |
| `CORS_ORIGINS` | Production | Comma-separated admin console origins |
| `EXPO_ACCESS_TOKEN` | Optional | Only if Expo "enhanced push security" is on |
| `SMS_MODE`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` / `TWILIO_MESSAGING_SERVICE_SID` | Optional | Password-reset and welcome SMS (`SMS_MODE=simulate` for dev) |
| `OCR_SPACE_API_KEY` | Optional | Cloud OCR fallback for visual translation |
| `MYMEMORY_EMAIL` | Optional | Higher MyMemory translation quota |
| `ENVIRONMENT`, `DEBUG`, `PORT`, `TRUST_PROXY`, `REQUIRE_HTTPS_PAYMENTS`, `LOG_LEVEL`, `WEATHER_API_URL` | — | Runtime settings |

### Admin (`admin/.env`)

`VITE_BACKEND_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (the public anon key, never the service role key).

### Mobile (`frontend/.env` or `eas.json` → `env`)

`API_BASE_URL`, `RAZORPAY_KEY_ID` (public key ID only), `APP_NAME`, `APP_VERSION`, `REQUEST_TIMEOUT`.

---

## API overview

Production base URL: `https://trusttrip-api-r5vu.onrender.com`

| Area | Endpoints |
| --- | --- |
| Health | `GET /`, `GET /health` |
| Auth | `POST /register`, `POST /login`, `POST /auth/password-reset/request`, `POST /auth/password-reset/confirm` |
| Profile | `GET/PUT /profile/<username>`, `POST/DELETE /profile/<username>/photo` |
| SOS | `POST /sos/trigger`, `GET /sos/status/<id>`, `POST /sos/cancel` |
| Crowd | `GET /crowd/locations`, `POST /crowd/location-update`, `GET /crowd/history/<location_id>`, `GET/PUT /crowd/settings` |
| AI | `POST /api/ai/chat`, `POST /api/ai/clear`, `GET /api/ai/status`, `POST /chatbot/message` |
| Translation | `POST /translate`, `POST /ocr` |
| Guides | `GET /guides`, `POST /select-guide`, `POST /cancel-booking`, `POST /rate-guide` |
| Equipment & orders | `GET /equipment`, `GET /equipment/<id>`, `GET /prices`, `POST /orders/cod`, `GET /user-orders/<user_id>` |
| Payments | `POST /api/payments/create-order`, `POST /api/payments/verify`, `POST /api/payments/failure`, `GET /api/payments/status/<order_id>`, `POST /api/payments/razorpay/webhook` |
| Complaints | `POST /complaints`, `GET /complaints/user/<username>` |
| Public info | `GET /weather?lat&lon`, `GET /facilities`, `GET /offers` |
| Notifications & devices | `GET /api/notifications`, `PATCH /api/notifications/<id>/read`, `POST /api/notifications/read-all`, `GET /api/notifications/unread-count`, `POST /device` |
| Admin | `/api/admin/*`: auth, stats, users, inventory, orders, payments, SOS, complaints, guides, facilities, offers, pricing, notifications, events, admins, audit logs, settings, system health |

See [`backend/README.md`](backend/README.md) for the Razorpay payment flow in detail.

---

## Admin roles & permissions

| Role | Access |
| --- | --- |
| `SUPER_ADMIN` | Everything, including managing other admins |
| `ADMIN` | Users, inventory, complaints, SOS, notifications, guides, facilities, offers, pricing, payments (read), audit logs, settings |
| `MODERATOR` | Read users; manage complaints; read guides, facilities, offers, pricing |
| `INVENTORY_MANAGER` | Inventory and pricing |
| `SUPPORT_MANAGER` | Users (read), complaints, SOS, notifications; can view traveler locations |

Permissions are enforced by the API and mirrored in the UI (`admin/src/utils/permissions.ts`).

---

## Testing

```bash
# Backend unit tests (no network: fake Supabase and mocked providers)
cd backend
pip install -r requirements-dev.txt
python -m unittest discover -s tests

# Mobile unit tests, type check and lint
cd frontend
npm test
npm run typecheck
npm run lint

# Admin build check
cd admin && npm run build
```

The `test_*.py` scripts in the `backend/` root are **live integration tests** that write real data. They only run with `TRUSTTRIP_LIVE_TESTS=1` and the `TEST_ADMIN_*` / `TEST_TRAVELER_*` credentials set, so point them at a separate Supabase test project.

The latest feature-by-feature verification results are in [`docs/VERIFICATION_REPORT.md`](docs/VERIFICATION_REPORT.md).

---

## Deployment

Everything runs on free tiers. The full step-by-step guide is in **[DEPLOYMENT.md](DEPLOYMENT.md)**. In short:

| Part | Host | How |
| --- | --- | --- |
| Database / auth / storage | Supabase | Run the SQL files above |
| API | Render | **New → Blueprint** using `render.yaml`, then fill in the secrets |
| Admin console | Vercel or Netlify | Root directory `admin`, preset Vite, set the `VITE_*` variables |
| Android app | Expo EAS | `eas build -p android --profile preview` (APK) or `--profile production` (AAB) |

> The free Render instance sleeps after ~15 minutes idle, so the first request can take 30–50 s. Open `/health` shortly before a demo.

Optional integrations (Firebase/FCM for push, Twilio for SMS, OCR.space) are covered in DEPLOYMENT.md §6.

---

## Security notes

- Only the backend holds the Supabase `service_role` key, the Razorpay secret and other third-party secrets.
- Mobile requests use signed session tokens (30-day expiry); protected routes check ownership so users can only read or change their own data.
- Admin API access requires a Supabase JWT **and** a matching `admin_users` row, plus per-role permissions.
- Razorpay payments are verified by signature server-side, and webhooks are verified against the raw request body.
- Rate limits protect password reset and OCR; request bodies are capped at 5 MB.
- **Before going public:** rotate any credentials that were ever committed to git history (see DEPLOYMENT.md §5 and the verification report), keep `RAZORPAY_MODE=test` until Razorpay KYC is complete, and restrict `CORS_ORIGINS` to your admin URL.

---

## Known limitations

- Remote push notifications need a Firebase `google-services.json` and an FCM V1 key in EAS before devices receive them.
- SMS password reset needs Twilio credentials (and DLT registration for Indian numbers).
- On-device OCR and voice input need a native build and still need wider device testing.
- iOS is configured but not yet built or distributed.

---

## Contributing

1. Fork the repo and create a branch: `git checkout -b feature/your-feature`
2. Run the tests above before committing.
3. Never commit `.env` files or real keys.
4. Open a pull request describing the change and how you tested it.

---

<p align="center">Made with ❤️ for safer travel in India</p>
