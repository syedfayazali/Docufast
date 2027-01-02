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
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import androidx.core.content.FileProvider;
import java.io.File;

/** The app's one screen: the DocuFast customer site, rider page or shop portal, full-screen, plus the native bridge. */
public class MainActivity extends Activity {
    static volatile boolean visible;
    static volatile boolean pageSounds;   // the open page rings for new orders itself (Bridge.setPageSounds)
    static final String EXTRA_RELOAD = "reload";   // signed out by the app lock: start from the sign-in page
    static final int NAVY = Color.rgb(0x0B, 0x25, 0x59);
    private static final int REQ_FILE = 1, REQ_LOCATION = 2, REQ_NOTIFY = 3, REQ_CAMERA = 4;
    private PermissionRequest camRequest;   // DF Rider: the page asked for the camera (scan a label)

    WebView web;   // GoogleAuth posts its result once the page is loaded
    private FrameLayout root;
    private WebView popup;            // a payment window opened by the page (bank / card checks)
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;            // where the camera app saves a photo for printing
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private boolean riderWaitingForPermission;

    static boolean customer() { return "customer".equals(BuildConfig.FLAVOR); }
    static final String EXTRA_URL = "df_open_url";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Notifs.ensure(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(NAVY);
        setContentView(root);
        keepClearOfSystemBars(root);
        makeWeb();
        // the customer site's service worker also asks for the shared files: answer those too
        if (customer()) {
            try {
                ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                    @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest r) { return local(r.getUrl()); }
                });
            } catch (Exception ignored) { }
        }

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        // Back after Android closed the app in the background: open the page the customer was on, fresh.
        // (WebView.restoreState could leave an empty screen: the blank navy screen from recent apps.)
        web.loadUrl(pageOrStart(saved == null ? null : saved.getString(STATE_URL)));
        acceptFrom(getIntent());
        if (!customer()) askNotifications();
        else Notifs.ensure(this);   // DocuFast app: asks when the customer signs in (Bridge.customerPush)
    }

    /** Builds the page view (again after Android stopped its page process) and puts it under any payment window. */
    private void makeWeb() {
        web = new WebView(this);
        if (customer()) web.setBackgroundColor(NAVY);   // no white flash between the phone's splash and ours
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);       // order sounds
        // Smoother: draw the page ahead while it scrolls, and keep its process important while on screen
        // (Android then stops it less often, which caused blank screens and reloads).
        s.setOffscreenPreRaster(true);
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setSupportMultipleWindows(true);                  // payment windows (bank / card checks)
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setUserAgentString(s.getUserAgentString() + " DocuFastApp/" + BuildConfig.VERSION_NAME + " (" + BuildConfig.FLAVOR + ")");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.addJavascriptInterface(new Bridge(this), "DFNative");

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (!r.isForMainFrame() && isWeb(r.getUrl())) return false;   // frames inside our pages (print page, payment)
                return openOutside(r.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return local(r.getUrl()); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) showOffline(); }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { pageLoading = true; pageSounds = false; remember(url); }   // a new page says again whether it rings
            @Override public void onPageFinished(WebView v, String url) { pageLoading = false; remember(url); }
            @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) { remember(url); }
            // Android stopped the page's process (low memory while in the background, or a crash).
            // Without this the whole app was closed; now the page simply opens again where it was.
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                if (v == web) rebuildWeb();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (hasLocation()) { cb.invoke(origin, true, false); return; }
                geoOrigin = origin; geoCallback = cb;
                requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, REQ_LOCATION);
            }
            // DF Rider: the page's barcode scanner asks for the camera. Only our own site, only the camera.
            @Override public void onPermissionRequest(PermissionRequest r) {
                boolean video = false;
                for (String res : r.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) video = true;
                String host = r.getOrigin() == null ? "" : String.valueOf(r.getOrigin().getHost());
                if (!video || !"rider".equals(BuildConfig.FLAVOR) || !Uri.parse(BuildConfig.SITE).getHost().equals(host)) { r.deny(); return; }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { r.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE }); return; }
                camRequest = r;
                requestPermissions(new String[] { Manifest.permission.CAMERA }, REQ_CAMERA);
            }
            @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                cameraUri = null;
                Intent pick = p.createIntent();
                if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                Intent cam = takesImages(p.getAcceptTypes()) ? cameraIntent() : null;
                Intent go = pick;
                if (cam != null && p.isCaptureEnabled()) go = cam;                 // "Take a photo of a document"
                else if (cam != null) {                                            // gallery / files, plus the camera
                    go = Intent.createChooser(pick, null);
                    go.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { cam });
                }
                try { startActivityForResult(go, REQ_FILE); return true; }
                catch (ActivityNotFoundException e) { fileCallback = null; return false; }
            }
            // window.open from the page: a payment window stays in the app; a plain link opens in the browser
            @Override public boolean onCreateWindow(WebView v, boolean dialog, boolean userGesture, Message msg) {
                WebView.HitTestResult h = v.getHitTestResult();
                if (userGesture && h != null && h.getType() == WebView.HitTestResult.SRC_ANCHOR_TYPE && h.getExtra() != null) {
                    Uri u = Uri.parse(h.getExtra());
                    if (!openOutside(u)) v.loadUrl(u.toString());
                    return false;
                }
                openPopup(msg);
                return true;
            }
        });
        web.setDownloadListener((url, ua, disposition, mime, length) -> openExternal(Uri.parse(url)));
    }

    // ---- never leave the customer on an empty screen ----
    private static final String STATE_URL = "df_page";
    private String lastUrl;              // the page on screen (our own site only)
    private boolean pageLoading;
    private long pausedAt, lastRebuild;

    private void remember(String url) {
        if (url != null && ours(Uri.parse(url))) lastUrl = url;
    }
    /** Our own page to open again, or the start page. */
    private static String pageOrStart(String url) {
        return url != null && ours(Uri.parse(url)) ? url : BuildConfig.START_URL;
    }
    /** A new page view in place of the one whose page process is gone, opened where the customer was. */
    private void rebuildWeb() {
        if (isFinishing() || isDestroyed()) return;
        long now = System.currentTimeMillis();
        boolean again = now - lastRebuild < 60_000;    // gone twice in a minute: start from the start page
        lastRebuild = now;
        closePopup();
        WebView old = web;
        root.removeView(old);
        try { old.destroy(); } catch (Exception ignored) { }
        makeWeb();
        web.onResume();
        web.loadUrl(again ? BuildConfig.START_URL : pageOrStart(lastUrl));
    }
    /** Back in the app after a while: if the page stopped answering or shows nothing, open it again. */
    private void checkPageAlive() {
        if (pageLoading || popup != null) return;
        final WebView w = web;
        final boolean[] answered = { false };
        w.evaluateJavascript("!!(document.body&&document.body.childElementCount>0)", v -> {
            answered[0] = true;
            if (w == web && !"true".equals(v) && !pageLoading) web.loadUrl(pageOrStart(lastUrl));
        });
        w.postDelayed(() -> { if (!answered[0] && w == web && !isFinishing()) rebuildWeb(); }, 6000);
    }

    /** Android 13+: ask once for notifications (order updates; in DF Shop / DF Rider their alerts). */
    void askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !"1".equals(Store.get(this, "asked_notify"))) {
            Store.put(this, "asked_notify", "1");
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

    /** Our own sites (and the payment gateway's pages, which ours open) stay in the app. */
    static boolean isWeb(Uri u) {
        String scheme = String.valueOf(u.getScheme());
        return "https".equals(scheme) || "http".equals(scheme);
    }
    static boolean ours(Uri u) {
        if (!"https".equals(u.getScheme())) return false;
        String host = String.valueOf(u.getHost());
        if (host.equals("docufastindia.com") || host.endsWith(".docufastindia.com")) return true;
        if (BuildConfig.WEB.equals("https://" + host)) return true;                          // the customer site
        return customer() && (host.equals("api.razorpay.com") || host.equals("checkout.razorpay.com"));
    }

    /** Our own pages stay in the app; phone calls, UPI, maps, WhatsApp and other sites open outside. */
    private boolean openOutside(Uri u) {
        if (ours(u)) return false;
        return openScheme(u);
    }
    /** intent:, upi:, tel:, whatsapp:, other websites... -> the app that handles them. Always true. */
    boolean openScheme(Uri u) {
        String scheme = String.valueOf(u.getScheme());
        if ("intent".equals(scheme)) {
            try {
                Intent i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                i.addCategory(Intent.CATEGORY_BROWSABLE);   // a page may only open what a browser could
                i.setComponent(null);
                i.setSelector(null);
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
    /** Answers the app's own local addresses (shared files) without the internet. */
    private WebResourceResponse local(Uri u) { return customer() ? SharedFiles.serve(this, u) : null; }

    /** A window the page opened for a payment step (bank page, card check). Closes itself or with Back. */
    private void openPopup(Message msg) {
        closePopup();
        popup = new WebView(this);
        WebSettings s = popup.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setUserAgentString(web.getSettings().getUserAgentString());
        CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true);
        popup.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (isWeb(r.getUrl())) return false;                    // bank pages stay here
                openScheme(r.getUrl());                                 // UPI apps (GPay, PhonePe…) open outside
                // A window opened only to hand over to a UPI app has nothing to show: close it, or the
                // customer comes back to a white screen until they press Back.
                String at = v.getUrl();
                if (at == null || at.isEmpty() || at.startsWith("about:") || !isWeb(Uri.parse(at))) v.post(() -> closePopup());
                return true;
            }
            // its page process stopped: drop the window (the page under it is rebuilt by its own handler)
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                root.post(() -> { if (popup == v) closePopup(); });
                return true;
            }
        });
        popup.setWebChromeClient(new WebChromeClient() {
            @Override public void onCloseWindow(WebView w) { closePopup(); }
        });
        root.addView(popup, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ((WebView.WebViewTransport) msg.obj).setWebView(popup);
        msg.sendToTarget();
    }
    /** The page says the payment is finished: drop any payment window still on top. */
    void closePayWindow() { runOnUiThread(this::closePopup); }
    private void closePopup() {
        if (popup == null) return;
        root.removeView(popup);
        popup.destroy();
        popup = null;
    }

    // Can the page take photos? (accept is empty, any type, an image type or lists .jpg/.png)
    private static boolean takesImages(String[] accept) {
        if (accept == null || accept.length == 0) return true;
        for (String a : accept) {
            if (a == null) continue;
            for (String t : a.split(",")) {
                t = t.trim().toLowerCase();
                if (t.isEmpty() || t.equals("*/*") || t.startsWith("image/") || t.equals(".jpg") || t.equals(".jpeg") || t.equals(".png")) return true;
            }
        }
        return false;
    }
    /** The phone's camera app, saving into the app's own cache (shared only with the camera). */
    private Intent cameraIntent() {
        try {
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            if (i.resolveActivity(getPackageManager()) == null) return null;
            File dir = new File(getCacheDir(), "camera");
            if (!dir.exists() && !dir.mkdirs()) return null;
            File[] old = dir.listFiles();                      // photos from earlier orders are no longer needed
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 86_400_000L) f.delete();
            File f = new File(dir, "photo-" + System.currentTimeMillis() + ".jpg");
            cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".files", f);
            i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return i;
        } catch (Exception e) { return null; }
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

    /** Back: a payment window closes first; then the page may handle it through window.dfBack() (close a sheet,
     *  go to the first tab, or say it is the main screen); then the page history; on the main screen we ask before leaving. */
    private void goBack() {
        if (popup != null) { if (popup.canGoBack()) popup.goBack(); else closePopup(); return; }
        if (exitDialog != null && exitDialog.isShowing()) return;
        // window.dfBack() answers true (it handled Back), "exit" (this is the main screen) or false (not handled).
        web.evaluateJavascript("(function(){try{var r=window.dfBack&&window.dfBack();return r==='exit'?'exit':!!r}catch(e){return false}})()", handled -> {
            if ("true".equals(handled)) return;
            if ("\"exit\"".equals(handled)) { askExit(); return; }
            if (web.canGoBack()) web.goBack(); else askExit();
        });
    }
    private android.app.AlertDialog exitDialog;
    private void askExit() {
        if (isFinishing()) return;
        exitDialog = new android.app.AlertDialog.Builder(this)
                .setTitle("Exit " + getString(R.string.app_name) + "?")
                .setMessage(customer() ? "Your orders keep going. We'll notify you of updates."
                        : "rider".equals(BuildConfig.FLAVOR) ? "New delivery offers still ring while you're on duty."
                        : "New orders still ring and print while the app is closed.")
                .setNegativeButton("Stay", null)
                .setPositiveButton("Exit", (d, w) -> finish())
                .show();
    }
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { goBack(); }   // Android 12 and older

    boolean hasLocation() { return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED; }

    /** Rider page: on duty or carrying an order -> keep sharing location with the screen off. */
    void riderTracking(boolean on) {
        if (!on) { RiderService.stop(this); return; }
        // going on duty: new orders ring as notifications, so ask again if they are not allowed
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && hasLocation())
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
        if (hasLocation()) RiderService.start(this);
        else {
            riderWaitingForPermission = true;
            requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, REQ_LOCATION);
        }
    }

    // ---- DF Rider: can a new order ring with the app closed? ----
    private boolean notifyFromButton;

    /** Notifications allowed, and the "New delivery offers" sound channel not turned off. */
    boolean alertsAllowed() {
        android.app.NotificationManager m = getSystemService(android.app.NotificationManager.class);
        if (m == null || !m.areNotificationsEnabled()) return false;
        android.app.NotificationChannel ch = m.getNotificationChannel(Notifs.OFFERS);
        return ch == null || ch.getImportance() >= android.app.NotificationManager.IMPORTANCE_DEFAULT;
    }
    /** Android may stop the app in the background (battery saving) and miss orders. */
    boolean backgroundAllowed() {
        android.os.PowerManager pm = getSystemService(android.os.PowerManager.class);
        boolean unrestricted = pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
        android.app.ActivityManager am = getSystemService(android.app.ActivityManager.class);
        boolean blocked = Build.VERSION.SDK_INT >= 28 && am != null && am.isBackgroundRestricted();
        return unrestricted && !blocked;
    }
    String alertCheck() {
        return "{\"notify\":" + alertsAllowed() + ",\"battery\":" + backgroundAllowed() + "}";
    }
    void openAlertSettings(String which) {
        if ("notify".equals(which)) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notifyFromButton = true;
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
            } else openNotificationSettings();
            return;
        }
        // battery: the app's own settings page (Battery > Unrestricted; on Xiaomi, Vivo, Oppo also Autostart)
        openSettings(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
    }
    private void openNotificationSettings() {
        android.app.NotificationManager m = getSystemService(android.app.NotificationManager.class);
        Intent i = m != null && m.areNotificationsEnabled()
                ? new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_CHANNEL_ID, Notifs.OFFERS)
                : new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        openSettings(i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
    }
    private void openSettings(Intent i) {
        try { startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch (ActivityNotFoundException e) {
            try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
            catch (ActivityNotFoundException ignored) { }
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req == REQ_CAMERA) {
            if (camRequest != null) {
                if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) camRequest.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                else camRequest.deny();
                camRequest = null;
            }
            return;
        }
        if (req == REQ_NOTIFY) {
            // the rider tapped "Turn on" but Android no longer shows its question: open the settings page instead
            if (notifyFromButton && !alertsAllowed()) openNotificationSettings();
            notifyFromButton = false;
            sendToPage("{\"type\":\"alerts\"}");
            return;
        }
        if (req != REQ_LOCATION) return;
        // location answered: now ask for notifications (two questions at once and Android refuses the second)
        if ("rider".equals(BuildConfig.FLAVOR) && Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
        boolean granted = hasLocation();
        if (geoCallback != null) { geoCallback.invoke(geoOrigin, granted, false); geoCallback = null; }
        if (riderWaitingForPermission) { riderWaitingForPermission = false; if (granted) RiderService.start(this); }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_FILE && fileCallback != null) {
            Uri[] picked = null;
            if (result == RESULT_OK) {
                if (data != null && data.getClipData() != null) {             // several files
                    int n = data.getClipData().getItemCount();
                    picked = new Uri[n];
                    for (int k = 0; k < n; k++) picked[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data != null && data.getData() != null) picked = new Uri[] { data.getData() };
                else if (cameraUri != null) picked = new Uri[] { cameraUri };  // the photo the camera just took
            }
            fileCallback.onReceiveValue(picked);
            fileCallback = null;
            cameraUri = null;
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
        // a tapped notification: open its page (only pages of our own site)
        String page = i == null ? null : i.getStringExtra(EXTRA_URL);
        if (page == null && i != null && i.getExtras() != null && i.getExtras().containsKey("google.message_id")) page = i.getStringExtra("url");
        if (page != null && page.startsWith("/") && !page.startsWith("//") && !page.contains("\\")) {
            i.removeExtra(EXTRA_URL); i.removeExtra("url");
            web.loadUrl(BuildConfig.WEB + page);
            return;
        }
        if (GoogleAuth.fromBrowser(this, i)) return;
        if (customer() && SupaAuth.fromBrowser(this, i)) return;
        if (customer() && i != null && (Intent.ACTION_SEND.equals(i.getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(i.getAction()))) {
            int n = SharedFiles.take(this, i);
            setIntent(new Intent(this, MainActivity.class));     // handled: not again after a screen rotation
            web.loadUrl(BuildConfig.WEB + (n > 0 ? "/print/share?native=1" : "/print/share?none=1"));
            return;
        }
        if (customer() && i != null && Intent.ACTION_VIEW.equals(i.getAction()) && i.getData() != null && ours(i.getData())) {
            web.loadUrl(i.getData().toString());                  // a DocuFast link opened from WhatsApp, SMS...
            setIntent(new Intent(this, MainActivity.class));
            return;
        }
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

    @Override protected void onResume() {
        super.onResume(); visible = true; web.onResume();
        if (pausedAt > 0 && System.currentTimeMillis() - pausedAt > 2000) checkPageAlive();
        pausedAt = 0;
        GoogleAuth.resumed(this);
        if (customer()) SupaAuth.resumed(this);
        Updates.check(this);
    }
    @Override protected void onPause() { visible = false; pageSounds = false; pausedAt = System.currentTimeMillis(); CookieManager.getInstance().flush(); web.onPause(); super.onPause(); }
    // Only the page's address: the whole page history could be too big for Android to keep, and
    // restoring it could leave an empty screen.
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if (lastUrl != null) out.putString(STATE_URL, lastUrl); }
    @Override protected void onDestroy() { closePopup(); web.destroy(); super.onDestroy(); }
}
