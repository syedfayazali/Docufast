# DF Rider and DF Shop — Android apps

One Android Studio project makes two Play Store apps:

| App | Package (never changes) | Opens | Extra |
|---|---|---|---|
| DF Rider | `in.docufast.rider` | `/rider` | Sends location with the screen off while on duty or carrying; rings for new offers |
| DF Shop | `in.docufast.partner` | `/admin` | Prints orders on the shop's Wi-Fi printer (phone printing); rings for new orders |

Both apps show the website inside, so most changes need only a website deploy, not a new app.

## Build

1. Install Android Studio (latest). Open the `android-apps` folder. Let it finish "Gradle sync".
2. **Build > Select Build Variant** → `riderRelease` or `shopRelease`.
3. **Build > Generate Signed App Bundle / APK > Android App Bundle**.
   - Make a new upload key the first time (one key for both apps is fine). Keep the `.jks` file and its passwords safe and private. Never send them to anyone, including Claude.
4. The `.aab` file is in `app/<flavor>/release/`.

To try on your own phone first: pick `riderDebug` / `shopDebug`, plug in the phone with USB debugging on, press Run.

## Play Console (each app separately)

1. Create the app: name **DF Rider** or **DF Shop**, free, app.
2. **Testing > Internal testing**: upload the `.aab`, add your own email as tester. Internal tests have no review; install from the link in minutes.
3. New personal developer accounts must run a **closed test with 12+ testers for 14 days** before the app can go to Production.
4. App content forms:
   - **Foreground service** declaration:
     - DF Rider → *Location*: "Shares the delivery partner's location with the customer while they carry an order." Add a short video of going on duty with the screen off.
     - DF Shop → *Connected device*: "Sends paid orders to the shop's Wi-Fi printer on the local network."
   - **Location permission** (DF Rider only, foreground location; no background-location permission is asked).
   - Data safety: location (Rider), name/phone (both); data is encrypted in transit; not sold.
   - Privacy policy URL: https://print.docufastindia.com/privacy.html
5. Every new upload needs `versionCode` +1 in `app/build.gradle`.

## Phone printing test (DF Shop)

1. Phone and printer on the same Wi-Fi.
2. Sign in to DF Shop → Settings → Printing → **Set up this phone**.
3. Pick the printer (or type its address), check the test page came out, tap **Yes, it printed**.
4. Switch the plan to **Print from phone**. Place a test order: it should print within ~10 s.
5. Leave the app; the "Phone printing on" notification keeps it working with the screen off.

Works with printers that print over IPP (AirPrint / Mopria). Most Wi-Fi printers from 2015 on do.

## Scanner test (DF Shop 1.5+)

1. Phone and printer (with a scanner) on the same Wi-Fi.
2. Set the scan price: Settings → Prices → **Scanning (per page)**.
3. Settings → **Scanner** → **Find scanner**, put a page on the glass → **Test scan**. The scanned page shows on the screen (nothing is sent).
4. Real use: the customer taps **Scan** on your print page and shows a code (S + 5 letters). Type it in **Customer at the counter?** or tap the scan request on Orders, then **Scan page**.

Works with scanners that speak eSCL (AirScan / Mopria scan), found as `_uscan._tcp` on the Wi-Fi, or at the printer's address on port 80/8080. Engine tests: `sh test/run_scan_tests.sh`.

## Push alerts (Firebase, free)

New orders and printing problems ring DF Shop; new delivery offers ring DF Rider, even with the app closed.

- Firebase project: **docufast-de101** (free Spark plan). Apps registered: `in.docufast.partner`, `in.docufast.rider`.
- The server sends alerts **without any key file**: Vercel's own sign-in (OIDC) is trusted by Google
  (workload identity pool `vercel`, only for the Vercel project `docufast`), and the account
  `docufast-push@docufast-de101.iam.gserviceaccount.com` may only send alerts.
- The apps get Firebase's public client settings from `/api/push-config`. One value is set by the owner in
  Vercel: `FIREBASE_ANDROID_API_KEY` = Google Cloud console → APIs & Services → Credentials →
  "Android key (auto created by Firebase)" → Show key. (Public by design: it ships inside every app.)
- Check: owner signed in, open `/api/owner/push-test` (GET = phones signed up, POST = send a test alert).

## Code map

- `app/src/main/java/com/docufast/apps/` — `MainActivity` (the window), `Bridge` (what the website can ask the app), `RiderService`, `PrintService`, `PrintJobs`, `Notifs`, `Net`, `Store`, `BootReceiver`, `App`, `Push` + `PushService` (alerts)
- `.../print/` — `Ipp` (printer protocol), `IppPrinter`, `PwgRaster`, `Render` (PDF/photo → pages), `Discovery` (finds printers)
- `test/` — `run_engine_tests.sh` checks the print engine against a fake printer (no phone needed)

## Google sign-in ("Continue with Google")
Both apps use Android's own Google sign-in sheet. The server's web client ID (Vercel `GOOGLE_CLIENT_ID`)
is fetched at sign-in; nothing is built into the app. Google only lets an app use it if the app's
package name + signing fingerprint is registered in Google Cloud (project docufast-de101 →
Google Auth Platform → Clients). Registered so far (Dec 2026):
- DF Rider app (test key): in.docufast.rider, SHA-1 10:A9:FE:7C:95:CC:97:9C:6A:89:40:EA:8F:F3:83:BB:AC:E8:66:71
- DF Shop app (test key):  in.docufast.partner, same SHA-1 (app/debug.keystore)
Before the Play Store release, add one more Android client per app with the SHA-1 from
Play Console → App integrity → App signing key certificate. Fingerprints are not secrets.

## Sound check (DF Shop 1.6+)

With DF Shop open and sound on, send a test order: you should hear the order sound once (from the page).
Close the app (swipe it away) and send another: the phone rings with the order sound.
Settings → Notifications in Android lists each sound (New orders, Counter, Needs attention, Problems, Offers, Printed, Stopped); tap one to hear it.
A customer asking for a scan rings like a counter order.
