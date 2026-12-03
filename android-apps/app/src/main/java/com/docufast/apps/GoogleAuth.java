package com.docufast.apps;

import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CredentialOption;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * "Continue with Google" in the apps. Google does not allow its sign-in page inside a WebView,
 * so Android's own Google account sheet is used. It gives a signed ID token for our web client
 * ID (from the server), which the page sends to the server to check -> {type:'google', credential}
 * or {type:'google', error|cancelled}. The app never sees the Google password.
 *
 * Step 1: the small account sheet at the bottom of the screen (every Google account on the phone).
 * Step 2, only if step 1 finds no account: the full-screen "Sign in with Google" page.
 * Each step gets a time limit, so the app can never be left waiting on a stuck Google screen:
 * a step that has not answered by then is cancelled and the page gets an error to show.
 */
final class GoogleAuth {
    private GoogleAuth() {}
    private static final long LIMIT_MS = 45_000;

    static void start(MainActivity a) {
        new Thread(() -> {
            String clientId;
            try {
                Net.Reply r = Net.call("GET", "/api/portal-config", null, null);
                clientId = r.ok() ? r.json().optString("googleClientId", "") : "";
            } catch (Exception e) { clientId = ""; }
            if (clientId.isEmpty() || "null".equals(clientId)) { reply(a, null, "Google sign-in is not available right now. Check your internet and try again.", false); return; }
            final String id = clientId;
            a.runOnUiThread(() -> ask(a, id, false));
        }).start();
    }

    private static void ask(MainActivity a, String clientId, boolean fullScreen) {
        CredentialOption opt = fullScreen
                ? new GetSignInWithGoogleOption.Builder(clientId).build()
                : new GetGoogleIdOption.Builder().setServerClientId(clientId)
                        .setFilterByAuthorizedAccounts(false).setAutoSelectEnabled(false).build();
        GetCredentialRequest req = new GetCredentialRequest.Builder().addCredentialOption(opt).build();
        CancellationSignal cancel = new CancellationSignal();
        AtomicBoolean done = new AtomicBoolean(false);
        Handler h = new Handler(Looper.getMainLooper());
        Runnable timeout = () -> {
            if (!done.compareAndSet(false, true)) return;
            cancel.cancel();
            reply(a, null, "Google did not answer. Close the app, open it again and try once more. (no answer)", false);
        };
        h.postDelayed(timeout, LIMIT_MS);
        CredentialManager.create(a).getCredentialAsync(a, req, cancel, a.getMainExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse res) {
                        if (!done.compareAndSet(false, true)) return;
                        h.removeCallbacks(timeout);
                        Credential c = res.getCredential();
                        if (c instanceof CustomCredential && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                            try { reply(a, GoogleIdTokenCredential.createFrom(c.getData()).getIdToken(), null, false); return; }
                            catch (Exception ignored) { }
                        }
                        reply(a, null, "Google sign-in did not work. Please try again. (" + c.getType() + ")", false);
                    }
                    @Override public void onError(GetCredentialException e) {
                        if (!done.compareAndSet(false, true)) return;
                        h.removeCallbacks(timeout);
                        if (e instanceof GetCredentialCancellationException) { reply(a, null, null, true); return; }
                        if (!fullScreen && e instanceof NoCredentialException) { ask(a, clientId, true); return; }
                        // The type in brackets tells us what Google reported, if the shop or rider sends a screenshot.
                        reply(a, null, "Google sign-in did not work. Make sure a Google account is added on this phone, then try again. (" + e.getType() + ")", false);
                    }
                });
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
