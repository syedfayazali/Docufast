package com.docufast.apps;

import android.webkit.JavascriptInterface;
import com.docufast.apps.print.Discovery;
import com.docufast.apps.print.IppPrinter;
import com.docufast.apps.scan.Escl;
import com.docufast.apps.scan.ScanDiscovery;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/**
 * window.DFNative inside the app. The page calls these; slow ones answer later through
 * window.dfNativeEvent({type: ...}). Only our own site is ever loaded in the app.
 */
final class Bridge {
    private final MainActivity a;
    Bridge(MainActivity a) { this.a = a; }
    private boolean shop() { return "shop".equals(BuildConfig.FLAVOR); }
    private void event(JSONObject o) { a.sendToPage(o.toString()); }
    private static JSONObject obj(String json) { try { return new JSONObject(json); } catch (Exception e) { return null; } }

    @JavascriptInterface public String platform() { return "android-" + BuildConfig.FLAVOR; }

    /** "Continue with Google" with Android's own account sheet -> {type:'google', credential|error|cancelled}. */
    @JavascriptInterface public void googleSignIn() { GoogleAuth.start(a); }
    @JavascriptInterface public String version() { return BuildConfig.VERSION_NAME; }
    /** DF Shop 1.6: the open page can play its own alert sounds (sound on, audio running). While it can,
     *  a push for a new order, counter order or print problem is not shown again by the phone, so the
     *  shop doesn't hear two sounds at once. */
    @JavascriptInterface public void setPageSounds(boolean on) { MainActivity.pageSounds = on; }

    // ---- DocuFast (customer) app ----
    private static boolean customer() { return MainActivity.customer(); }

    /** 2.6: Google Play's rating card -> {type:'review', shown}. tapped = true when the customer pressed
     *  "Rate DocuFast"; false for the quiet ask after an order. */
    @JavascriptInterface public void requestReview(boolean tapped) { if (customer() || "rider".equals(BuildConfig.FLAVOR)) a.runOnUiThread(() -> Review.rate(a, tapped)); }   // DF Rider 1.5: Rate DF Rider
    /** 2.6: the app's Google Play page (the page calls it only once the app is public on Play). */
    @JavascriptInterface public void openStore() { a.runOnUiThread(() -> Review.openListing(a)); }
    /** 2.6: Android's share sheet with this text (the WebView has no navigator.share). */
    @JavascriptInterface public void shareText(String text) { if (text != null && text.length() <= 2000) a.runOnUiThread(() -> Review.share(a, text)); }

    /** A one-time code for the Google sign-in address (the page puts it in Supabase's return address). */
    @JavascriptInterface public String newAuthState() { return customer() ? SupaAuth.newState(a) : ""; }
    /** Opens Supabase's Google sign-in address in Chrome -> later {type:'auth', ...}. */
    @JavascriptInterface public void openAuth(String url) { if (customer()) SupaAuth.open(a, url); }

    /** Files shared into the app: [{i, name, type, size}]; read each from /__df_shared/<i>. */
    @JavascriptInterface public String sharedFiles() { return customer() ? SharedFiles.list() : "[]"; }
    /** The page has the shared files (or the customer cancelled). */
    @JavascriptInterface public void clearShared() { if (customer()) SharedFiles.clear(); }
    /** A payment finished: close any payment window (bank / UPI hand-over) still covering the page. */
    @JavascriptInterface public void closePayWindow() { a.closePayWindow(); }

    // ---- DF Rider ----
    /** The rider page: true while on duty or carrying an order. */
    @JavascriptInterface public void setRiderTracking(boolean on) {
        if (!"rider".equals(BuildConfig.FLAVOR)) return;
        a.runOnUiThread(() -> a.riderTracking(on));
    }

    /** The rider page after sign-in: alerts for new delivery offers on this phone. */
    @JavascriptInterface public void enablePush() { if ("rider".equals(BuildConfig.FLAVOR)) Push.register(a); }
    /** Can a new order ring with the app closed? {"notify":bool,"battery":bool} (DF Rider 1.3+). */
    @JavascriptInterface public String alertCheck() { return a.alertCheck(); }
    /** Opens what fixes it: "notify" (allow notifications) or "battery" (run in the background). */
    @JavascriptInterface public void openAlertSettings(String which) {
        if (!"rider".equals(BuildConfig.FLAVOR)) return;
        a.runOnUiThread(() -> a.openAlertSettings(which));
    }
    /** DocuFast app: the signed-in customer's notifications (ref = their private print reference). */
    @JavascriptInterface public void customerPush(String ref) {
        if (!customer()) return;
        a.runOnUiThread(a::askNotifications);
        Push.registerCustomer(a, ref);
    }
    /** DocuFast app: signing out, so this phone stops getting that customer's notifications. */
    @JavascriptInterface public void customerPushOff() { if (customer()) Push.unregister(a); }
    /** The rider page before sign-out. */
    @JavascriptInterface public void disablePush() { if ("rider".equals(BuildConfig.FLAVOR)) Push.unregister(a); }

