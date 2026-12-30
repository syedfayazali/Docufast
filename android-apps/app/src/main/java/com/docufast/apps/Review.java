package com.docufast.apps;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.google.android.play.core.review.ReviewInfo;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

/**
 * DocuFast 2.6: "Rate DocuFast" and "Share DocuFast".
 * Rating uses Google Play's in-app review card (the customer rates without leaving the app).
 * Google decides whether the card shows; when it can't (limit reached, not installed from Play),
 * askedByTap = true opens the Play listing instead, so a tap on "Rate DocuFast" always does something.
 */
final class Review {
    private Review() {}

    static void rate(Activity a, boolean askedByTap) {
        try {
            ReviewManager m = ReviewManagerFactory.create(a.getApplicationContext());
            m.requestReviewFlow().addOnCompleteListener(t -> {
                if (t.isSuccessful()) {
                    ReviewInfo info = t.getResult();
                    long start = System.currentTimeMillis();
                    m.launchReviewFlow(a, info).addOnCompleteListener(done -> {
                        // The card returns at once when Google chose not to show it.
                        if (askedByTap && System.currentTimeMillis() - start < 800) openListing(a);
                    });
                } else if (askedByTap) openListing(a);
            });
        } catch (Exception e) {
            if (askedByTap) openListing(a);
        }
    }

    static void openListing(Activity a) {
        String id = a.getPackageName();
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + id)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch (ActivityNotFoundException e) {
            try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + id))); } catch (Exception ignored) { }
        }
    }

    /** Android's share sheet (WhatsApp, Instagram, SMS…) with the given text. */
    static void share(Activity a, String text) {
        try {
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
            a.startActivity(Intent.createChooser(send, "Share DocuFast"));
        } catch (Exception ignored) { }
    }
}
