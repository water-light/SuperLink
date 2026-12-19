import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let window = UIWindow(windowScene: windowScene)
        window.backgroundColor = SuperLinkBridgeViewController.adaptiveBackgroundColor
        window.rootViewController = SuperLinkBridgeViewController()
        self.window = window
        window.makeKeyAndVisible()

        if !connectionOptions.urlContexts.isEmpty {
            let urls = connectionOptions.urlContexts.map { $0.url }
            ShareReceivePlugin.handleIncomingURLs(urls)
        }

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        if !URLContexts.isEmpty {
            let urls = URLContexts.map { $0.url }
            ShareReceivePlugin.handleIncomingURLs(urls)
        }
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
