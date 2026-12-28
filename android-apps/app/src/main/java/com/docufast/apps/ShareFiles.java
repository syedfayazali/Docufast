package com.docufast.apps;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * DocuFast app: shares the customer's own documents (My Documents) to WhatsApp, email and so on.
 * The page gives short-lived download links from DocuFast's private storage; the files are copied
 * into the app's cache (cleared on every share) and handed to Android's share sheet.
 */
final class ShareFiles {
    private static final long MAX = 20L * 1024 * 1024;

    static void share(MainActivity a, String json) {
        new Thread(() -> {
            try {
                JSONArray list = new JSONArray(json);
                if (list.length() == 0 || list.length() > 10) return;
                File dir = new File(a.getCacheDir(), "share");
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete();
                dir.mkdirs();
                ArrayList<Uri> uris = new ArrayList<>();
                String type = null;
                for (int i = 0; i < list.length(); i++) {
                    JSONObject o = list.getJSONObject(i);
                    URL url = new URL(o.getString("url"));
                    // Only DocuFast's own storage links.
                    if (!"https".equals(url.getProtocol()) || !url.getHost().endsWith(".supabase.co")) continue;
                    String name = o.optString("name", "document").replaceAll("[^A-Za-z0-9._\\- ]", "_");
                    if (name.isEmpty()) name = "document";
                    File out = new File(dir, (i + 1) + "-" + name);
                    HttpURLConnection c = (HttpURLConnection) url.openConnection();
                    c.setConnectTimeout(15000); c.setReadTimeout(30000);
                    long total = 0;
                    try (InputStream in = c.getInputStream(); FileOutputStream fo = new FileOutputStream(out)) {
                        byte[] buf = new byte[32768]; int n;
                        while ((n = in.read(buf)) > 0) { total += n; if (total > MAX) throw new Exception("too big"); fo.write(buf, 0, n); }
                    } finally { c.disconnect(); }
                    uris.add(FileProvider.getUriForFile(a, a.getPackageName() + ".files", out));
                    String m = o.optString("mime", "");
                    if (m.isEmpty()) m = name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/*";
                    type = type == null ? m : (type.equals(m) ? type : "*/*");
                }
                if (uris.isEmpty()) throw new Exception("none");
                Intent send = new Intent(uris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
                send.setType(type);
                if (uris.size() == 1) send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
                else send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                ClipData clip = ClipData.newRawUri("", uris.get(0));
                for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
                send.setClipData(clip);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "Share");
                a.runOnUiThread(() -> { try { a.startActivity(chooser); } catch (Exception ignored) { } });
            } catch (Exception e) {
                a.runOnUiThread(() -> Toast.makeText(a, "Could not share. Please try again.", Toast.LENGTH_SHORT).show());
            }
        }).start();
    }
}
