import UIKit
import Capacitor

/**
    The iOS scene lifecycle, adopted for Capacitor 8.5.

    Xcode 27 requires it, so Capacitor shipped it as a breaking minor rather than
    holding it for v9. Once `UIApplicationSceneManifest` exists in Info.plist, iOS
    stops calling `application(_:open:options:)` and
    `application(_:continue:restorationHandler:)` on the AppDelegate and delivers
    both here instead - so the forwarding calls below are not boilerplate, they are
    the only remaining path for a URL open or a Universal Link.

    `didFinishLaunchingWithOptions` is unaffected and stays on the AppDelegate,
    which matters here: that is where the Background Runner registers its
    BGTaskScheduler identifier, and BGTaskScheduler rejects a registration made
    after launch completes.

    The window and root view controller are created in code from here on;
    `Main.storyboard` no longer supplies them.
    */
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = BahnsparerBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
