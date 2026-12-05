# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# The background runner's native library resolves these classes and members by
# their original JNI names. R8 cannot see those references and otherwise drops
# NativeWebAPI from the release APK, which aborts the app during plugin startup.
-keep class io.ionic.android_js_engine.** { *; }

# R8 is on for the third-party bulk (androidx, material, kotlin, WorkManager),
# which is what Play's obfuscation threshold measures. Everything the bridge
# reaches by name stays readable and complete: Capacitor instantiates plugins
# from capacitor.plugins.json by class name, plugin methods are invoked through
# reflection, the app registers its own plugins in MainActivity, and
# scripts/verify-android-release.mjs compares these packages class-for-class
# against the debug build. Consumer rules only keep the Plugin subclasses, not
# the helpers they call.
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class de.bahnsparer.app.** { *; }
-keep class io.ionic.** { *; }
-keep class ee.forgr.capacitor_inappbrowser.** { *; }
-keep class com.getcapacitor.community.** { *; }
