package de.bahnsparer.app;

import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;

import androidx.activity.EdgeToEdge;
import androidx.annotation.NonNull;

import java.net.URLEncoder;

import com.getcapacitor.BridgeActivity;

/**
 * Makes a tap on a Background Runner notification behave like a tap on any
 * other local notification.
 *
 * The runner posts every price alert while the app is closed, and it posts them
 * through its own bridge rather than through @capacitor/local-notifications.
 * That bridge builds the notification's content intent as an IMPLICIT intent
 * with the action ".NOTIFICATION_CLICKED", restricted to this package
 * (Notifications.kt in @capacitor/background-runner). Nothing declared that
 * action, so Android resolved the tap to no activity at all and did nothing -
 * measured on a Pixel 7a emulator, API 37: the launcher stayed on top and the
 * system logged `START {act=.NOTIFICATION_CLICKED pkg=de.bahnsparer.app}
 * result code=-91`. Every alert fired while the app was closed - that is, all
 * of them - opened nothing.
 *
 * The manifest now declares an intent filter for that action, which is what
 * makes the app open. This class does the second half: it rewrites the intent
 * into the shape LocalNotificationsPlugin.handleOnNewIntent already understands,
 * so the tap arrives in the WebView as the same `localNotificationActionPerformed`
 * event the app has always listened for (see lib/notifications.ts). That keeps
 * one JS path for both platforms - on iOS these notifications already route to
 * that plugin, because Capacitor sends every non-push trigger to the local
 * notification handler.
 *
 * The rewrite has to happen BEFORE `super.onCreate`: BridgeActivity forwards
 * `getIntent()` to its plugins from inside `load()`, so a rewrite afterwards is
 * too late for a cold start - which is the common case, since the alert usually
 * arrives with the app long gone.
 */
public class MainActivity extends BridgeActivity {

    /** What @capacitor/background-runner puts on its content intent. */
    private static final String RUNNER_ACTION = ".NOTIFICATION_CLICKED";
    private static final String RUNNER_ID_EXTRA = "notificationId";

    /**
     * The extras @capacitor/local-notifications reads a tap from.
     *
     * Both names are that plugin's own constants, including the misspelling in
     * the second one (LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY).
     * They are copied rather than imported because they are package-private
     * there; if a future version renames them, the app opens on the search
     * screen instead of the alert's day, and `notificationTapOpensDay` in
     * tests/unit/notifications.test.ts is what should catch the drift.
     */
    private static final String LOCAL_NOTIFICATION_ID = "LocalNotificationId";
    private static final String LOCAL_NOTIFICATION_OBJECT = "LocalNotficationObject";

    /** The internal URL the WebView reads a share from (share-import.ts). */
    private static final String IMPORT_URL = "bahnsparer://import";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        adoptRunnerNotification(getIntent());
        adoptSharedText(getIntent());
        registerPlugin(AndroidDbTransportPlugin.class);
        registerPlugin(AppDistributionPlugin.class);
        registerPlugin(BackgroundSettingsPlugin.class);
        registerPlugin(DbAccountAuthPlugin.class);
        registerPlugin(NativeThemePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        adoptRunnerNotification(intent);
        adoptSharedText(intent);
        super.onNewIntent(intent);
    }

    /**
     * The system theme changed while the app was running.
     *
     * `uiMode` is in this activity's `configChanges`, so Android hands the
     * change over instead of recreating the activity - which is what keeps a
     * half-finished search alive across a theme switch, and is why nothing
     * re-reads the theme on its own. The WebView's own
     * `prefers-color-scheme` does not update here either (measured on a
     * Pixel 7a, Android 17), so the resolved theme is pushed to it instead.
     */
    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        NativeThemePlugin.notifyConfigurationChanged(getBridge());
    }

    /**
     * Turns a shared bahn.de link into a view intent the WebView already handles.
     *
     * Android delivers a share as ACTION_SEND with the text in an extra, which
     * Capacitor's App plugin does not surface. Rewriting it into ACTION_VIEW
     * with a `bahnsparer://import` data URI makes it arrive as an ordinary
     * `appUrlOpen` (and as `App.getLaunchUrl()` on a cold start), so no custom
     * plugin is needed on either side.
     *
     * Like adoptRunnerNotification, this must run BEFORE `super.onCreate`:
     * BridgeActivity hands `getIntent()` to its plugins from inside `load()`.
     *
     * ⛔ The share text is forwarded UNTOUCHED. This class deliberately holds no
     * idea of what a bahn.de link looks like: `share-import.ts` decides that,
     * with tests, and a second copy of the rule here would drift from it in
     * silence. A share carrying nothing usable simply opens the app, because the
     * WebView finds no link and does nothing - the same outcome as not
     * rewriting, without the duplicated knowledge.
     */
    private void adoptSharedText(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
            return;
        }
        String shared = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (TextUtils.isEmpty(shared)) {
            return;
        }
        intent.setAction(Intent.ACTION_VIEW);
        try {
            intent.setData(Uri.parse(IMPORT_URL + "?text=" + URLEncoder.encode(shared, "UTF-8")));
        } catch (java.io.UnsupportedEncodingException never) {
            // UTF-8 is always present; leave the intent alone rather than guess.
            intent.setAction(Intent.ACTION_SEND);
        }
    }

    /**
     * Turns a runner notification tap into a local-notification tap, in place.
     *
     * Leaves every other intent untouched - the launcher's own ACTION_MAIN
     * included, which must not be given a notification id it never carried.
     */
    private void adoptRunnerNotification(Intent intent) {
        if (intent == null || !RUNNER_ACTION.equals(intent.getAction())) {
            return;
        }
        int id = intent.getIntExtra(RUNNER_ID_EXTRA, Integer.MIN_VALUE);
        if (id == Integer.MIN_VALUE) {
            return;
        }
        intent.setAction(Intent.ACTION_MAIN);
        intent.putExtra(LOCAL_NOTIFICATION_ID, id);
        // The plugin hands this straight to the WebView as `notification`, and
        // the app reads `notification.id` off it. A bare id is all it needs,
        // as title and body are already on screen in the notification itself.
        intent.putExtra(LOCAL_NOTIFICATION_OBJECT, "{\"id\":" + id + "}");
    }
}
