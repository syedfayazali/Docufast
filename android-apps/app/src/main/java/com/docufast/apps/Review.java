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
 * Google decides whether the card shows; the page hears whether it did and picks the fallback.
 */
final class Review {
    private Review() {}

    /** Shows Google's rating card if Google allows it now, then tells the page {type:'review', shown}.
     *  The page decides what to do when it didn't show (feedback before launch, the Play page after). */
    static void rate(MainActivity a, boolean askedByTap) {
        try {
            ReviewManager m = ReviewManagerFactory.create(a.getApplicationContext());
            m.requestReviewFlow().addOnCompleteListener(t -> {
                if (!t.isSuccessful()) { answer(a, false); return; }
                ReviewInfo info = t.getResult();
                long start = System.currentTimeMillis();
                // The flow returns at once when Google chose not to show the card.
                m.launchReviewFlow(a, info).addOnCompleteListener(done -> answer(a, System.currentTimeMillis() - start >= 800));
            });
        } catch (Exception e) {
            answer(a, false);
        }
    }

    private static void answer(MainActivity a, boolean shown) {
        a.sendToPage("{\"type\":\"review\",\"shown\":" + shown + "}");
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
