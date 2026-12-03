package com.docufast.apps;

import android.content.Context;
import android.content.Intent;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * DF Shop: after signing in, the shop sets a 4-digit MPIN; the app asks for it (or a fingerprint)
 * when opened after being away for LOCK_AFTER_MS. The MPIN never leaves the phone: only a salted
 * PBKDF2 hash is kept in the app's private storage. 5 wrong tries, or "Forgot MPIN", signs the
 * shop out of this phone; they sign in again with Google and set a new MPIN.
 * Phone printing and order alerts keep working while the screen is locked.
 */
final class AppLock {
    private AppLock() {}
    static final long LOCK_AFTER_MS = 2 * 60 * 1000;
    static final int MAX_TRIES = 5;
    private static final String HASH = "mpin_hash", SALT = "mpin_salt", TRIES = "mpin_tries", SEEN = "lock_last_seen";

    static boolean enabled() { return "shop".equals(BuildConfig.FLAVOR); }
    static boolean signedIn(Context c) { return Store.get(c, Store.SHOP_AUTH) != null; }
    static boolean hasMpin(Context c) { return Store.get(c, HASH) != null; }

    /** Should the lock (or MPIN setup) show now? */
    static boolean needsSetup(Context c) { return enabled() && signedIn(c) && !hasMpin(c); }
    static boolean needsUnlock(Context c) {
        if (!enabled() || !signedIn(c) || !hasMpin(c)) return false;
        String s = Store.get(c, SEEN);
        long seen = s == null ? 0 : Long.parseLong(s);
        return System.currentTimeMillis() - seen > LOCK_AFTER_MS;
    }
    /** The shop was looking at the app just now (left it, or unlocked it). */
    static void seen(Context c) { Store.put(c, SEEN, String.valueOf(System.currentTimeMillis())); }

    static void setMpin(Context c, String pin) {
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        Store.put(c, SALT, Base64.encodeToString(salt, Base64.NO_WRAP));
        Store.put(c, HASH, hash(pin, salt));
        Store.put(c, TRIES, null);
        seen(c);
    }

    /** true = right. Counts wrong tries. */
    static boolean check(Context c, String pin) {
        String salt = Store.get(c, SALT), want = Store.get(c, HASH);
        if (salt == null || want == null) return false;
        boolean ok = MessageDigest.isEqual(want.getBytes(), hash(pin, Base64.decode(salt, Base64.NO_WRAP)).getBytes());
        if (ok) { Store.put(c, TRIES, null); seen(c); }
        else Store.put(c, TRIES, String.valueOf(triesUsed(c) + 1));
        return ok;
    }
    static int triesUsed(Context c) { String t = Store.get(c, TRIES); return t == null ? 0 : Integer.parseInt(t); }
    static void unlockedByFingerprint(Context c) { Store.put(c, TRIES, null); seen(c); }

    static void clear(Context c) { Store.put(c, HASH, null); Store.put(c, SALT, null); Store.put(c, TRIES, null); Store.put(c, SEEN, null); }

    /** Signs the shop out of this phone completely (lock forgotten or too many wrong MPINs). */
    static void signOut(Context c) {
        Push.unregister(c);                       // uses the sign-in, so first
        Store.put(c, Store.SHOP_AUTH, null);
        Store.flag(c, Store.PHONE_PRINTING, false);
        PrintService.stop(c);
        clear(c);
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        WebStorage.getInstance().deleteAllData();   // the portal's saved sign-in
        c.startActivity(new Intent(c, MainActivity.class).putExtra(MainActivity.EXTRA_RELOAD, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
    }

    private static String hash(String pin, byte[] salt) {
        try {
            SecretKeyFactory f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            byte[] h = f.generateSecret(new PBEKeySpec(pin.toCharArray(), salt, 20000, 256)).getEncoded();
            return Base64.encodeToString(h, Base64.NO_WRAP);
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
}
