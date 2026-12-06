import Capacitor
import UIKit

@objc(BackgroundSettingsPlugin)
final class BackgroundSettingsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BackgroundSettingsPlugin"
    let jsName = "BackgroundSettings"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
    ]

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let state: String
            switch UIApplication.shared.backgroundRefreshStatus {
            case .available:
                state = "available"
            case .denied:
                state = "denied"
            case .restricted:
                state = "restricted"
            @unknown default:
                state = "unknown"
            }
            call.resolve([
                "state": state,
                "powerSaveMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
            ])
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("The app settings URL is unavailable.", "BACKGROUND_SETTINGS_OPEN_FAILED")
                return
            }
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened {
                    call.resolve()
                } else {
                    call.reject("The app settings could not be opened.", "BACKGROUND_SETTINGS_OPEN_FAILED")
                }
            }
        }
    }
}
