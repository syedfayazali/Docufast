package com.docufast.apps;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import com.docufast.apps.print.IppPrinter;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * DF Shop phone printing. While on, it checks in with DocuFast every 30 s (so the shop shows
 * online), and when the shop is set to "print from phone" it fetches paid orders every 8 s,
 * prints them on the chosen Wi-Fi printer and reports the result. One order at a time.
 */
public class PrintService extends Service {
    private static final int NOTE = 7;
    private HandlerThread thread;
    private Handler h;
    private String mode = "pc", printerId = null, printerName = "Wi-Fi printer";
    private long lastBeat;

    static void start(Context c) {
        Intent i = new Intent(c, PrintService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }
    static void stop(Context c) { c.stopService(new Intent(c, PrintService.class)); }
    static boolean wanted(Context c) { return Store.flag(c, Store.PHONE_PRINTING) && Store.get(c, Store.SHOP_AUTH) != null && Store.get(c, Store.PRINTER) != null; }

    @Override
    public void onCreate() {
        super.onCreate();
        Notifs.ensure(this);
        show("Phone printing on", "Connecting…");
        thread = new HandlerThread("docufast-print");
        thread.start();
        h = new Handler(thread.getLooper());
        h.post(loop);
    }
    private void show(String title, String text) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, Notifs.ongoing(this, title, text), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        else startForeground(NOTE, Notifs.ongoing(this, title, text));
    }

    @Override public int onStartCommand(Intent i, int flags, int id) { return START_STICKY; }
    @Override public IBinder onBind(Intent i) { return null; }
    @Override public void onDestroy() { if (thread != null) thread.quitSafely(); super.onDestroy(); }

    private final Runnable loop = new Runnable() {
        @Override public void run() {
            try { tick(); } catch (Throwable ignored) { }
            if (h != null) h.postDelayed(this, "phone".equals(mode) ? 8000 : 30000);
        }
    };

    private JSONObject auth() { try { return new JSONObject(Store.get(this, Store.SHOP_AUTH)); } catch (Exception e) { return null; } }

    private void tick() throws Exception {
        IppPrinter printer = PrintJobs.chosen(this);
        JSONObject auth = auth();
        if (!wanted(this) || printer == null || auth == null) { stopSelf(); return; }
        if (System.currentTimeMillis() - lastBeat > 30000) beat(printer, auth);
        if ("phone".equals(mode)) pull(printer, auth);
    }

    private void beat(IppPrinter printer, JSONObject auth) throws Exception {
        String state = "ready";
        org.json.JSONArray papers = null;
        try {
            IppPrinter.Caps c = printer.caps(); printerName = c.name; String s = c.status(); state = s.equals("ready") || s.equals("busy") ? "ready" : "error";
            papers = new org.json.JSONArray(c.papers());   // Legal / A3, so the shop can offer those sizes
        }
        catch (Exception e) { state = "offline"; }
        JSONObject b = new JSONObject().put("deviceId", Store.deviceId(this)).put("printerName", printerName)
                .put("printerState", state).put("version", BuildConfig.VERSION_NAME);
        if (papers != null) b.put("papers", papers);
        Net.Reply r = Net.call("POST", "/api/admin/phone-print/heartbeat", b, auth);
        if (r.code == 401 || r.code == 403) { signedOut(); return; }
        if (!r.ok()) return;
        lastBeat = System.currentTimeMillis();
        JSONObject j = r.json();
        mode = j.optString("mode", "pc");
        printerId = j.optString("printerId", null);
        // The shop prints from its PC: nothing for this phone to do, so no lasting notification.
        // New orders still ring through push alerts; opening the app checks again.
        if (!"phone".equals(mode)) { stopSelf(); return; }
        show("phone".equals(mode) ? "Printing orders from this phone" : "Phone printing ready",
                "phone".equals(mode) ? printerName + (state.equals("ready") ? " · ready" : state.equals("offline") ? " · can't reach the printer" : " · needs attention")
                                     : "Your shop prints from its PC. Switch in Settings › Printing.");
    }

    private void pull(IppPrinter printer, JSONObject auth) throws Exception {
        JSONObject hdr = new JSONObject(auth.toString());
        if (printerId != null) hdr.put("x-printer-id", printerId);
        Net.Reply r = Net.call("GET", "/api/admin/phone-print/pending", null, hdr);
        if (r.code == 401 || r.code == 403) { signedOut(); return; }
        if (!r.ok()) return;
        JSONObject j = r.json();
        mode = j.optString("mode", mode);
        JSONArray jobs = j.optJSONArray("jobs");
        if (jobs == null || jobs.length() == 0) return;
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "docufast:print");
        wl.acquire(15 * 60 * 1000L);
        try {
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.getJSONObject(i);
                String code = job.optString("code");
                show("Printing " + code, job.optString("filename") + " · " + job.optInt("copies", 1) + " cop" + (job.optInt("copies", 1) == 1 ? "y" : "ies"));
                String problem = PrintJobs.order(this, printer, job);
                JSONObject res = new JSONObject().put("success", problem == null);
                if (problem != null) res.put("error", problem);
                Net.call("POST", "/api/admin/phone-print/" + code + "/result", res, auth);
                if (problem == null) Notifs.alert(this, Notifs.DONE, 1000 + (code.hashCode() & 0xFFF), "Printed " + code, job.optString("filename"));
                else Notifs.alert(this, Notifs.PROBLEMS, 2000 + (code.hashCode() & 0xFFF), "Couldn't print " + code, problem + ". It will be tried again; you can also press Retry in Orders.");
            }
        } finally {
            if (wl.isHeld()) wl.release();
            lastBeat = 0;                       // refresh the status line now
        }
    }

    private void signedOut() {
        Notifs.alert(this, Notifs.ATTENTION, 3, "Phone printing stopped", "Open DF Shop and sign in again to keep printing orders.");
        Store.flag(this, Store.PHONE_PRINTING, false);
        stopSelf();
    }
}
