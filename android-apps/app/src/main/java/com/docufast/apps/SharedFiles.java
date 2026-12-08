package com.docufast.apps;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceResponse;
import java.io.InputStream;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * DocuFast app: "Share -> DocuFast" from the gallery or Files. The shared files stay on the phone:
 * the app keeps their addresses in memory and the print page reads them from
 * <site>/__df_shared/<n> (answered here by the app, never sent over the internet). Nothing is
 * uploaded until the customer picks a shop and orders, exactly as before.
 */
final class SharedFiles {
    private SharedFiles() {}
    static final String PATH = "/__df_shared/";
    private static final int MAX = 10;   // the print page takes up to 10 files at once

    private static final class Item { Uri uri; String name, type; long size; }
    private static final List<Item> items = new ArrayList<>();

    /** Reads the files out of a SEND / SEND_MULTIPLE intent. Returns how many were kept. */
    static synchronized int take(Context c, Intent i) {
        items.clear();
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(i.getAction())) {
            Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
        } else {
            ArrayList<Uri> list = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        }
        if (uris.isEmpty() && i.getClipData() != null) {
            for (int n = 0; n < i.getClipData().getItemCount(); n++) {
                Uri u = i.getClipData().getItemAt(n).getUri();
                if (u != null) uris.add(u);
            }
        }
        ContentResolver cr = c.getContentResolver();
        for (Uri u : uris) {
            if (items.size() >= MAX) break;
            if (!"content".equals(u.getScheme())) continue;   // only other apps' shared content, never app files
            Item it = new Item();
            it.uri = u;
            it.type = cr.getType(u);
            it.name = "file-" + (items.size() + 1);
            try (Cursor q = cr.query(u, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
                if (q != null && q.moveToFirst()) {
                    String n = q.getString(0); if (n != null && !n.isEmpty()) it.name = n;
                    if (!q.isNull(1)) it.size = q.getLong(1);
                }
            } catch (Exception ignored) { }
            if (it.type == null) {
                String ext = MimeTypeMap.getFileExtensionFromUrl(it.name.replace(' ', '_'));
                it.type = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
            }
            if (it.type == null) it.type = "application/octet-stream";
            if (!(it.type.startsWith("image/") || it.type.equals("application/pdf")
                    || it.type.equals("application/vnd.openxmlformats-officedocument.wordprocessingml.document"))) continue;
            items.add(it);
        }
        return items.size();
    }

    /** [{i, name, type, size}] for the page. */
    static synchronized String list() {
        JSONArray a = new JSONArray();
        try { for (int n = 0; n < items.size(); n++) a.put(new JSONObject().put("i", n).put("name", items.get(n).name).put("type", items.get(n).type).put("size", items.get(n).size)); }
        catch (Exception ignored) { }
        return a.toString();
    }

    static synchronized void clear() { items.clear(); }

    /** Answers <site>/__df_shared/<n> with the file itself; null for any other address. */
    static WebResourceResponse serve(Context c, Uri u) {
        String path = u.getPath();
        if (path == null || !path.startsWith(PATH) || !u.toString().startsWith(BuildConfig.WEB + PATH)) return null;
        Item it;
        synchronized (SharedFiles.class) {
            int n; try { n = Integer.parseInt(path.substring(PATH.length())); } catch (Exception e) { n = -1; }
            it = n >= 0 && n < items.size() ? items.get(n) : null;
        }
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        if (it == null) return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", h, new java.io.ByteArrayInputStream(new byte[0]));
        try {
            InputStream in = c.getContentResolver().openInputStream(it.uri);
            h.put("x-name", URLEncoder.encode(it.name, "UTF-8").replace("+", "%20"));
            return new WebResourceResponse(it.type, null, 200, "OK", h, in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 410, "Gone", h, new java.io.ByteArrayInputStream(new byte[0]));
        }
    }
}
