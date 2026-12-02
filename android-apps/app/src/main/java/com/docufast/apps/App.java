package com.docufast.apps;

import android.app.Application;

/** Starts before anything else, also when a push alert wakes the app. */
public class App extends Application {
    @Override public void onCreate() {
        super.onCreate();
        Notifs.ensure(this);
        Push.init(this);
    }
}
