package com.docufast.apps.print;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Finds IPP printers on the shop Wi-Fi (Bonjour/mDNS "_ipp._tcp", how AirPrint and Mopria find
 * printers), for a few seconds, then reports [{host, port, path, name}].
 */
public final class Discovery {
    public interface Done { void found(JSONArray printers); }
    private Discovery() {}

    public static void find(Context ctx, long millis, Done done) {
        final Context c = ctx.getApplicationContext();
        final Handler main = new Handler(Looper.getMainLooper());
        final NsdManager nsd = (NsdManager) c.getSystemService(Context.NSD_SERVICE);
        final WifiManager wifi = (WifiManager) c.getSystemService(Context.WIFI_SERVICE);
        final WifiManager.MulticastLock lock = wifi == null ? null : wifi.createMulticastLock("docufast-printers");
        final List<JSONObject> found = new ArrayList<>();
        final Deque<NsdServiceInfo> toResolve = new ArrayDeque<>();
        final boolean[] resolving = { false }, finished = { false };
        if (lock != null) { lock.setReferenceCounted(false); lock.acquire(); }

        final Runnable[] next = new Runnable[1];
        next[0] = () -> {                                   // older Android resolves one service at a time
            if (resolving[0] || finished[0] || toResolve.isEmpty()) return;
            resolving[0] = true;
            nsd.resolveService(toResolve.poll(), new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo s, int err) { main.post(() -> { resolving[0] = false; next[0].run(); }); }
                @Override public void onServiceResolved(NsdServiceInfo s) {
                    main.post(() -> {
                        resolving[0] = false;
                        try {
                            if (s.getHost() != null) {
                                String host = s.getHost().getHostAddress();
                                Map<String, byte[]> txt = s.getAttributes();
                                String rp = txt(txt, "rp"), ty = txt(txt, "ty");
                                boolean dup = false;
                                for (JSONObject o : found) if (o.optString("host").equals(host)) dup = true;
                                if (!dup && host != null && !host.contains(":")) {   // IPv4 only (simplest for printers)
                                    found.add(new JSONObject().put("host", host).put("port", s.getPort())
                                            .put("path", "/" + (rp == null ? "ipp/print" : rp))
                                            .put("name", ty != null ? ty : s.getServiceName()));
                                }
                            }
                        } catch (Exception ignored) { }
                        next[0].run();
                    });
                }
            });
        };

        final NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onDiscoveryStarted(String type) { }
            @Override public void onDiscoveryStopped(String type) { }
            @Override public void onStartDiscoveryFailed(String type, int err) { }
            @Override public void onStopDiscoveryFailed(String type, int err) { }
            @Override public void onServiceLost(NsdServiceInfo s) { }
            @Override public void onServiceFound(NsdServiceInfo s) { main.post(() -> { toResolve.add(s); next[0].run(); }); }
        };
        try { nsd.discoverServices("_ipp._tcp", NsdManager.PROTOCOL_DNS_SD, listener); } catch (Exception ignored) { }

        main.postDelayed(() -> {
            finished[0] = true;
            try { nsd.stopServiceDiscovery(listener); } catch (Exception ignored) { }
            if (lock != null) lock.release();
            done.found(new JSONArray(found));
        }, millis);
    }

    private static String txt(Map<String, byte[]> t, String k) {
        if (t == null) return null;
        byte[] v = t.get(k);
        return v == null ? null : new String(v, StandardCharsets.UTF_8);
    }
}
