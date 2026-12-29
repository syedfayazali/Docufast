package com.docufast.apps;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * Receives push alerts. With the app in the background Android shows them by itself (on the
 * alert's sound channel); with the app open we show them here so nothing is missed.
 */
public class PushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        // Google changed this phone's token: tell our server (needs a signed-in shop / rider / customer)
        new Thread(() -> Push.send(getApplicationContext(), token)).start();
    }

    @Override public void onMessageReceived(RemoteMessage m) {
        java.util.Map<String, String> d = m.getData();
        String type = d.get("type");
        if ("offer".equals(type)) {           // DF Rider: ring until Accept / Reject (not while the app is open: the page rings)
            if (!MainActivity.visible) { Notifs.ensure(this); OfferAlert.show(this, d.get("id"), d.get("code"), d.get("title"), d.get("body")); }
            return;
        }
        if ("offer_gone".equals(type)) { OfferAlert.stop(this, d.get("code")); return; }
        RemoteMessage.Notification n = m.getNotification();
        if (n == null) return;
        String ch = d.get("channel");
        if (MainActivity.customer()) {
            if (!Notifs.PROMOS.equals(ch)) ch = Notifs.UPDATES;
        } else if (ch == null || !(ch.equals(Notifs.ORDERS) || ch.equals(Notifs.OFFERS) || ch.equals(Notifs.PROBLEMS) || ch.equals(Notifs.DONE) || ch.equals(Notifs.ATTENTION)
                || ch.equals(Notifs.COUNTER) || ch.equals(Notifs.NEEDS))) ch = Notifs.ORDERS;
        // DF Shop open on screen and ringing by itself: don't ring a second time for what the page shows.
        if (MainActivity.visible && MainActivity.pageSounds && "shop".equals(BuildConfig.FLAVOR)
                && (ch.equals(Notifs.ORDERS) || ch.equals(Notifs.COUNTER) || ch.equals(Notifs.PROBLEMS))) return;
        String tag = n.getTag();
        Notifs.ensure(this);
        // offer pictures: only from our own server, and small
        android.graphics.Bitmap pic = null;
        String img = d.get("image");
        if (img != null && img.startsWith(BuildConfig.SITE + "/api/push-image/")) {
            try (java.io.InputStream in = new java.net.URL(img).openStream()) { pic = android.graphics.BitmapFactory.decodeStream(in); } catch (Exception ignored) { }
        }
        Notifs.alert(this, ch, 5000 + ((tag != null ? tag : String.valueOf(System.currentTimeMillis())).hashCode() & 0xFFFF),
                n.getTitle() != null ? n.getTitle() : "DocuFast", n.getBody() != null ? n.getBody() : "", d.get("url"), pic);
    }
}
