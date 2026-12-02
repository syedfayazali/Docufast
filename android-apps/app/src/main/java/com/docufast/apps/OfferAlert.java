package com.docufast.apps;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/**
 * DF Rider: a new delivery offer rings on repeat (the channel's sound, again and again) until the
 * rider taps Accept or Reject, another rider takes it, or 90 seconds pass. Push alerts and the
 * app's own background check both come here, so one offer never rings twice.
 */
final class OfferAlert {
    private OfferAlert() {}
    static final String EXTRA_ACCEPT = "accept_offer_id", EXTRA_CODE = "offer_code";
    private static final long RING_MS = 90_000;

    static int noteId(String code) { return 7000 + (code.hashCode() & 0xFFFF); }
    private static String key(String code) { return "offer_" + code; }

    /** False when this offer already rang (or was answered) in the last 2 hours. */
    private static boolean firstTime(Context c, String code) {
        String at = Store.get(c, key(code));
        try { if (at != null && System.currentTimeMillis() - Long.parseLong(at) < 2 * 3600_000L) return false; } catch (NumberFormatException ignored) { }
        Store.put(c, key(code), String.valueOf(System.currentTimeMillis()));
        return true;
    }

    static void show(Context c, String offerId, String code, String title, String text) {
        if (code == null || code.isEmpty() || offerId == null || offerId.isEmpty() || !firstTime(c, code)) return;
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (m == null) return;
        int id = noteId(code);
        // Accept opens the app, which takes the delivery (Android lets only a screen start from a tap)
        Intent accept = new Intent(c, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_ACCEPT, offerId).putExtra(EXTRA_CODE, code);
        PendingIntent acceptPi = PendingIntent.getActivity(c, id, accept, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent reject = new Intent(c, OfferActionReceiver.class).putExtra(EXTRA_CODE, code);
        PendingIntent rejectPi = PendingIntent.getBroadcast(c, id, reject, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, Notifs.OFFERS)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(MainActivity.NAVY)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_CALL)
                .setOngoing(true)
                .setAutoCancel(true)
                .setTimeoutAfter(RING_MS)
                .setContentIntent(Notifs.openApp(c))
                .addAction(new Notification.Action.Builder(null, "Accept", acceptPi).build())
                .addAction(new Notification.Action.Builder(null, "Reject", rejectPi).build())
                .build();
        n.flags |= Notification.FLAG_INSISTENT;   // keep ringing until answered
        m.notify(id, n);
    }

    /** Stop ringing: answered, or another rider took it. */
    static void stop(Context c, String code) {
        if (code == null || code.isEmpty()) return;
        Store.put(c, key(code), String.valueOf(System.currentTimeMillis()));
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (m != null) m.cancel(noteId(code));
    }
}
