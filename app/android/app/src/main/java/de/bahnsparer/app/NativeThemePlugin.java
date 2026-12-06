package de.bahnsparer.app;

import android.content.res.Configuration;

import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keeps Android-owned chrome and controls aligned with the in-app theme, and
 * tells the WebView what the SYSTEM theme actually is.
 *
 * The second half exists because of a trap in the first. `setLocalNightMode`
 * pins the activity to a fixed night mode, and the app called it with a
 * resolved "light" or "dark" on every launch - including when the traveller's
 * preference was "Wie das System". From that moment the activity no longer
 * followed the OS, `isLightTheme` was frozen, and the WebView froze with it:
 * measured on a Pixel 7a (Android 17) on 2026-08-18, switching the phone to
 * light left `matchMedia('(prefers-color-scheme: dark)')` reporting true and
 * fired no `change` event at all. Dark mode then had to be set by hand, which
 * is exactly what it was reported as.
 *
 * `uiMode` is in the activity's `configChanges` and must stay there - without
 * it Android recreates the activity on a theme switch and the WebView reloads,
 * taking the traveller's in-progress search with it. So the config change is
 * handled here instead, and the resolved theme is pushed to the WebView, which
 * keys its palette off `data-theme` rather than off the media query.
 */
@CapacitorPlugin(name = "NativeTheme")
public class NativeThemePlugin extends Plugin {

    /** The event `theme.ts` listens for while the preference is "system". */
    private static final String THEME_CHANGED = "systemThemeChanged";
    private static final String THEME_KEY = "theme";

    /**
     * The OS theme, read from the APPLICATION context.
     *
     * Deliberately not the activity's: that one carries whatever
     * `setLocalNightMode` last pinned, which is the value this whole class
     * exists to stop the app from mistaking for the system's.
     */
    private String systemTheme() {
        int mode = getContext()
            .getApplicationContext()
            .getResources()
            .getConfiguration()
            .uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES ? "dark" : "light";
    }

    @PluginMethod
    public void getSystemTheme(PluginCall call) {
        JSObject result = new JSObject();
        result.put(THEME_KEY, systemTheme());
        call.resolve(result);
    }

    @PluginMethod
    public void setTheme(PluginCall call) {
        String theme = call.getString(THEME_KEY);
        final int nightMode;
        if ("dark".equals(theme)) {
            nightMode = AppCompatDelegate.MODE_NIGHT_YES;
        } else if ("light".equals(theme)) {
            nightMode = AppCompatDelegate.MODE_NIGHT_NO;
        } else if ("system".equals(theme)) {
            // The one value that was missing. Anything else pins the activity
            // and stops it following the OS for the rest of the process.
            nightMode = AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        } else {
            call.reject("Theme must be light, dark or system");
            return;
        }

        getBridge().executeOnMainThread(() -> {
            AppCompatActivity activity = (AppCompatActivity) getActivity();
            activity.getDelegate().setLocalNightMode(nightMode);
            call.resolve();
        });
    }

    /** Fired from MainActivity when Android reports a configuration change. */
    void emitSystemTheme() {
        JSObject payload = new JSObject();
        payload.put(THEME_KEY, systemTheme());
        notifyListeners(THEME_CHANGED, payload);
    }

    /**
     * Routes a configuration change to the live plugin instance.
     *
     * Static because the activity owns the callback and the plugin instance is
     * held by the bridge; a null bridge or handle simply means the WebView is
     * not up yet, which is not an error worth logging.
     */
    static void notifyConfigurationChanged(Bridge bridge) {
        if (bridge == null) return;
        PluginHandle handle = bridge.getPlugin("NativeTheme");
        if (handle == null) return;
        Plugin instance = handle.getInstance();
        if (instance instanceof NativeThemePlugin) {
            ((NativeThemePlugin) instance).emitSystemTheme();
        }
    }
}
