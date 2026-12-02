package com.docufast.apps;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** DF Shop: after the phone restarts, phone printing comes back on by itself. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (Intent.ACTION_BOOT_COMPLETED.equals(i.getAction()) && PrintService.wanted(c)) PrintService.start(c);
    }
}