    // ---- DF Shop ----
    /** The portal hands over its sign-in headers so phone printing can work with the app closed. */
    @JavascriptInterface public void setShopAuth(String headersJson) {
        if (!shop() || obj(headersJson) == null) return;
        boolean fresh = Store.get(a, Store.SHOP_AUTH) == null;
        Store.put(a, Store.SHOP_AUTH, headersJson);
        if (PrintService.wanted(a)) PrintService.start(a);
        Push.register(a);   // alerts for new orders and printing problems, even with the app closed
        if (fresh) { AppLock.seen(a); a.afterShopSignIn(); }   // a new sign-in on this phone: set the MPIN now
    }
    @JavascriptInterface public void clearShopAuth() {
        if (!shop()) return;
        Push.unregister(a);   // uses the sign-in, so before it is cleared
        Store.put(a, Store.SHOP_AUTH, null);
        Store.flag(a, Store.PHONE_PRINTING, false);
        PrintService.stop(a);
        AppLock.clear(a);     // the next person to sign in sets their own MPIN
    }

    /** Looks for printers on the Wi-Fi for 6 s -> {type:'printers', printers:[{host,port,path,name}]}. */
    @JavascriptInterface public void findPrinters() {
        if (!shop()) return;
        a.runOnUiThread(() -> Discovery.find(a, 6000, list -> {
            try { event(new JSONObject().put("type", "printers").put("printers", list)); } catch (Exception ignored) { }
        }));
    }

    /** Checks one printer (found, or typed as an address) -> {type:'printer', ok, printer|error}. */
    @JavascriptInterface public void checkPrinter(String json) {
        if (!shop()) return;
        new Thread(() -> {
            JSONObject in = obj(json);
            JSONObject ev = new JSONObject();
            try {
                ev.put("type", "printer");
                String host = in == null ? json.trim() : in.optString("host");
                if (!host.matches("[0-9A-Za-z.\\-]{1,100}")) throw new Exception("That doesn't look like a printer address");
                int port = in == null ? 631 : in.optInt("port", 631);
                String[] paths = in != null && in.has("path") ? new String[] { in.optString("path") } : new String[] { "/ipp/print", "/ipp/printer", "/ipp" };
                Exception last = null;
                for (String path : paths) {
                    try {
                        IppPrinter p = new IppPrinter(host, port, path);
                        IppPrinter.Caps c = p.caps();
                        ev.put("ok", c.usable()).put("printer", new JSONObject().put("host", host).put("port", port).put("path", p.path)
                                .put("name", c.name).put("status", c.status()).put("pdf", c.pdf()).put("duplex", c.duplex).put("color", c.color));
                        if (!c.usable()) ev.put("error", "This printer can't print from a phone. It accepts: " + c.formatList() + ". Send this message to DocuFast support.");
                        event(ev); return;
                    } catch (Exception e) { last = e; }
                }
                throw last != null ? last : new Exception("No printer answered");
            } catch (Exception e) {
                try { ev.put("ok", false).put("error", "No printer answered at that address. Check it's on and on the same Wi-Fi."); } catch (Exception ignored) { }
                event(ev);
            }
        }).start();
    }

    /** Saves the printer the shop picked ({host,port,path,name}). */
    @JavascriptInterface public void choosePrinter(String json) {
        if (!shop()) return;
        JSONObject p = obj(json);
        if (p == null || !p.has("host")) return;
        Store.put(a, Store.PRINTER, p.toString());
    }

