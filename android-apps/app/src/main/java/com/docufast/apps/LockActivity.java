package com.docufast.apps;

import android.app.AlertDialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.fragment.app.FragmentActivity;

/** DF Shop lock screen: set a 4-digit MPIN after sign-in, then unlock with it or a fingerprint. */
public class LockActivity extends FragmentActivity {
    static final String EXTRA_SETUP = "setup";
    static volatile boolean showing;
    private static final int LEN = 4;
    private static final int NAVY = Color.rgb(0x0B, 0x25, 0x59), GOLD = Color.rgb(0xFF, 0xB3, 0x0F), SOFT = Color.argb(0x33, 0xFF, 0xFF, 0xFF);

    private boolean setup;
    private String first;            // setup: the MPIN typed the first time
    private final StringBuilder typed = new StringBuilder();
    private TextView title, sub, msg;
    private final View[] dots = new View[LEN];

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setup = getIntent().getBooleanExtra(EXTRA_SETUP, false);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(NAVY);
        root.setPadding(dp(24), dp(72), dp(24), dp(24));

        title = text(22, true, Color.WHITE); root.addView(title);
        sub = text(14, false, Color.argb(0xCC, 0xFF, 0xFF, 0xFF)); sub.setPadding(0, dp(8), 0, 0); root.addView(sub);

        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER);
        row.setPadding(0, dp(28), 0, dp(10));
        for (int i = 0; i < LEN; i++) {
            View d = new View(this);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(16), dp(16));
            lp.setMargins(dp(10), 0, dp(10), 0);
            row.addView(d, lp);
            dots[i] = d;
        }
        root.addView(row);
        msg = text(14, true, GOLD); msg.setMinHeight(dp(24)); root.addView(msg);

        GridLayout pad = new GridLayout(this);
        pad.setColumnCount(3);
        pad.setPadding(0, dp(16), 0, 0);
        String[] keys = { "1", "2", "3", "4", "5", "6", "7", "8", "9", canFingerprint() && !setup ? "FP" : "", "0", "DEL" };
        for (String k : keys) pad.addView(key(k));
        root.addView(pad);

        TextView forgot = text(14, true, Color.WHITE);
        forgot.setText(setup ? "" : "Forgot MPIN? Sign out");
        forgot.setPadding(dp(12), dp(24), dp(12), dp(12));
        forgot.setOnClickListener(v -> confirmSignOut());
        root.addView(forgot);

        setContentView(root);
        paint();
        if (!setup && canFingerprint()) root.post(this::fingerprint);
    }

    @Override protected void onStart() { super.onStart(); showing = true; }
    @Override protected void onStop() { showing = false; super.onStop(); }
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { moveTaskToBack(true); }   // the lock cannot be skipped

    private void paint() {
        if (setup) {
            title.setText(first == null ? "Set your MPIN" : "Type it again");
            sub.setText(first == null ? "4 digits to open DF Shop on this phone. Don't use 1234 or your birthday." : "To make sure it's right.");
        } else {
            title.setText("Enter MPIN");
            sub.setText(canFingerprint() ? "Or use your fingerprint" : "To open DF Shop");
        }
        for (int i = 0; i < LEN; i++) {
            GradientDrawable g = new GradientDrawable();
            g.setShape(GradientDrawable.OVAL);
            g.setColor(i < typed.length() ? GOLD : Color.TRANSPARENT);
            g.setStroke(dp(2), i < typed.length() ? GOLD : Color.WHITE);
            dots[i].setBackground(g);
        }
    }

    private View key(String k) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(k.length() == 1 ? 26 : 15);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setText("DEL".equals(k) ? "⌫" : "FP".equals(k) ? "Fingerprint" : k);
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(k.length() == 1 ? SOFT : Color.TRANSPARENT);
        b.setBackground(g);
        GridLayout.LayoutParams lp = new GridLayout.LayoutParams();
        lp.width = dp(78); lp.height = dp(78);
        lp.setMargins(dp(12), dp(8), dp(12), dp(8));
        b.setLayoutParams(lp);
        if (k.isEmpty()) { b.setEnabled(false); b.setText(""); return b; }
        b.setOnClickListener(v -> {
            v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
            if ("DEL".equals(k)) { if (typed.length() > 0) typed.deleteCharAt(typed.length() - 1); paint(); return; }
            if ("FP".equals(k)) { fingerprint(); return; }
            if (typed.length() < LEN) { typed.append(k); paint(); }
            if (typed.length() == LEN) v.postDelayed(this::done, 120);
        });
        return b;
    }

    private void done() {
        String pin = typed.toString();
        typed.setLength(0);
        if (setup) {
            if (first == null) {
                if (weak(pin)) { msg.setText("Too easy to guess. Choose another."); paint(); return; }
                first = pin; msg.setText(""); paint(); return;
            }
            if (!first.equals(pin)) { first = null; msg.setText("They didn't match. Start again."); paint(); return; }
            AppLock.setMpin(this, pin);
            finish();
            return;
        }
        if (AppLock.check(this, pin)) { finish(); return; }
        int left = AppLock.MAX_TRIES - AppLock.triesUsed(this);
        if (left <= 0) { AppLock.signOut(this); finish(); return; }
        msg.setText("Wrong MPIN. " + left + (left == 1 ? " try" : " tries") + " left.");
        paint();
    }

    private static boolean weak(String p) {
        if (p.chars().distinct().count() == 1) return true;                       // 1111
        String seq = "01234567890", rev = "09876543210";
        return seq.contains(p) || rev.contains(p);                                // 1234, 4321
    }

    private boolean canFingerprint() {
        return BiometricManager.from(this).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    private void fingerprint() {
        if (isFinishing()) return;
        BiometricPrompt p = new BiometricPrompt(this, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult r) {
                AppLock.unlockedByFingerprint(LockActivity.this);
                finish();
            }
        });
        p.authenticate(new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Open DF Shop")
                .setSubtitle("Touch the fingerprint sensor")
                .setNegativeButtonText("Use MPIN")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                .build());
    }

    private void confirmSignOut() {
        if (setup) return;
        new AlertDialog.Builder(this)
                .setTitle("Sign out of this phone?")
                .setMessage("You'll sign in again with Google and set a new MPIN. Phone printing stops until you do.")
                .setPositiveButton("Sign out", (d, w) -> { AppLock.signOut(this); finish(); })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private TextView text(int sp, boolean bold, int color) {
        TextView t = new TextView(this);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return t;
    }
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
