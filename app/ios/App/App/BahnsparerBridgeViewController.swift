import Capacitor

final class BahnsparerBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppDistributionPlugin())
        bridge?.registerPluginInstance(BackgroundSettingsPlugin())
        bridge?.registerPluginInstance(ICloudSyncPlugin())
        bridge?.registerPluginInstance(DbAccountAuthPlugin())
    }
}
