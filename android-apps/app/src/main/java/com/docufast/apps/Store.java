package com.docufast.apps;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.UUID;

/** Small settings kept in the app's private storage (never shared with other apps). */
final class Store {
    private Store() {}
    private static SharedPreferences p(Context c) { return c.getSharedPreferences("docufast", Context.MODE_PRIVATE); }
    static String get(Context c, String k) { return p(c).getString(k, null); }
    static void put(Context c, String k, String v) { if (v == null) p(c).edit().remove(k).apply(); else p(c).edit().putString(k, v).apply(); }
    static boolean flag(Context c, String k) { return p(c).getBoolean(k, false); }
    static void flag(Context c, String k, boolean v) { p(c).edit().putBoolean(k, v).apply(); }

    /** A random id for this phone, made once (not the phone's hardware id). */
    static String deviceId(Context c) {
        String id = get(c, "device_id");
        if (id == null) { id = "and-" + UUID.randomUUID().toString().replace("-", ""); put(c, "device_id", id); }
        return id;
    }

    // Shop app
    static final String SHOP_AUTH = "shop_auth";          // the portal's sign-in headers, as JSON
    static final String PRINTER = "printer";              // chosen printer, as JSON {host,port,path,name}
    static final String PHONE_PRINTING = "phone_printing";
    static final String SCANNER = "scanner";              // scanner that worked, as JSON {host,port,root,name}
}
