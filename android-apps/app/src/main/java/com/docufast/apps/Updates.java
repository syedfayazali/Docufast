package com.docufast.apps;

import android.app.Activity;
import android.app.AlertDialog;
import com.google.android.play.core.appupdate.AppUpdateInfo;
import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.InstallStateUpdatedListener;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.InstallStatus;
import com.google.android.play.core.install.model.UpdateAvailability;
import org.json.JSONObject;

/**
 * "Update available" through Google Play (only for copies installed from Play).
 *  - Normal update: our own question "Update now / Later" (asked at most once a day per version);
 *    it downloads in the background, then "Restart to finish".
 *  - Required update: Google Play's full-screen update; the app can't be used until it's updated.
 *    An update is required when the release's in-app update priority is 4 or 5, or when this
 *    version is older than the minimum in print.docufastindia.com/app-min-version.json
 *    ({"customer": 0, "shop": 0, "rider": 0}), which we can raise for a serious fix.
 */
final class Updates {
    private Updates() {}
    static final int REQ = 77;
    private static final String LATER = "update_later";
    private static AppUpdateManager mgr;
    private static InstallStateUpdatedListener listener;
    private static volatile int minVersion = 0;
    private static long minCheckedAt;
    private static boolean asking;

    static void check(Activity a) {
        try {
            if (mgr == null) mgr = AppUpdateManagerFactory.create(a.getApplicationContext());
            refreshMin(a);
            mgr.getAppUpdateInfo().addOnSuccessListener(info -> decide(a, info));
        } catch (Exception ignored) { }   // not installed from Play, no Play Store: nothing to do
    }

    private static void decide(Activity a, AppUpdateInfo info) {
        if (a.isFinishing() || asking) return;
        if (info.installStatus() == InstallStatus.DOWNLOADED) { askRestart(a); return; }
        int avail = info.updateAvailability();
        if (avail == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) { immediate(a, info); return; }
        if (avail != UpdateAvailability.UPDATE_AVAILABLE) return;
        boolean required = info.updatePriority() >= 4 || BuildConfig.VERSION_CODE < minVersion;
        if (required && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) { immediate(a, info); return; }
        if (!info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)) return;
        String today = info.availableVersionCode() + ":" + (System.currentTimeMillis() / 86_400_000L);
        if (today.equals(Store.get(a, LATER))) return;
        asking = true;
        new AlertDialog.Builder(a)
                .setTitle("Update available")
                .setMessage("A new version of " + a.getString(R.string.app_name) + " is ready with fixes and improvements. It downloads in the background while you keep using the app.")
                .setNegativeButton("Later", (d, w) -> Store.put(a, LATER, today))
                .setPositiveButton("Update now", (d, w) -> flexible(a, info))
                .setOnDismissListener(d -> asking = false)
                .show();
    }

    private static void immediate(Activity a, AppUpdateInfo info) {
        try { mgr.startUpdateFlowForResult(info, a, AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build(), REQ); }
        catch (Exception ignored) { }
    }

    private static void flexible(Activity a, AppUpdateInfo info) {
        try {
            if (listener == null) {
                listener = state -> { if (state.installStatus() == InstallStatus.DOWNLOADED) a.runOnUiThread(() -> askRestart(a)); };
                mgr.registerListener(listener);
            }
            mgr.startUpdateFlowForResult(info, a, AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build(), REQ);
        } catch (Exception ignored) { }
    }

    private static void askRestart(Activity a) {
        if (a.isFinishing() || asking) return;
        asking = true;
        new AlertDialog.Builder(a)
                .setTitle("Update downloaded")
                .setMessage("Restart " + a.getString(R.string.app_name) + " to finish updating. It takes a few seconds.")
                .setNegativeButton("Later", null)
                .setPositiveButton("Restart", (d, w) -> { try { mgr.completeUpdate(); } catch (Exception ignored) { } })
                .setOnDismissListener(d -> asking = false)
                .show();
    }

    /** The minimum version, at most once an hour, in the background. */
    private static void refreshMin(Activity a) {
        if (System.currentTimeMillis() - minCheckedAt < 3_600_000L) return;
        minCheckedAt = System.currentTimeMillis();
        new Thread(() -> {
            try {
                Net.Reply r = Net.call("GET", "/app-min-version.json", null, null);
                JSONObject j = r.json();
                if (r.ok() && j != null) minVersion = j.optInt(BuildConfig.FLAVOR, 0);
            } catch (Exception ignored) { }
        }).start();
    }
}
