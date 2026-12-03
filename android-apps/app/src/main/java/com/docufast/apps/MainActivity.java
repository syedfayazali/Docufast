package com.docufast.apps;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

/** The app's one screen: the DocuFast rider page or shop portal, full-screen, plus the native bridge. */
public class MainActivity extends Activity {
    static volatile boolean visible;
    static final String EXTRA_RELOAD = "reload";   // signed out by the app lock: start from the sign-in page
    static final int NAVY = Color.rgb(0x0B, 0x25, 0x59);
    private static final int REQ_FILE = 1, REQ_LOCATION = 2, REQ_NOTIFY = 3;

    WebView web;   // GoogleAuth posts its result once the page is loaded
    private ValueCallback<Uri[]> fileCallback;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private boolean riderWaitingForPermission;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Notifs.ensure(this);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(NAVY);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        keepClearOfSystemBars(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);       // order sounds
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " DocuFastApp/" + BuildConfig.VERSION_NAME + " (" + BuildConfig.FLAVOR + ")");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.addJavascriptInterface(new Bridge(this), "DFNative");

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return openOutside(r.getUrl()); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) showOffline(); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (hasLocation()) { cb.invoke(origin, true, false); return; }
                geoOrigin = origin; geoCallback = cb;
                requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, REQ_LOCATION);
            }
            @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try { startActivityForResult(p.createIntent(), REQ_FILE); return true; }
                catch (ActivityNotFoundException e) { fileCallback = null; return false; }
            }
        });
        web.setDownloadListener((url, ua, disposition, mime, length) -> openExternal(Uri.parse(url)));

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        if (saved != null) web.restoreState(saved); else web.loadUrl(BuildConfig.START_URL);
        acceptFrom(getIntent());
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
        }
    }

    /** Android 15+ draws apps edge to edge: pad the page so nothing hides under the bars or keyboard. */
    private void keepClearOfSystemBars(FrameLayout root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) c.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
    }

    /** Our own pages stay in the app; phone calls, UPI, maps, WhatsApp and other sites open outside. */
    private boolean openOutside(Uri u) {
        String scheme = String.valueOf(u.getScheme()), host = String.valueOf(u.getHost());
        if (("https".equals(scheme) || "http".equals(scheme)) && (host.equals("docufastindia.com") || host.endsWith(".docufastindia.com"))) return false;
        if ("intent".equals(scheme)) {
            try {
                Intent i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                try { startActivity(i); } catch (ActivityNotFoundException e) {
                    String fallback = i.getStringExtra("browser_fallback_url");
                    if (fallback != null) openExternal(Uri.parse(fallback));
                }
            } catch (Exception ignored) { }
            return true;
        }
        openExternal(u);
        return true;
    }
    void openExternal(Uri u) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
    }

    private void showOffline() {
        String html = "<html><body style=\"margin:0;font-family:sans-serif;background:#F3F5F9;color:#0B1B3F;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center\">"
                + "<div style=\"padding:24px\"><h2 style=\"margin:0 0 8px\">No internet</h2><p style=\"color:#4A5878;margin:0 0 20px\">Check Wi-Fi or mobile data, then try again.</p>"
                + "<button style=\"height:48px;padding:0 28px;border:0;border-radius:12px;background:#0B2559;color:#fff;font-size:16px;font-weight:700\" onclick=\"location.replace('" + BuildConfig.START_URL + "')\">Try again</button></div></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private void goBack() { if (web.canGoBack()) web.goBack(); else finish(); }
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { goBack(); }   // Android 12 and older

    boolean hasLocation() { return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED; }

    /** Rider page: on duty or carrying an order -> keep sharing location with the screen off. */
    void riderTracking(boolean on) {
        if (!on) { RiderService.stop(this); return; }
        if (hasLocation()) RiderService.start(this);
        else {
            riderWaitingForPermission = true;
            requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, REQ_LOCATION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req != REQ_LOCATION) return;
        boolean granted = hasLocation();
        if (geoCallback != null) { geoCallback.invoke(geoOrigin, granted, false); geoCallback = null; }
        if (riderWaitingForPermission) { riderWaitingForPermission = false; if (granted) RiderService.start(this); }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            fileCallback = null;
        }
    }

    /** Sends an event to the page: window.dfNativeEvent(<json>). json must be a JSON text. */
    void sendToPage(String json) {
        runOnUiThread(() -> web.evaluateJavascript("window.dfNativeEvent && window.dfNativeEvent(" + json + ")", null));
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i); setIntent(i);
        if (i.getBooleanExtra(EXTRA_RELOAD, false)) { i.removeExtra(EXTRA_RELOAD); web.clearHistory(); web.loadUrl(BuildConfig.START_URL); return; }
        acceptFrom(i);
    }

    /** DF Shop: ask for the MPIN (or set one up) before showing the shop. */
    private void checkLock() {
        if (LockActivity.showing) return;
        if (AppLock.needsSetup(this)) startActivity(new Intent(this, LockActivity.class).putExtra(LockActivity.EXTRA_SETUP, true));
        else if (AppLock.needsUnlock(this)) startActivity(new Intent(this, LockActivity.class));
    }
    /** Called by the portal right after a sign-in on this phone. */
    void afterShopSignIn() { runOnUiThread(this::checkLock); }

    @Override protected void onStart() { super.onStart(); checkLock(); }
    @Override protected void onStop() { if (!LockActivity.showing && AppLock.enabled()) AppLock.seen(this); super.onStop(); }

    /** DF Rider: "Accept" on a ringing offer: stop the ring, take the delivery, tell the page. */
    private void acceptFrom(Intent i) {
        if (GoogleAuth.fromBrowser(this, i)) return;
        String id = i == null ? null : i.getStringExtra(OfferAlert.EXTRA_ACCEPT);
        if (id == null) return;
        String code = i.getStringExtra(OfferAlert.EXTRA_CODE);
        i.removeExtra(OfferAlert.EXTRA_ACCEPT);
        OfferAlert.stop(this, code);
        new Thread(() -> {
            String json;
            if ("test".equals(id)) {   // owner's test ring: nothing to take
                web.postDelayed(() -> sendToPage("{\"type\":\"offer\",\"ok\":true,\"message\":\"Test offer accepted. Nothing was booked.\"}"), 1500);
                return;
            }
            try {
                Net.Reply r = Net.call("POST", "/api/rider", new org.json.JSONObject().put("action", "accept").put("id", id), null);
                org.json.JSONObject j = r.json();
                String err = j != null ? j.optString("error", "") : "";
                json = new org.json.JSONObject().put("type", "offer").put("ok", r.ok())
                        .put("message", r.ok() ? "Delivery accepted. Go to the shop to collect it." : err.isEmpty() ? "Could not accept. Try again in the app." : err).toString();
            } catch (Exception e) {
                json = "{\"type\":\"offer\",\"ok\":false,\"message\":\"No internet. Accept it in the app.\"}";
            }
            final String out = json;
            // give the page a moment to load if the app was closed
            web.postDelayed(() -> sendToPage(out), 1500);
        }).start();
    }

    @Override protected void onResume() { super.onResume(); visible = true; web.onResume(); }
    @Override protected void onPause() { visible = false; GoogleAuth.lastPause = System.currentTimeMillis(); CookieManager.getInstance().flush(); web.onPause(); super.onPause(); }
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
