import Capacitor
import Foundation

@objc(AppDistributionPlugin)
final class AppDistributionPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppDistributionPlugin"
    let jsName = "AppDistribution"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDistribution", returnType: CAPPluginReturnPromise),
    ]

    @objc func getDistribution(_ call: CAPPluginCall) {
        let receipt = Bundle.main.appStoreReceiptURL?.lastPathComponent
        let distribution: String
        if receipt == "sandboxReceipt" {
            distribution = "ios-testflight"
        } else if receipt != nil {
            distribution = "ios-appstore"
        } else {
            distribution = "unknown"
        }
        call.resolve(["distribution": distribution])
    }
}
