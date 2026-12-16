package com.docufast.apps;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;

/** Notification channels (each with its own DocuFast sound) and helpers. */
final class Notifs {
    private Notifs() {}
    // "2" ids: Android never changes a channel's sound once made, so new sounds need new channels.
    static final String STATUS = "status", OFFERS = "offers2", ORDERS = "orders2", PROBLEMS = "problems2", DONE = "done", ATTENTION = "attention";
    // DF Shop 1.3: pay-at-counter orders and "needs attention" (printer stopped, orders waiting) ring with their own sounds
    static final String COUNTER = "counter", NEEDS = "attention2";
    // DocuFast customer app: order updates, and offers & news (a separate channel customers can mute alone)
    static final String UPDATES = "order_updates", PROMOS = "promos";
    private static final String[] OLD = { "offers", "orders", "problems" };

    static void ensure(Context c) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (m == null) return;
        if ("customer".equals(BuildConfig.FLAVOR)) {
            NotificationChannel u = new NotificationChannel(UPDATES, "Order updates", NotificationManager.IMPORTANCE_HIGH);
            u.setDescription("Printed, ready to collect, out for delivery, delivered");
            m.createNotificationChannel(u);
            NotificationChannel o = new NotificationChannel(PROMOS, "Offers & news", NotificationManager.IMPORTANCE_DEFAULT);
            o.setDescription("Discounts and new services from DocuFast. Turn this off to stop offers but keep order updates.");
            m.createNotificationChannel(o);
            return;
        }
        NotificationChannel s = new NotificationChannel(STATUS, "Running in the background", NotificationManager.IMPORTANCE_LOW);
        s.setDescription("Shown while the app shares location or prints orders");
        m.createNotificationChannel(s);
        for (String old : OLD) m.deleteNotificationChannel(old);
        m.createNotificationChannel(loud(c, OFFERS, "New delivery offers (rings until you answer)", "offer"));
        m.createNotificationChannel(loud(c, ORDERS, "New orders", "order"));
        m.createNotificationChannel(loud(c, PROBLEMS, "Printing problems", "problem"));
        m.createNotificationChannel(loud(c, DONE, "Printed", "printed"));
        m.createNotificationChannel(loud(c, ATTENTION, "Phone printing stopped", "stopped"));
        if ("shop".equals(BuildConfig.FLAVOR)) {
            m.createNotificationChannel(loud(c, COUNTER, "Pay-at-counter orders", "counter"));
            m.createNotificationChannel(loud(c, NEEDS, "Needs attention (printer, waiting orders)", "attention"));
        }
    }
    private static NotificationChannel loud(Context c, String id, String name, String sound) {
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setSound(Uri.parse("android.resource://" + c.getPackageName() + "/raw/" + sound),
                new AudioAttributes.Builder()
                        // offers ring like a call (loud, through Do Not Disturb call settings); the rest are notifications
                        .setUsage(OFFERS.equals(id) ? AudioAttributes.USAGE_NOTIFICATION_RINGTONE : AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        ch.enableVibration(true);
        return ch;
    }

    static PendingIntent openApp(Context c) { return openApp(c, null, 0); }
    /** Opens the app; with a page (url, inside our own site) the app shows that page. */
    static PendingIntent openApp(Context c, String url, int req) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (url != null && !url.isEmpty()) i.putExtra(MainActivity.EXTRA_URL, url);
        return PendingIntent.getActivity(c, req, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** The small "running" notification a background service must show. */
    static Notification ongoing(Context c, String title, String text) {
        return new Notification.Builder(c, STATUS)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(MainActivity.NAVY)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openApp(c))
                .build();
    }

    static void alert(Context c, String channel, int id, String title, String text) { alert(c, channel, id, title, text, null, null); }
    static void alert(Context c, String channel, int id, String title, String text, String url, android.graphics.Bitmap picture) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (m == null) return;
        Notification.Builder b = new Notification.Builder(c, channel)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(MainActivity.NAVY)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(openApp(c, url, id));
        if (picture != null) b.setLargeIcon(picture).setStyle(new Notification.BigPictureStyle().bigPicture(picture).setSummaryText(text));
        else b.setStyle(new Notification.BigTextStyle().bigText(text));
        m.notify(id, b.build());
    }
    static void update(Context c, int id, Notification n) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (m != null) m.notify(id, n);
    }
}
