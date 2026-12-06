import Capacitor
import CloudKit
import Foundation

// The CloudKit side lives in ICloudRecordStore.swift and its +CloudKit
// extension; the envelope, errors and constants in ICloudSyncModels.swift.
@objc(ICloudSyncPlugin)
final class ICloudSyncPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ICloudSyncPlugin"
    let jsName = "ICloudSync"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pull", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "push", returnType: CAPPluginReturnPromise),
    ]

    private let store = ICloudRecordStore()

    @objc func status(_ call: CAPPluginCall) {
        Task {
            let response = await store.status()
            call.resolve(with: response)
        }
    }

    @objc func pull(_ call: CAPPluginCall) {
        Task {
            do {
                let records = try await store.pull()
                resolve(call, with: records)
            } catch {
                reject(call, with: error)
            }
        }
    }

    @objc func push(_ call: CAPPluginCall) {
        let options: PushOptions
        do {
            options = try call.decode(PushOptions.self)
        } catch {
            call.reject("The iCloud push payload is invalid.", "ICLOUD_INVALID_PAYLOAD", error)
            return
        }

        Task {
            do {
                let records = try await store.push(options.records)
                resolve(call, with: records)
            } catch {
                reject(call, with: error)
            }
        }
    }

    private func resolve(_ call: CAPPluginCall, with records: [CloudRecordEnvelope]) {
        call.resolve(["records": records.map(\.jsObject)])
    }

    private func reject(_ call: CAPPluginCall, with error: Error) {
        if let syncError = error as? CloudSyncError {
            call.reject(syncError.localizedDescription, syncError.code, syncError)
            return
        }
        let cloudError = error as? CKError
        let code = cloudError.map { "CLOUDKIT_\($0.code.rawValue)" } ?? "ICLOUD_SYNC_FAILED"
        call.reject(error.localizedDescription, code, error)
    }
}
