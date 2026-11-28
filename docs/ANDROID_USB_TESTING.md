# Testing TrustTrip on an Android phone over USB

TrustTrip is Android-only (`app.json` → `"platforms": ["android"]`). Test every feature on a real phone over USB first, then build the next release.

> Both the local backend (`backend/.env`) and the live Render API use the **live Supabase database**. Use test accounts with names like `test_usb_01`, and delete test orders, complaints and SOS incidents from the admin panel afterwards.

## 1. One-time phone setup

1. Phone **Settings → About phone** → tap **Build number** 7 times (this turns on Developer options).
2. **Settings → System → Developer options** → turn on **USB debugging**. On Xiaomi/Redmi/POCO phones, also turn on **Install via USB** and **USB debugging (Security settings)**.
3. Connect the phone with a data USB cable and set the USB mode to **File transfer**.
4. Accept the **Allow USB debugging?** prompt on the phone (tick "Always allow").
5. On the laptop:

```powershell
adb devices
```

The phone should appear with the word `device`. If it says `unauthorized`, re-accept the prompt on the phone.

## 2. Each testing session

Use three terminals.

**Terminal 1: backend (optional, only to test backend changes before deploying)**

```powershell
cd E:\CAPSTONE\TrustTrip\backend; .\venv\Scripts\activate; python app.py
```

**Terminal 2: connect the phone's ports to the laptop**

```powershell
adb reverse tcp:8081 tcp:8081; adb reverse tcp:5000 tcp:5000
```

Run this again every time you unplug the cable.

> **If the app shows "timeout" (seen on the Redmi 13C, where `adb reverse` connects but no data comes back):** connect the laptop to the phone's hotspot (or put both on the same Wi-Fi) and use the laptop's IP instead of the USB tunnel:
> 1. `ipconfig` → note the Wi-Fi IPv4 address, e.g. `10.63.168.109`.
> 2. In `frontend/.env` set `API_BASE_URL=http://10.63.168.109:5000` and restart Metro.
> 3. In the TrustTrip Dev launcher choose **Enter URL manually** → `http://10.63.168.109:8081`.
> If Windows Firewall asks about Node.js or Python, allow **Private networks**. The IP changes when the hotspot reconnects, so check it again each session.

**Terminal 3: Metro (the JS bundler; code changes reload on the phone instantly)**

```powershell
cd E:\CAPSTONE\TrustTrip\frontend; npx expo start --dev-client
```

- To test against the **local** backend: keep `frontend/.env` as `API_BASE_URL=http://127.0.0.1:5000` and run Terminal 1.
- To test against the **live** Render API: change `frontend/.env` to `API_BASE_URL=https://trusttrip-api-r5vu.onrender.com` and restart Metro. Skip Terminal 1.

**Install the debug app** (only needed when native code or `app.json` changes):

```powershell
cd E:\CAPSTONE\TrustTrip\frontend; npx expo run:android --device
```

Alternatively, install the already-built APK:

```powershell
adb install -r E:\CAPSTONE\TrustTrip\frontend\android\app\build\outputs\apk\debug\app-debug.apk
```

**Useful while testing**

- Shake the phone (or run `adb shell input keyevent 82`) to open the dev menu (Reload, Performance monitor).
- Watch crash logs:

```powershell
adb logcat *:E ReactNativeJS:V
```

- Take a screenshot for bug reports:

```powershell
adb exec-out screencap -p > bug.png
```

## 3. Feature checklist

Mark each row ✅ / ❌ and note the bug. Also check what the admin panel shows for the rows marked *(admin)*.

### Accounts
| # | Test | Expected | Result |
|---|---|---|---|
| A1 | Register a new user | Account created, lands on Home *(admin: "new user" event)* | |
| A2 | Log out, log in again | Works; wrong password shows a clear error | |
| A3 | Forgot password | Request shows the generic message; SMS arrives only if Twilio is configured | |
| A4 | Kill and reopen the app | Still logged in | |
| A5 | Profile: change details and photo (camera + gallery) | Saved, photo shows after reopening | |

