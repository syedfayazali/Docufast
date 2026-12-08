package com.docufast.apps;

import android.content.Context;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;

/**
 * Push alerts (Firebase Cloud Messaging): new orders and printing problems in DF Shop, new
 * delivery offers in DF Rider, order updates and offers in the DocuFast app, even with the app closed. The public Firebase client settings come
 * from our server (/api/push-config) and are kept on the phone, so nothing secret is in the app.
 * The phone's push token is sent to our server with the signed-in shop's / rider's own sign-in.
 */
final class Push {
    private Push() {}
    static final String CONFIG = "push_config", TOKEN = "push_token", REF = "print_ref";
    private static boolean shop() { return "shop".equals(BuildConfig.FLAVOR); }
    private static boolean customer() { return "customer".equals(BuildConfig.FLAVOR); }

    /** DocuFast app: a customer signed in (ref = their private print reference). */
    static void registerCustomer(Context c, String ref) {
        if (!customer() || ref == null || !ref.matches("[a-f0-9]{32,80}")) return;
        Store.put(c, REF, ref);
        register(c);
    }

    /** Starts Firebase from the saved settings (called when the app or a push wakes it). */
    static synchronized boolean init(Context c) {
        try {
            if (!FirebaseApp.getApps(c).isEmpty()) return true;
            String saved = Store.get(c, CONFIG);
            if (saved == null) return false;
            JSONObject j = new JSONObject(saved);
            FirebaseApp.initializeApp(c, new FirebaseOptions.Builder()
                    .setApiKey(j.getString("apiKey"))
                    .setProjectId(j.getString("projectId"))
                    .setGcmSenderId(j.getString("senderId"))
                    .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                    .build());
            return true;
        } catch (Exception e) { return false; }
    }

    /** After sign-in: get this phone's token and tell our server who it belongs to. Background thread. */
    static void register(Context ctx) {
        final Context c = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                if (!init(c)) {
                    Net.Reply r = Net.call("GET", "/api/push-config", null, null);
                    JSONObject j = r.json();
                    if (r.code != 200 || j == null || !j.optBoolean("enabled")) return;   // push not set up yet
                    Store.put(c, CONFIG, j.toString());
                    if (!init(c)) return;
                }
                FirebaseMessaging.getInstance().getToken().addOnSuccessListener(t -> new Thread(() -> send(c, t)).start());
            } catch (Exception ignored) { }
        }).start();
    }

    /** Sends the token with the current sign-in (shop headers or the rider's cookie). */
    static void send(Context c, String token) {
        if (token == null || token.isEmpty()) return;
        Store.put(c, TOKEN, token);
        try {
            String app = "android-" + BuildConfig.FLAVOR + " " + BuildConfig.VERSION_NAME;
            if (customer()) {   // DocuFast app: the signed-in customer's private print reference
                String ref = Store.get(c, REF);
                if (ref != null) Net.call("POST", "/api/customer-push", new JSONObject().put("ref", ref).put("token", token).put("app", app), null);
            } else if (shop()) {
                String auth = Store.get(c, Store.SHOP_AUTH);
                if (auth == null) return;
                Net.call("POST", "/api/admin/push-token", new JSONObject().put("token", token).put("app", app), new JSONObject(auth));
            } else {
                Net.call("POST", "/api/rider", new JSONObject().put("action", "push").put("token", token).put("app", app), null);
            }
        } catch (Exception ignored) { }
    }

    /** Before sign-out: this phone stops getting alerts for that shop / rider. */
    static void unregister(Context ctx) {
        final Context c = ctx.getApplicationContext();
        final String token = Store.get(c, TOKEN), auth = Store.get(c, Store.SHOP_AUTH);
        if (customer()) Store.put(c, REF, null);
        if (token == null) return;
        new Thread(() -> {
            try {
                if (customer()) Net.call("DELETE", "/api/customer-push", new JSONObject().put("token", token), null);
                else if (shop()) { if (auth != null) Net.call("DELETE", "/api/admin/push-token", new JSONObject().put("token", token), new JSONObject(auth)); }
                else Net.call("POST", "/api/rider", new JSONObject().put("action", "push").put("on", false).put("token", token), null);
            } catch (Exception ignored) { }
        }).start();
    }
}