    /** Prints the DocuFast test page on the chosen printer -> {type:'test', ok, error}. */
    @JavascriptInterface public void testPrint(String shopName) {
        if (!shop()) return;
        new Thread(() -> {
            JSONObject ev = new JSONObject();
            try {
                IppPrinter p = PrintJobs.chosen(a);
                String err = p == null ? "Choose a printer first" : PrintJobs.testPage(a, p, shopName, new JSONObject(Store.get(a, Store.PRINTER)).optString("name"));
                ev.put("type", "test").put("ok", err == null);
                if (err != null) ev.put("error", err);
            } catch (Exception e) { try { ev.put("type", "test").put("ok", false).put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { } }
            event(ev);
        }).start();
    }

    /** Turns phone printing on or off on this phone (the shop's plan decides whether it prints). */
    @JavascriptInterface public void setPhonePrinting(boolean on) {
        if (!shop()) return;
        Store.flag(a, Store.PHONE_PRINTING, on);
        if (on && PrintService.wanted(a)) PrintService.start(a); else PrintService.stop(a);
    }

    /** {printer: {...}|null, on: bool} for this phone. */
    @JavascriptInterface public String printerInfo() {
        try {
            String p = Store.get(a, Store.PRINTER);
            return new JSONObject().put("printer", p == null ? JSONObject.NULL : new JSONObject(p)).put("on", Store.flag(a, Store.PHONE_PRINTING)).toString();
        } catch (Exception e) { return "{}"; }
    }

    // ---------------------------------------------------------------- scanning (eSCL / AirScan)
    // Answers go to the page as {type:'scan', id, ok, name|jpeg|error}; the page matches them by id.
    private void scanAnswer(String id, JSONObject o) {
        try { event(o.put("type", "scan").put("id", id)); } catch (Exception ignored) { }
    }
    private static String cleanId(String id) { String c = id == null ? "" : id.replaceAll("[^A-Za-z0-9]", ""); return c.length() > 16 ? c.substring(0, 16) : c; }

    /** Finds a scanner: the one that worked last time, then the Wi-Fi search, then the shop's printer address. */
    @JavascriptInterface public void scanFind(String id) {
        if (!shop()) return;
        final String cb = cleanId(id);
        a.runOnUiThread(() -> ScanDiscovery.find(a, 5000, list -> new Thread(() -> {
            List<JSONObject> tries = new ArrayList<>();
            JSONObject last = obj(Store.get(a, Store.SCANNER));
            if (last != null) tries.add(last);
            tries.addAll(list);
            JSONObject pr = obj(Store.get(a, Store.PRINTER));   // most printers with a scanner answer eSCL on port 80
            if (pr != null && pr.optString("host").matches("[0-9A-Za-z.\\-]{1,100}")) {
                for (int port : new int[] { 80, 8080 }) {
                    try { tries.add(new JSONObject().put("host", pr.optString("host")).put("port", port).put("root", "eSCL").put("name", pr.optString("name", "Scanner"))); } catch (Exception ignored) { }
                }
            }
            String err = "No scanner found on this Wi-Fi. Check the printer is on and on the same Wi-Fi as this phone.";
            for (JSONObject t : tries) {
                try {
                    Escl s = new Escl(t.optString("host"), t.optInt("port", 80), t.optString("root", "eSCL"));
                    Escl.Caps c = s.caps();
                    if (!c.usable()) { err = c.name + " can't send scans to a phone (no glass or no JPEG)."; continue; }
                    JSONObject ok = new JSONObject().put("host", t.optString("host")).put("port", t.optInt("port", 80)).put("root", t.optString("root", "eSCL")).put("name", c.name);
                    Store.put(a, Store.SCANNER, ok.toString());
                    scanAnswer(cb, new JSONObject().put("ok", true).put("name", c.name).put("color", c.color).put("feeder", c.adf));
                    ok.put("feeder", c.adf); Store.put(a, Store.SCANNER, ok.toString());
                    return;
                } catch (Exception ignored) { }
            }
            try { scanAnswer(cb, new JSONObject().put("ok", false).put("error", err)); } catch (Exception ignored) { }
        }).start()));
    }

    /** Scans the page on the glass with the saved scanner -> {ok, jpeg (base64)} at most 2480 px and 3.5 MB. */
    @JavascriptInterface public void scanPage(String optsJson, String id) {
        if (!shop()) return;
        final String cb = cleanId(id);
        new Thread(() -> {
            JSONObject ans = new JSONObject();
            try {
                JSONObject o = obj(optsJson); if (o == null) o = new JSONObject();
                JSONObject sc = obj(Store.get(a, Store.SCANNER));
                if (sc == null) throw new Exception("Tap Find scanner first.");
                Escl s = new Escl(sc.optString("host"), sc.optInt("port", 80), sc.optString("root", "eSCL"));
                Escl.Caps c = s.caps();
                boolean feeder = "feeder".equals(o.optString("source"));
                java.util.List<byte[]> raws = s.scanPages(c, o.optBoolean("color", true), o.optInt("dpi", 300), feeder);
                org.json.JSONArray all = new org.json.JSONArray();
                for (byte[] raw : raws) all.put(Base64.encodeToString(shrink(raw), Base64.NO_WRAP));
                ans.put("ok", true).put("jpeg", all.getString(0)).put("jpegs", all);
            } catch (Exception e) {
                try { ans.put("ok", false).put("error", e.getMessage() == null ? "The scan did not work." : e.getMessage()); } catch (Exception ignored) { }
            }
            scanAnswer(cb, ans);
        }).start();
    }

    /** A scanned page small enough to send: longest side 2480 px, JPEG under 3.5 MB. */
    private static byte[] shrink(byte[] jpeg) throws Exception {
        BitmapFactory.Options b = new BitmapFactory.Options(); b.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, b);
        int longest = Math.max(b.outWidth, b.outHeight);
        if (longest <= 2480 && jpeg.length <= 3_500_000) return jpeg;
        BitmapFactory.Options d = new BitmapFactory.Options();
        d.inSampleSize = 1; while (longest / (d.inSampleSize * 2) >= 2480) d.inSampleSize *= 2;
        Bitmap bm = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, d);
        if (bm == null) throw new Exception("The scanner sent a page this phone can't read.");
        int l = Math.max(bm.getWidth(), bm.getHeight());
        if (l > 2480) { float k = 2480f / l; Bitmap sm = Bitmap.createScaledBitmap(bm, Math.round(bm.getWidth() * k), Math.round(bm.getHeight() * k), true); bm.recycle(); bm = sm; }
        for (int q : new int[] { 85, 75, 62, 50 }) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bm.compress(Bitmap.CompressFormat.JPEG, q, out);
            if (out.size() <= 3_500_000) { bm.recycle(); return out.toByteArray(); }
        }
        bm.recycle();
        throw new Exception("The page is too large.");
    }
}
