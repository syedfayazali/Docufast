package com.docufast.apps;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** "Reject" on a ringing delivery offer: stop ringing. The offer stays open for other riders. */
public class OfferActionReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        OfferAlert.stop(c, i.getStringExtra(OfferAlert.EXTRA_CODE));
    }
}
