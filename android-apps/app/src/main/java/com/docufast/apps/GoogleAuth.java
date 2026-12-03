package com.docufast.apps;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.security.SecureRandom;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * "Continue with Google" in the apps. Google does not allow its sign-in page inside a WebView.
 *
 * 1. Android's own Google account sheet (Credential Manager). It gives a signed ID token for our
 *    web client ID, which the page sends to the server to check.
 * 2. On some phones that sheet never opens (a phone-maker bug: the request just waits forever).
 *    If no Google screen has come up within a few seconds, or the sheet reports an error, the app
 *    opens our sign-in page (/app-google.html) in Chrome instead. Google's normal web sign-in runs
 *    there, and Chrome hands the token straight back to this app (an intent addressed to this
 *    app's own package, with a one-time random "state" the app checks).
 *
 * Either way the page gets {type:'google', credential} or {type:'google', error|cancelled}.
 * The app never sees the Google password.
 */
final class GoogleAuth {
    private GoogleAuth() {}
    private static final long SHEET_WAIT_MS = 4_000;
    private static final String STATE = "google_state";
    static volatile long lastPause;            // set by MainActivity.onPause: a Google screen covered the app

    static void start(MainActivity a) {
        new Thread(() -> {
            String clientId;
            try {
                Net.Reply r = Net.call("GET", "/api/portal-config", null, null);
                clientId = r.ok() ? r.json().optString("googleClientId", "") : "";
            } catch (Exception e) { clientId = ""; }
            if (clientId.isEmpty() || "null".equals(clientId)) { reply(a, null, "Google sign-in is not available right now. Check your internet and try again.", false); return; }
            final String id = clientId;
            a.runOnUiThread(() -> ask(a, id));
        }).start();
    }

    private static void ask(MainActivity a, String clientId) {
        GetCredentialRequest req = new GetCredentialRequest.Builder().addCredentialOption(
                new GetGoogleIdOption.Builder().setServerClientId(clientId)
                        .setFilterByAuthorizedAccounts(false).setAutoSelectEnabled(false).build()).build();
        CancellationSignal cancel = new CancellationSignal();
        AtomicBoolean done = new AtomicBoolean(false);
        long askedAt = System.currentTimeMillis();
        // No Google screen came up: this phone's sheet is stuck. Use the browser instead.
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (lastPause >= askedAt || !done.compareAndSet(false, true)) return;
            cancel.cancel();
            openBrowser(a);
        }, SHEET_WAIT_MS);
        CredentialManager.create(a).getCredentialAsync(a, req, cancel, a.getMainExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse res) {
                        if (!done.compareAndSet(false, true)) return;
                        Credential c = res.getCredential();
                        if (c instanceof CustomCredential && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                            try { reply(a, GoogleIdTokenCredential.createFrom(c.getData()).getIdToken(), null, false); return; }
                            catch (Exception ignored) { }
                        }
                        openBrowser(a);
                    }
                    @Override public void onError(GetCredentialException e) {
                        if (!done.compareAndSet(false, true)) return;
                        if (e instanceof GetCredentialCancellationException && lastPause >= askedAt) { reply(a, null, null, true); return; }
                        openBrowser(a);
                    }
                });
    }

    /** Google sign-in in Chrome (as a Custom Tab, which comes back to the app by itself). */
    static void openBrowser(MainActivity a) {
        byte[] b = new byte[16]; new SecureRandom().nextBytes(b);
        StringBuilder state = new StringBuilder(); for (byte x : b) state.append(String.format("%02x", x));
        Store.put(a, STATE, state.toString());
        Uri u = Uri.parse(BuildConfig.SITE + "/app-google.html?app=" + BuildConfig.FLAVOR + "&state=" + state);
        Intent i = new Intent(Intent.ACTION_VIEW, u);
        Bundle extras = new Bundle(); extras.putBinder("android.support.customtabs.extra.SESSION", null);
        i.putExtras(extras);   // ask Chrome to open it as a Custom Tab on top of the app
        try { a.startActivity(i); }
        catch (Exception e) { reply(a, null, "Google sign-in needs Chrome. Install or turn on Chrome, then try again.", false); }
    }

    /** Chrome sent the result back: dfshop://google?state=…&credential=… (or &error=…). */
    static boolean fromBrowser(MainActivity a, Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !BuildConfig.AUTH_SCHEME.equals(u.getScheme()) || !"google".equals(u.getHost())) return false;
        i.setData(null);
        String want = Store.get(a, STATE), got = u.getQueryParameter("state");
        if (want == null || !want.equals(got)) return true;          // not the sign-in this app started
        Store.put(a, STATE, null);
        String cred = u.getQueryParameter("credential"), err = u.getQueryParameter("error");
        // give the page a moment to load if Android had closed the app meanwhile
        a.web.postDelayed(() -> reply(a, cred, cred == null ? (err == null ? "Google sign-in did not finish. Please try again." : err) : null, false), 1200);
        return true;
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
