package de.bahnsparer.app;

import android.content.pm.InstallSourceInfo;
import android.content.pm.PackageManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Identifies whether Android should offer Google Play or the direct APK. */
@CapacitorPlugin(name = "AppDistribution")
public final class AppDistributionPlugin extends Plugin {

    private static final String GOOGLE_PLAY = "com.android.vending";

    static String distributionForInstaller(String installerPackage) {
        return GOOGLE_PLAY.equals(installerPackage) ? "android-play" : "android-apk";
    }

    @SuppressWarnings("deprecation")
    private String installerPackage() {
        PackageManager packages = getContext().getPackageManager();
        String packageName = getContext().getPackageName();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                InstallSourceInfo source = packages.getInstallSourceInfo(packageName);
                return source.getInstallingPackageName();
            }
            return packages.getInstallerPackageName(packageName);
        } catch (PackageManager.NameNotFoundException | IllegalArgumentException | SecurityException error) {
            return null;
        }
    }

    @PluginMethod
    public void getDistribution(PluginCall call) {
        JSObject result = new JSObject();
        result.put("distribution", distributionForInstaller(installerPackage()));
        call.resolve(result);
    }
}
