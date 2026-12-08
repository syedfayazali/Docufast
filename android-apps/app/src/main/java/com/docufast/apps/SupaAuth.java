package com.docufast.apps;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import java.security.SecureRandom;
import org.json.JSONObject;

/**
 * DocuFast app: "Continue with Google". Google does not allow its sign-in page inside a WebView,
 * so the page asks Supabase for the sign-in address and the app opens it in Chrome (Custom Tab).
 * After Google, Supabase sends Chrome to our page /app-auth.html, which hands the result straight
 * back to this app (an intent addressed to this app's own package, with a one-time random
 * "state" the app checks). The page then finishes the sign-in with
 * {type:'auth', access_token, refresh_token} or {type:'auth', code}; errors and Back give
 * {type:'auth', error} / {type:'auth', cancelled:true}.
 */
final class SupaAuth {
    private SupaAuth() {}
    private static final String STATE = "supa_state";
    private static volatile long openedAt;

    /** A new one-time state; the page puts it in the address Supabase returns to. */
    static String newState(MainActivity a) {
        byte[] b = new byte[16]; new SecureRandom().nextBytes(b);
        StringBuilder s = new StringBuilder(); for (byte x : b) s.append(String.format("%02x", x));
        Store.put(a, STATE, s.toString());
        return s.toString();
    }

    /** Opens Supabase's Google sign-in address in Chrome. Only Supabase addresses are accepted. */
    static void open(MainActivity a, String url) {
        Uri u = Uri.parse(url == null ? "" : url);
        String host = String.valueOf(u.getHost());
        String state = Store.get(a, STATE);
        String back = u.getQueryParameter("redirect_to");
        if (!"https".equals(u.getScheme()) || !host.endsWith(".supabase.co") || state == null
                || back == null || !back.startsWith(BuildConfig.WEB + "/app-auth.html") || !back.contains(state)) {
            reply(a, json("error", "Could not start Google sign-in. Please try again."));
            return;
        }
        a.runOnUiThread(() -> {
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            Bundle extras = new Bundle(); extras.putBinder("android.support.customtabs.extra.SESSION", null);
            i.putExtras(extras);   // a Custom Tab on top of the app
            try { a.startActivity(i); openedAt = System.currentTimeMillis(); }
            catch (Exception e) { reply(a, json("error", "Google sign-in needs Chrome. Install or turn on Chrome, then try again.")); }
        });
    }

    /** Chrome sent the result back: dfhelp://auth?state=…&access_token=…&refresh_token=… (or code / error). */
    static boolean fromBrowser(MainActivity a, Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !BuildConfig.AUTH_SCHEME.equals(u.getScheme()) || !"auth".equals(u.getHost())) return false;
        i.setData(null);
        String want = Store.get(a, STATE), got = u.getQueryParameter("state");
        if (want == null || !want.equals(got)) return true;           // not the sign-in this app started
        Store.put(a, STATE, null); openedAt = 0;
        JSONObject out = new JSONObject();
        try {
            out.put("type", "auth");
            String at = u.getQueryParameter("access_token"), rt = u.getQueryParameter("refresh_token"), code = u.getQueryParameter("code");
            if (at != null && rt != null) out.put("access_token", at).put("refresh_token", rt);
            else if (code != null) out.put("code", code);
            else { String err = u.getQueryParameter("error"); out.put("error", err == null || err.isEmpty() ? "Google sign-in did not finish. Please try again." : err); }
        } catch (Exception ignored) { }
        // give the page a moment to load if Android had closed the app meanwhile
        a.web.postDelayed(() -> a.sendToPage(out.toString()), 1200);
        return true;
    }

    /** Back in the app without a result (Chrome closed with Back): the page re-enables its button. */
    static void resumed(MainActivity a) {
        if (openedAt == 0 || System.currentTimeMillis() - openedAt < 800) return;
        openedAt = 0;
        if (Store.get(a, STATE) == null) return;
        Store.put(a, STATE, null);
        reply(a, json("cancelled", true));
    }

    private static JSONObject json(String k, Object v) {
        try { return new JSONObject().put("type", "auth").put(k, v); } catch (Exception e) { return new JSONObject(); }
    }
    private static void reply(MainActivity a, JSONObject o) { a.sendToPage(o.toString()); }
}