### Home and location
| # | Test | Expected | Result |
|---|---|---|---|
| H1 | First launch location permission: Allow / Deny | Allow → real city; Deny → fallback card, no crash | |
| H2 | Live weather on Home | Real temperature for your city | |
| H3 | Select location manually | Home updates to the chosen place | |
| H4 | Dashboard | Loads without errors | |

### Safety
| # | Test | Expected | Result |
|---|---|---|---|
| S1 | SOS trigger | Incident created with GPS location *(admin: SOS banner + event)* | |
| S2 | SOS status / detail / cancel | Status updates; cancel works | |
| S3 | SOS with mobile data off | Clear message to call 112, no crash | |
| S4 | Women Safety list → detail | Real facilities with distance | |
| S5 | Crowd screen, map, location detail, history | Map tiles load; data shows | |

### Shopping and payments
| # | Test | Expected | Result |
|---|---|---|---|
| P1 | Equipment list → details | Images, prices, stock | |
| P2 | Order with Cash on Delivery | Order saved with address/phone *(admin: order event, stock drops)* | |
| P3 | Razorpay test payment (card `4111 1111 1111 1111`, any future date, any CVV) | Payment Success screen *(admin: payment shows)* | |
| P4 | Razorpay: cancel the payment sheet | Failure handled, no stuck order | |
| P5 | My Orders | Shows P2/P3 with correct status; admin status change shows here | |
| P6 | Price Check, Offers | Load real data / honest empty state | |

### Help and communication
| # | Test | Expected | Result |
|---|---|---|---|
| C1 | Submit a complaint | Saved *(admin: complaint event)* | |
| C2 | My Complaints | Shows C1; admin reply/status visible | |
| C3 | Guide screen | Guides list and booking/contact | |
| C4 | AI ChatBot | Replies within a few seconds | |
| C5 | Notifications: list, mark read, mark all read, delete | Badge count updates | |
| C6 | Push notification (app in background) | Arrives only if Firebase is configured, see §4 | |

### Translation
| # | Test | Expected | Result |
|---|---|---|---|
| T1 | Text translation (e.g. English → Hindi/Marathi) | Correct translation | |
| T2 | Speak the translation | Audio plays | |
| T3 | Voice input (microphone) | Speech turns into text | |
| T4 | Visual translation: camera photo of a sign | Text detected (on-device ML Kit) and translated | |
| T5 | Visual translation from gallery | Same as T4 | |

### General
| # | Test | Expected | Result |
|---|---|---|---|
| G1 | Dark mode / light mode | Readable in both | |
| G2 | Airplane mode on any screen | Error/retry state, no crash | |
| G3 | Back button on every screen | Goes back, never exits unexpectedly | |
| G4 | Small phone / large font (Settings → Display → Font size) | Nothing cut off | |

## 4. Known limits of a local debug build

- **Push notifications** need `frontend/google-services.json` (from Firebase, never committed). Without it, C6 fails with "Default FirebaseApp is not initialized". That's expected. In-app notifications (C5) still work.
- The debug app shows a dev-client launcher and is slower than release. Check performance on the final preview APK (§5).

## 5. After all tests pass: release the next version

1. Fix bugs found above, retest those rows, commit, and push to GitHub.
2. Bump the version in `frontend/app.json`: `version` `1.1.0` → `1.2.0` and `android.versionCode` `2` → `3`. The `versionCode` must always increase, or Android refuses to install the update over the old app.
3. Build an installable APK on EAS (points at the live API):

```powershell
cd E:\CAPSTONE\TrustTrip\frontend; eas build -p android --profile preview
```

4. Install that APK on the phone and quickly retest the critical rows: A1–A2, S1, P2–P3, T1, T4.
5. Share the APK link with users, or build the Play Store bundle:

```powershell
eas build -p android --profile production
```
