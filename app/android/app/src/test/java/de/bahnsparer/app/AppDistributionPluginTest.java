package de.bahnsparer.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class AppDistributionPluginTest {
    private static final String DIRECT_APK = "android-apk";

    @Test
    public void googlePlayInstallerUsesPlayUpdates() {
        assertEquals("android-play", AppDistributionPlugin.distributionForInstaller("com.android.vending"));
    }

    @Test
    public void everyOtherInstallerUsesTheDirectApk() {
        assertEquals(DIRECT_APK, AppDistributionPlugin.distributionForInstaller(null));
        assertEquals(
            DIRECT_APK,
            AppDistributionPlugin.distributionForInstaller("com.google.android.packageinstaller")
        );
        assertEquals(DIRECT_APK, AppDistributionPlugin.distributionForInstaller("com.android.shell"));
    }
}
