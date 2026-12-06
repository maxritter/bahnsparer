import CloudKit
import Foundation

/// How sync envelopes map onto CloudKit records and which side wins a conflict.
extension CloudRecordEnvelope {
    /// The CloudKit record name: a hash of kind and id, so ids never reach CloudKit in clear text.
    var recordName: String {
        sha256Hex("\(kind.rawValue):\(id)")
    }

    init(record: CKRecord) throws {
        guard record.recordType == syncRecordType,
                let data = record.encryptedValues[encryptedEnvelopeKey] as? Data else {
            throw CloudSyncError.unreadableCloudRecord
        }
        let envelope = try JSONDecoder().decode(CloudRecordEnvelope.self, from: data)
        try envelope.validate()
        guard record.recordID.recordName == envelope.recordName else {
            throw CloudSyncError.unreadableCloudRecord
        }
        self = envelope
    }

    func write(to record: CKRecord) throws {
        try validate()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(self)
        record.encryptedValues[encryptedEnvelopeKey] = data as NSData
    }

    /// Orders by modification time, then device id; negative when `left` is older.
    static func compare(_ left: CloudRecordEnvelope, _ right: CloudRecordEnvelope) -> Int {
        if left.modifiedAt != right.modifiedAt {
            return left.modifiedAt < right.modifiedAt ? -1 : 1
        }
        if left.deviceId == right.deviceId { return 0 }
        return left.deviceId < right.deviceId ? -1 : 1
    }

    /// The readable server envelope in `record` when it is at least as new as this one.
    func serverWinner(in record: CKRecord) -> CloudRecordEnvelope? {
        guard let serverEnvelope = try? CloudRecordEnvelope(record: record),
                Self.compare(self, serverEnvelope) <= 0 else { return nil }
        return serverEnvelope
    }

    /// What CloudKit stored after a successful save, or this envelope when that is unreadable.
    func confirmed(by savedRecord: CKRecord) -> CloudRecordEnvelope {
        (try? CloudRecordEnvelope(record: savedRecord)) ?? self
    }
}

/// CloudKit failure classification used by the record store.
extension Error {
    var isMissingCloudItem: Bool {
        guard let cloudError = self as? CKError,
                !didResetEncryptedDataKey,
                !isUserDeletedZone else { return false }
        return cloudError.code == .unknownItem || cloudError.code == .zoneNotFound
    }

    var didResetEncryptedDataKey: Bool {
        let cocoaError = self as NSError
        if let didReset = cocoaError.userInfo[CKErrorUserDidResetEncryptedDataKey] as? NSNumber,
            didReset.boolValue {
            return true
        }
        return partialCloudErrors.contains { $0.didResetEncryptedDataKey }
    }

    var isUserDeletedZone: Bool {
        if (self as? CKError)?.code == .userDeletedZone { return true }
        return partialCloudErrors.contains { $0.isUserDeletedZone }
    }

    var needsZoneRecovery: Bool {
        didResetEncryptedDataKey || isUserDeletedZone
    }

    /// The conflicting server record of a `serverRecordChanged` failure.
    var changedServerRecord: CKRecord? {
        guard (self as? CKError)?.code == .serverRecordChanged else { return nil }
        return (self as NSError).userInfo[CKRecordChangedErrorServerRecordKey] as? CKRecord
    }

    var translatedZoneError: Error {
        isUserDeletedZone ? CloudSyncError.userDeletedZone : self
    }

    private var partialCloudErrors: [Error] {
        let values = (self as NSError).userInfo[CKPartialErrorsByItemIDKey] as? [AnyHashable: Any]
        return values?.values.compactMap { $0 as? Error } ?? []
    }
}
