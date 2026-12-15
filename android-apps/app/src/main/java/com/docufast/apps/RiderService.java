package com.docufast.apps;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * DF Rider: while on duty or carrying an order, keeps sending the rider's location
 * (every ~15 s) with the screen off, and rings for new delivery offers. Stops by itself
 * when the rider goes off duty with nothing to deliver, or signs out.
 */
public class RiderService extends Service implements LocationListener {
    private static final int NOTE = 8;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private final Set<String> seenOffers = new HashSet<>();
    private LocationManager lm;
    private volatile Location last;
    private long lastSent;
    private boolean firstPoll = true;

    static void start(Context c) {
        Intent i = new Intent(c, RiderService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }
    static void stop(Context c) { c.stopService(new Intent(c, RiderService.class)); }

    @Override
    public void onCreate() {
        super.onCreate();
        Notifs.ensure(this);
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, Notifs.ongoing(this, "On duty", "Sharing your location and waiting for orders"), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTE, Notifs.ongoing(this, "On duty", "Sharing your location and waiting for orders"));
        } catch (RuntimeException e) {
            // Android refused (e.g. restarting from the background on Android 14+): don't crash; push alerts still ring
            stopSelf(); return;
        }
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        try {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 10000, 15, this, Looper.getMainLooper());
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 15000, 25, this, Looper.getMainLooper());
        } catch (SecurityException e) { stopSelf(); return; }   // location permission was taken away
        main.post(poll);
    }

    @Override public int onStartCommand(Intent i, int flags, int id) { return START_STICKY; }
    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (lm != null) lm.removeUpdates(this);
        net.shutdown();
        super.onDestroy();
    }

    // ---- location ----
    @Override public void onLocationChanged(Location l) {
        if (last != null && l.getAccuracy() > 100 && last.getAccuracy() < l.getAccuracy()) return;   // keep the better fix
        last = l;
        if (System.currentTimeMillis() - lastSent >= 15000) send();
    }
    // Implemented explicitly: older Android versions call these and have no default.
    @Override public void onProviderEnabled(String p) { }
    @Override public void onProviderDisabled(String p) { }
    @SuppressWarnings("deprecation") @Override public void onStatusChanged(String p, int s, Bundle b) { }

    private void send() {
        final Location l = last;
        if (l == null) return;
        lastSent = System.currentTimeMillis();
        net.execute(() -> {
            try {
                JSONObject b = new JSONObject().put("action", "location").put("lat", l.getLatitude()).put("lng", l.getLongitude());
                Net.Reply r = Net.call("POST", "/api/rider", b, null);
                if (r.code == 401) main.post(this::stopSelf);
            } catch (Exception ignored) { }
        });
    }

    // ---- duty and offers (every 20 s) ----
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            net.execute(() -> {
                try {
                    Net.Reply r = Net.call("GET", "/api/rider?lite=1", null, null);
                    if (r.code == 401) { main.post(RiderService.this::stopSelf); return; }   // signed out
                    if (!r.ok()) return;
                    JSONObject j = r.json();
                    if (!j.optBoolean("onDuty") && !j.optBoolean("carrying")) { main.post(RiderService.this::stopSelf); return; }
                    JSONArray offers = j.optJSONArray("offers");
                    if (offers != null) for (int i = 0; i < offers.length(); i++) {
                        JSONObject o = offers.optJSONObject(i);
                        String id = o.optString("id");
                        if (seenOffers.add(id) && !firstPoll && !MainActivity.visible) {
                            String pay = "₹" + (o.optInt("pay") / 100);
                            // same ringing alert as the push one; whichever comes first rings, never both
                            OfferAlert.show(RiderService.this, id, o.optString("code"),
                                    "New delivery · " + pay + " for you", "Pick up at " + o.optString("shop") + " · " + o.optDouble("km") + " km. First to accept gets it.");
                        }
                    }
                    firstPoll = false;
                    if (System.currentTimeMillis() - lastSent >= 30000) main.post(RiderService.this::send);  // standing still: still report
                } catch (Exception ignored) { }
            });
            main.postDelayed(this, 20000);
        }
    };
}
