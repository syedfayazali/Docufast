package com.docufast.apps;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import java.security.SecureRandom;
import org.json.JSONObject;

/**
 * "Continue with Google" in the apps. Google does not allow its sign-in page inside a WebView, and
 * Android's own Google account sheet (Credential Manager) hangs on some phones (the account picker
 * opens, then "Processing your request" and a blank screen, or nothing at all). So the app always
 * signs in through Chrome: it opens our page /app-google.html as a Custom Tab, Google's normal web
 * sign-in runs there, and Chrome hands the token straight back to this app (an intent addressed to
 * this app's own package, carrying a one-time random "state" the app checks).
 *
 * The page then gets {type:'google', credential} or {type:'google', error}; the server checks the
 * token as before. The app never sees the Google password.
 */
final class GoogleAuth {
    private GoogleAuth() {}
    private static final String STATE = "google_state";
    private static volatile long openedAt;   // when Chrome was opened, to notice "came back without signing in"

    static void start(MainActivity a) { a.runOnUiThread(() -> openBrowser(a)); }

    /** Google sign-in in Chrome (as a Custom Tab, which comes back to the app by itself). */
    static void openBrowser(MainActivity a) {
        byte[] b = new byte[16]; new SecureRandom().nextBytes(b);
        StringBuilder state = new StringBuilder(); for (byte x : b) state.append(String.format("%02x", x));
        Store.put(a, STATE, state.toString());
        Uri u = Uri.parse(BuildConfig.SITE + "/app-google.html?app=" + BuildConfig.FLAVOR + "&state=" + state);
        Intent i = new Intent(Intent.ACTION_VIEW, u);
        Bundle extras = new Bundle(); extras.putBinder("android.support.customtabs.extra.SESSION", null);
        i.putExtras(extras);   // ask Chrome to open it as a Custom Tab on top of the app
        try { a.startActivity(i); openedAt = System.currentTimeMillis(); }
        catch (Exception e) { reply(a, null, "Google sign-in needs Chrome. Install or turn on Chrome, then try again.", false); }
    }

    /** Chrome sent the result back: dfshop://google?state=…&credential=… (or &error=…). */
    static boolean fromBrowser(MainActivity a, Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !BuildConfig.AUTH_SCHEME.equals(u.getScheme()) || !"google".equals(u.getHost())) return false;
        i.setData(null);
        String want = Store.get(a, STATE), got = u.getQueryParameter("state");
        if (want == null || !want.equals(got)) return true;          // not the sign-in this app started
        Store.put(a, STATE, null); openedAt = 0;
        String cred = u.getQueryParameter("credential"), err = u.getQueryParameter("error");
        // give the page a moment to load if Android had closed the app meanwhile
        a.web.postDelayed(() -> reply(a, cred, cred == null ? (err == null ? "Google sign-in did not finish. Please try again." : err) : null, false), 1200);
        return true;
    }

    /** Back in the app without a result (Chrome closed with Back): let the page enable its button again. */
    static void resumed(MainActivity a) {
        if (openedAt == 0 || System.currentTimeMillis() - openedAt < 800) return;
        openedAt = 0;
        if (Store.get(a, STATE) == null) return;      // the result already came in
        Store.put(a, STATE, null);
        reply(a, null, null, true);
    }

    private static void reply(MainActivity a, String token, String error, boolean cancelled) {
        try {
            JSONObject o = new JSONObject().put("type", "google");
            if (token != null) o.put("credential", token);
            if (error != null) o.put("error", error);
            if (cancelled) o.put("cancelled", true);
            a.sendToPage(o.toString());
        } catch (Exception ignored) { }
    }
}
