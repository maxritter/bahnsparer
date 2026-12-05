package de.bahnsparer.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class AppDistributionPluginTest {

    @Test
    public void googlePlayInstallerUsesPlayUpdates() {
        assertEquals("android-play", AppDistributionPlugin.distributionForInstaller("com.android.vending"));
    }

    @Test
    public void everyOtherInstallerUsesTheDirectApk() {
        assertEquals("android-apk", AppDistributionPlugin.distributionForInstaller(null));
        assertEquals(
            "android-apk",
            AppDistributionPlugin.distributionForInstaller("com.google.android.packageinstaller")
        );
        assertEquals("android-apk", AppDistributionPlugin.distributionForInstaller("com.android.shell"));
    }
}
