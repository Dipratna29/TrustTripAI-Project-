# Home, Location, Weather & Dashboard module

## What it does

| Area | Behaviour |
|---|---|
| **Greeting** | "Good Morning / Afternoon / Evening, {first name}" (from the signed-in user), today's date, and the active city/country. |
| **Location card** | City, area, state and country; GPS vs "Selected manually"; GPS accuracy (± m); "Updated x min ago"; refresh button with loading state. Clear messages for: permission denied (with Settings link), GPS off, timeout, unavailable. If no geocoder can name the point, only coordinates are shown ("address unavailable"); nothing is guessed. |
| **Weather card** | Temperature, feels-like, condition and icon, humidity, wind speed and direction, precipitation (mm, plus chance of rain), UV index, sunrise/sunset, provider, and "Updated …". Marked **"May be outdated"** when it's a stale server copy, an offline phone copy, or older than 30 min. |
| **Safety card** | Unread safety and emergency alerts; nearest police station (25 km) and hospital (10 km), preferring TrustTrip-verified facilities and otherwise using real named places from OpenStreetMap (labelled as such); nearest monitored crowd zone within 5 km; severe-weather warning from real weather codes. Missing data is labelled "Couldn't load" or "None verified within …". No safety score is invented. |
| **Active SOS** | Shown only when the server has an `ACTIVE` or `ACKNOWLEDGED` incident for this user: status, incident number, time sent, and responder name and time. Tapping it opens the SOS screen. Home never sends an SOS, and the API refuses a second SOS while one is active. |
| **Notification badge** | Real unread count from `/home/summary`. Refreshed when Home is shown, every 60 s while Home is open, and whenever a push notification arrives. Hidden at 0, "99+" above 99. |
| **Shortcuts** | **Safety:** SOS, Safety Map, Women Safety, Report Issue. **Explore:** Explore Places, Local Guides, AI Assistant, Translator, Fair Prices, Offers. **My account:** My Activity, My Bookings, My Orders, Complaints, Safety Gear, Profile. Every shortcut opens an existing screen. |
| **Select Location** | Search by city, area, landmark, street, address or postcode. Suggestions while typing (400 ms debounce, earlier requests cancelled), each showing area, city, state and country. Tap a result for a map preview and address details, then **Confirm Location**: nothing is saved before that. Also: "Use my current location", recent places, clear search, and loading, empty and error states. |
| **Dashboard** | Totals and per-status counts for orders (pending / confirmed / completed / cancelled), complaints (open / in progress / resolved / rejected) and guide bookings (upcoming / pending / completed / cancelled). Each section has a status bar (drawn only when there's data), the 5 most recent items with reference IDs (ORD-, CMP-, GB-), and links to the existing screens. Also a recent-activity timeline with "Show more" and empty states with actions. |

### Location engine
- **GPS** is read only:
  - on launch, if permission was already granted;
  - when the user taps refresh or "Use my location";
  - when the app returns to the foreground and the last fix is over 15 minutes old.

  There's no continuous or background tracking (the previous 15-second foreground watch was removed). Each detection gives up after 25 s, and a cached last-known fix older than 10 minutes isn't used.
- **Permission** is never asked on launch. The Location card explains why location is needed, then asks from a button.
- **Address lookup (reverse geocoding):** the phone's geocoder first, then `/location/reverse` (Nominatim, with Photon as fallback). The old fallback that borrowed a nearby landmark's name was removed.
- **Saving:** the phone keeps a copy in AsyncStorage, and the server keeps one in `user_location_preferences` (one row per user, no history). GPS coordinates are stored rounded to about 110 m. Saves are throttled to once per 500 m or 30 min. After a reinstall the saved place is restored; on logout the phone copy is deleted.
- A manually confirmed place is kept until the user picks another or asks for GPS.

## Database: migration 006
`backend/database/migrations/006_location_preferences_and_dashboard.sql` is idempotent and additive only.
- `user_location_preferences`:
  - `user_id` is the primary key, with a foreign key to `users` and cascade delete;
  - columns: `source` (gps / manual), `latitude`, `longitude`, `accuracy_m`, `name`, `area`, `city`, `state`, `country`, `country_code`, `postcode`, `display_address`, `updated_at`;
  - range checks on coordinates and accuracy, and RLS turned on.
- Indexes for the per-user dashboard queries: `equipment_orders(user_id, created_at)`, `complaints(username, created_at)`, `guide_bookings(username, created_at)`, `sos_incidents(user_id, created_at)`, plus unread `notifications(user_id)`.

## API endpoints (all require a signed-in session)

| Endpoint | Purpose |
|---|---|
| `GET /location/search?q=&lat=&lon=&limit=` | Place search. Photon first, Nominatim fallback. 24 h cache; 60 requests/min per user. |
| `GET /location/reverse?lat=&lon=` | Address breakdown. Nominatim (≤ 1 request/s) first, Photon fallback. 24 h cache in ~11 m cells; 30 requests/min per user. |
| `GET/PUT/DELETE /location/preference` | Saved location (validated; per user). |
| `GET /location/nearby?lat=&lon=&types=police,hospital&radius_km=` | Real nearby **police stations** (25 km) and **hospitals** (10 km) from OpenStreetMap: name, address, distance, phone when mapped. Photon tag search first (~1–2 s), Overpass fallback. Unnamed features are dropped. 24 h cache per ~1 km cell; 20 requests/min per user. Results are marked `source: "openstreetmap"`, `is_verified: false`. |
| `GET /home/summary` | Unread count, active SOS, unread safety alerts. Retried once when the database drops an idle connection. |
| `GET /dashboard/summary?activity_offset=&activity_limit=` | Counts, recent items and a paginated activity timeline. |
| `GET /weather?lat=&lon=` (updated) | Adds `wind_direction`, `precipitation_mm`, `precipitation_probability`, `uv_index`, `uv_index_max`, `sunrise`, `sunset`, `fetched_at` and `stale`. |
| `POST /sos/trigger` (updated) | Returns `200 already_active` instead of creating a duplicate incident. |
| `POST /crowd/location-update` (updated) | Now **requires sign-in**. The position is attributed to the session user; a `user_id` sent in the body is ignored. |

Every dashboard and home query filters by the session's user id or username, never by a request parameter.

## External services (no API keys)

| Service | Used for | Notes |
|---|---|---|
| Open-Meteo | Weather (primary) | 10-min server cache per ~1 km cell; stale copy kept up to 6 h |
| MET Norway Locationforecast | Weather (fallback) | Requires an identifying User-Agent (set); has no feels-like or UV data, so those are shown as "—" |
| Photon (komoot) | Search as you type | OpenStreetMap data |
| Nominatim | Reverse geocoding, search fallback | Usage policy honoured: ≤ 1 request/s, identifying User-Agent, results cached |
| Esri World Imagery + World Street Map | Maps (satellite by default, **Satellite / Map** toggle) | Key-less. CARTO, used before, now returns "API KEY REQUIRED" tiles. |
| Photon / Overpass (OpenStreetMap) | Nearby police stations and hospitals | Shown as "From OpenStreetMap", separate from TrustTrip-verified facilities |

Optional environment variables, all with defaults: `WEATHER_API_URL`, `PHOTON_URL`, `NOMINATIM_URL`, `GEOCODER_USER_AGENT`. For heavy production traffic, point `PHOTON_URL` and `NOMINATIM_URL` at your own or a paid instance.

## Tests

| Suite | Result |
|---|---|
| Backend `pytest tests` | **184 passed**. New: 22 cases in `test_location_home_dashboard.py`, covering search, fallback, cache, validation, reverse geocoding, saved location (rounding, validation, isolation), weather fields, MET fallback, stale serving, dashboard counts and isolation, pagination, empty user, home summary, duplicate SOS, and crowd endpoint auth. Plus 3 migration cases on PostgreSQL 18. |
| App `npx jest` / `tsc` | **32 passed**, typecheck clean. New: 5 cases (device geocoder, server fallback, no invented place, search mapping, short or failed search). |
| Live providers | Photon "Shaniwar Wada" → Pune, Maharashtra, India. Nominatim reverse for Ichalkaranji → city, state, country, postcode. Open-Meteo returns UV and sunrise/sunset; MET Norway responds. |
| Live data check | Dashboard counts compared with raw database queries for the 3 most active users: **all match**. |

### Safety points and maps
- **Women Safety → Nearby** merges admin-verified facilities with real OpenStreetMap police stations and hospitals. An OpenStreetMap point within 150 m of a verified one of the same kind is treated as a duplicate.
- It shows a satellite map of all the points and your position, with badges ("Verified by TrustTrip" / "From OpenStreetMap"), distance, address, and call or directions buttons.
- Only a ~1 km rounded position is sent to the server; exact distances are computed on the phone.

## Known limitations
- **OpenStreetMap data varies:** coverage depends on the area (near Korochi: 12 police stations within 25 km, 15 hospitals within 10 km). Phone numbers appear only when mapped.
- **No booking time:** guide bookings store a date only, so the booking time shows as not recorded. "Upcoming" means booked for today or later.
- **No order or complaint detail screens:** "view" opens the existing My Orders / My Complaints lists.
- **Free public services:** Photon and Nominatim are free and fair-use. For high traffic, set `PHOTON_URL` / `NOMINATIM_URL` to your own or a paid instance.
- **Fewer fields from the fallback:** MET Norway (weather fallback) has no feels-like, UV or sunrise data, so those show as "—" when Open-Meteo is down.
