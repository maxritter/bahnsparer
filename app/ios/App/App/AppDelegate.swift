import UIKit
import Capacitor
import CapacitorBackgroundRunner

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Must run before launch completes: BGTaskScheduler rejects registrations
        // made afterwards. The identifier comes from the BackgroundRunner `label`
        // in capacitor.config.ts and must match BGTaskSchedulerPermittedIdentifiers
        // in Info.plist - a mismatch fails silently, scheduling nothing.
        BackgroundRunnerPlugin.registerBackgroundTask()
        BackgroundRunnerPlugin.handleApplicationDidFinishLaunching(launchOptions: launchOptions)
        return true
    }

    // Capacitor 8.5's scene lifecycle. This is what points iOS at SceneDelegate;
    // without it the manifest entry in Info.plist resolves to nothing and the
    // app launches with no window.
    func application(_ application: UIApplication,
                        configurationForConnecting connectingSceneSession: UISceneSession,
                        options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                            sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Still called under the scene lifecycle, unlike the foreground and
        // background callbacks. Nothing to do here yet.
    }

    // Capacitor's template also carried applicationWillResignActive,
    // applicationDidEnterBackground, applicationWillEnterForeground and
    // applicationDidBecomeActive, plus application(_:open:options:) and
    // application(_:continue:restorationHandler:).
    //
    // All six are DELETED rather than left empty, because from Capacitor 8.5 the
    // scene manifest means iOS never calls them again. Kept as stubs they read
    // like live hooks, and the next person to put code in one would watch it
    // silently never run. Their replacements live in SceneDelegate.swift; the
    // lifecycle equivalents are that file's scene callbacks, or the UIApplication
    // notifications, which do still fire.
}
