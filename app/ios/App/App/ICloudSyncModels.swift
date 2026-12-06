import Capacitor
import CloudKit
import CryptoKit
import Foundation

let iCloudContainerIdentifier = "iCloud.de.bahnsparer.app"
let syncZoneName = "BahnsparerSyncV1"
let syncRecordType = "SyncItem"
let encryptedEnvelopeKey = "envelope"
let operationBatchSize = 200
let conflictRetryLimit = 3

enum ICloudAccountStatus: String, Codable {
    case available
    case noAccount
    case restricted
    case temporarilyUnavailable

    init(_ status: CKAccountStatus) {
        switch status {
        case .available:
            self = .available
        case .noAccount:
            self = .noAccount
        case .restricted:
            self = .restricted
        case .temporarilyUnavailable, .couldNotDetermine:
            self = .temporarilyUnavailable
        @unknown default:
            self = .temporarilyUnavailable
        }
    }
}

struct ICloudStatusResponse: Codable {
    let status: ICloudAccountStatus
    let accountId: String?
}

enum CloudRecordKind: String, Codable {
    case watch
    case journey
    case route
    case settings
}

struct CloudRecordEnvelope: Codable {
    let kind: CloudRecordKind
    let id: String
    let payload: String?
    let modifiedAt: Int64
    let deviceId: String
    let deleted: Bool

    func validate() throws {
        guard !id.isEmpty, !deviceId.isEmpty else {
            throw CloudSyncError.invalidEnvelope
        }
        guard (deleted && payload == nil) || (!deleted && payload != nil) else {
            throw CloudSyncError.invalidEnvelope
        }
    }

    var jsObject: JSObject {
        let encodedPayload: JSValue = payload.map { $0 as JSValue } ?? NSNull()
        return [
            "kind": kind.rawValue,
            "id": id,
            "payload": encodedPayload,
            "modifiedAt": Int(modifiedAt),
            "deviceId": deviceId,
            "deleted": deleted,
        ]
    }
}

struct PushOptions: Codable {
    let records: [CloudRecordEnvelope]
}

enum CloudSyncError: LocalizedError {
    case accountUnavailable(ICloudAccountStatus)
    case hashCollision
    case invalidEnvelope
    case missingCloudResult
    case conflictRetryExhausted
    case unreadableCloudRecord
    case userDeletedZone

    var errorDescription: String? {
        switch self {
        case .accountUnavailable(let status):
            return "The iCloud account is not available (\(status.rawValue))."
        case .hashCollision:
            return "Two sync records resolved to the same CloudKit record name."
        case .invalidEnvelope:
            return "A sync record has an invalid envelope."
        case .missingCloudResult:
            return "CloudKit did not return a result for a requested record."
        case .conflictRetryExhausted:
            return "CloudKit changed the same sync record repeatedly."
        case .unreadableCloudRecord:
            return "A CloudKit sync record could not be decoded."
        case .userDeletedZone:
            return "The user deleted Bahnsparer's CloudKit zone."
        }
    }

    var code: String {
        switch self {
        case .accountUnavailable:
            return "ICLOUD_ACCOUNT_UNAVAILABLE"
        case .hashCollision:
            return "ICLOUD_HASH_COLLISION"
        case .invalidEnvelope:
            return "ICLOUD_INVALID_ENVELOPE"
        case .missingCloudResult:
            return "ICLOUD_MISSING_RESULT"
        case .conflictRetryExhausted:
            return "ICLOUD_CONFLICT_RETRY_EXHAUSTED"
        case .unreadableCloudRecord:
            return "ICLOUD_UNREADABLE_RECORD"
        case .userDeletedZone:
            return "ICLOUD_ZONE_DELETED"
        }
    }
}

struct SaveCandidate {
    let name: String
    let envelope: CloudRecordEnvelope
    let record: CKRecord
}

struct ModifyOutcome {
    let results: [CKRecord.ID: Result<CKRecord, Error>]
    let operationError: Error?

    /// The per-record result; without one, the operation error or a missing-result error.
    func result(for recordID: CKRecord.ID) throws -> Result<CKRecord, Error> {
        guard let result = results[recordID] else {
            if let operationError { throw operationError }
            throw CloudSyncError.missingCloudResult
        }
        return result
    }

    /// A zone-level operation failure aborts the round instead of per-record conflict handling.
    func throwIfZoneRecoveryNeeded() throws {
        if let operationError, operationError.needsZoneRecovery {
            throw operationError
        }
    }
}

func sha256Hex(_ value: String) -> String {
    SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
}

extension Array {
    func chunked(into size: Int) -> [[Element]] {
        guard !isEmpty else { return [] }
        return stride(from: 0, to: count, by: size).map { start in
            Array(self[start..<Swift.min(start + size, count)])
        }
    }
}
