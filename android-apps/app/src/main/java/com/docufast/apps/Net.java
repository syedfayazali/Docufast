package com.docufast.apps;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import org.json.JSONObject;

/** Calls to print.docufastindia.com from background services. Uses the app's sign-in (cookie or shop headers). */
final class Net {
    private Net() {}

    static final class Reply {
        final int code; final String body;
        Reply(int code, String body) { this.code = code; this.body = body; }
        boolean ok() { return code >= 200 && code < 300; }
        JSONObject json() { try { return new JSONObject(body); } catch (Exception e) { return new JSONObject(); } }
    }

    static Reply call(String method, String path, JSONObject body, JSONObject headers) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(BuildConfig.SITE + path).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestMethod(method);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("User-Agent", "DocuFastApp/" + BuildConfig.VERSION_NAME + " (" + BuildConfig.FLAVOR + ")");
            String cookie = CookieManager.getInstance().getCookie(BuildConfig.SITE);
            if (cookie != null) c.setRequestProperty("Cookie", cookie);
            if (headers != null) for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, headers.optString(k)); }
            if (body != null) {
                byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = c.getOutputStream()) { o.write(b); }
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            return new Reply(code, in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8));
        } finally { c.disconnect(); }
    }

    /** Downloads a file (the signed /api/files link) into dest. */
    static File download(String url, File dest) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(120000);
            if (c.getResponseCode() != 200) throw new IOException("Could not download the file (HTTP " + c.getResponseCode() + ")");
            try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(dest)) {
                byte[] buf = new byte[64 * 1024]; int n;
                while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
            }
            return dest;
        } finally { c.disconnect(); }
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024]; int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        in.close();
        return b.toByteArray();
    }
}
