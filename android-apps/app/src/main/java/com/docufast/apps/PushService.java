package com.docufast.apps;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * Receives push alerts. With the app in the background Android shows them by itself (on the
 * alert's sound channel); with the app open we show them here so nothing is missed.
 */
public class PushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        // Google changed this phone's token: tell our server (needs a signed-in shop / rider)
        new Thread(() -> Push.send(getApplicationContext(), token)).start();
    }

    @Override public void onMessageReceived(RemoteMessage m) {
        RemoteMessage.Notification n = m.getNotification();
        if (n == null) return;
        String ch = m.getData().get("channel");
        if (ch == null || !(ch.equals(Notifs.ORDERS) || ch.equals(Notifs.OFFERS) || ch.equals(Notifs.PROBLEMS))) ch = Notifs.ORDERS;
        String tag = n.getTag();
        Notifs.ensure(this);
        Notifs.alert(this, ch, 5000 + ((tag != null ? tag : String.valueOf(System.currentTimeMillis())).hashCode() & 0xFFFF),
                n.getTitle() != null ? n.getTitle() : "DocuFast", n.getBody() != null ? n.getBody() : "");
    }
}
