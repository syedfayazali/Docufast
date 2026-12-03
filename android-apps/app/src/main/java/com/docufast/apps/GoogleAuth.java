package com.docufast.apps;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import org.json.JSONObject;

/**
 * "Continue with Google" in the apps. Google does not allow its sign-in page inside a WebView,
 * so Android's own Google account sheet is used. It gives a signed ID token for our web client
 * ID (from the server), which the page sends to the server to check -> {type:'google', credential}
 * or {type:'google', error|cancelled}. The app never sees the Google password.
 */
final class GoogleAuth {
    private GoogleAuth() {}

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
        GetCredentialRequest req = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).build())
                .build();
        CredentialManager.create(a).getCredentialAsync(a, req, new CancellationSignal(), a.getMainExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse res) {
                        Credential c = res.getCredential();
                        if (c instanceof CustomCredential && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                            try { reply(a, GoogleIdTokenCredential.createFrom(c.getData()).getIdToken(), null, false); return; }
                            catch (Exception ignored) { }
                        }
                        reply(a, null, "Google sign-in did not work. Please try again.", false);
                    }
                    @Override public void onError(GetCredentialException e) {
                        boolean cancelled = e instanceof GetCredentialCancellationException;
                        reply(a, null, cancelled ? null : "Google sign-in did not work. Make sure a Google account is added on this phone, then try again.", cancelled);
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
