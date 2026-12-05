package de.bahnsparer.app;

import android.app.ActivityManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Exposes the Android background restriction and the app's system-settings page. */
@CapacitorPlugin(name = "BackgroundSettings")
public final class BackgroundSettingsPlugin extends Plugin {

    @PluginMethod
    public void status(PluginCall call) {
        ActivityManager activityManager = getContext().getSystemService(ActivityManager.class);
        PowerManager powerManager = getContext().getSystemService(PowerManager.class);
        boolean restricted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            && activityManager != null
            && activityManager.isBackgroundRestricted();

        JSObject result = new JSObject();
        result.put("state", restricted ? "restricted" : "available");
        result.put("powerSaveMode", powerManager != null && powerManager.isPowerSaveMode());
        call.resolve(result);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = new Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:" + getContext().getPackageName())
        );
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException error) {
            call.reject("The app settings could not be opened.", "BACKGROUND_SETTINGS_OPEN_FAILED", error);
        }
    }
}
