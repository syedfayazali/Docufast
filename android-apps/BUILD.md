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

## Code map

- `app/src/main/java/com/docufast/apps/` — `MainActivity` (the window), `Bridge` (what the website can ask the app), `RiderService`, `PrintService`, `PrintJobs`, `Notifs`, `Net`, `Store`, `BootReceiver`
- `.../print/` — `Ipp` (printer protocol), `IppPrinter`, `PwgRaster`, `Render` (PDF/photo → pages), `Discovery` (finds printers)
- `test/` — `run_engine_tests.sh` checks the print engine against a fake printer (no phone needed)
