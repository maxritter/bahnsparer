import CloudKit
import Foundation

/// Reads and writes Bahnsparer's encrypted sync records in the private CloudKit zone.
actor ICloudRecordStore {
    let container = CKContainer(identifier: iCloudContainerIdentifier)
    let zoneID = CKRecordZone.ID(zoneName: syncZoneName, ownerName: CKCurrentUserDefaultName)

    var database: CKDatabase {
        container.privateCloudDatabase
    }

    func status() async -> ICloudStatusResponse {
        let (accountStatus, error) = await readAccountStatus()
        guard error == nil else {
            return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
        }
        let status = ICloudAccountStatus(accountStatus)
        guard status == .available else {
            return ICloudStatusResponse(status: status, accountId: nil)
        }
        do {
            let userRecordID = try await readUserRecordID()
            return ICloudStatusResponse(
                status: .available,
                accountId: sha256Hex(userRecordID.recordName)
            )
        } catch {
            return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
        }
    }

    func pull() async throws -> [CloudRecordEnvelope] {
        try await requireAvailableAccount()
        // Apple makes encrypted records permanently unreadable after the user
        // resets their iCloud encrypted-data key. The recovery deletes and
        // recreates only our dedicated zone; returning its now-empty contents
        // makes the ordinary pull-before-push round upload this device's local
        // snapshot again.
        return try await withZoneRecovery {
            try await self.pullFromCurrentZone()
        }
    }

    func push(_ records: [CloudRecordEnvelope]) async throws -> [CloudRecordEnvelope] {
        let desired = try canonicalRecords(records)
        guard !desired.isEmpty else { return [] }

        try await requireAvailableAccount()
        // A reset can happen after pull but before push. The recovery recreates
        // the zone and retries the complete desired snapshot once so a
        // successful response means the local records really are back in CloudKit.
        return try await withZoneRecovery {
            try await self.pushToCurrentZone(desired)
        }
    }

    /// Runs `operation`; after an encrypted-data key reset it recreates the zone and runs it once more.
    private func withZoneRecovery<Value>(
        _ operation: () async throws -> Value
    ) async throws -> Value {
        do {
            return try await operation()
        } catch {
            guard error.didResetEncryptedDataKey else { throw error.translatedZoneError }
            try await recoverZoneAfterEncryptedDataKeyReset()
            do {
                return try await operation()
            } catch {
                throw error.translatedZoneError
            }
        }
    }

    private func pullFromCurrentZone() async throws -> [CloudRecordEnvelope] {
        try await ensureZone()

        let query = CKQuery(recordType: syncRecordType, predicate: NSPredicate(value: true))
        var page = try await database.records(
            matching: query,
            inZoneWith: zoneID,
            desiredKeys: [encryptedEnvelopeKey]
        )
        var envelopes: [CloudRecordEnvelope] = []

        while true {
            for (_, result) in page.matchResults {
                envelopes.append(try CloudRecordEnvelope(record: try result.get()))
            }
            guard let cursor = page.queryCursor else { break }
            page = try await database.records(
                continuingMatchFrom: cursor,
                desiredKeys: [encryptedEnvelopeKey]
            )
        }

        return envelopes.sorted { $0.recordName < $1.recordName }
    }

    private func pushToCurrentZone(_ desired: [CloudRecordEnvelope]) async throws -> [CloudRecordEnvelope] {
        try await ensureZone()

        let existing = try await fetchRecords(desired.map { recordID(for: $0) })
        var winners: [String: CloudRecordEnvelope] = [:]
        var candidates: [SaveCandidate] = []

        for envelope in desired {
            let name = envelope.recordName
            let recordID = CKRecord.ID(recordName: name, zoneID: zoneID)
            let serverRecord = existing[recordID]

            if let serverRecord, let serverEnvelope = envelope.serverWinner(in: serverRecord) {
                winners[name] = serverEnvelope
                continue
            }

            let record = serverRecord ?? CKRecord(recordType: syncRecordType, recordID: recordID)
            try envelope.write(to: record)
            candidates.append(SaveCandidate(name: name, envelope: envelope, record: record))
        }

        for batch in candidates.chunked(into: operationBatchSize) {
            let outcome = await modify(batch.map(\.record))
            for candidate in batch {
                switch try outcome.result(for: candidate.record.recordID) {
                case .success(let savedRecord):
                    winners[candidate.name] = candidate.envelope.confirmed(by: savedRecord)
                case .failure(let error):
                    try outcome.throwIfZoneRecoveryNeeded()
                    winners[candidate.name] = try await resolveConflict(candidate, error: error)
                }
            }
        }

        return try desired.map { envelope in
            guard let winner = winners[envelope.recordName] else {
                throw CloudSyncError.missingCloudResult
            }
            return winner
        }
    }

    private func readAccountStatus() async -> (CKAccountStatus, Error?) {
        await withCheckedContinuation { continuation in
            container.accountStatus { status, error in
                continuation.resume(returning: (status, error))
            }
        }
    }

    private func readUserRecordID() async throws -> CKRecord.ID {
        try await withCheckedThrowingContinuation { continuation in
            container.fetchUserRecordID { recordID, error in
                if let recordID {
                    continuation.resume(returning: recordID)
                } else {
                    continuation.resume(throwing: error ?? CloudSyncError.missingCloudResult)
                }
            }
        }
    }

    private func requireAvailableAccount() async throws {
        let (status, error) = await readAccountStatus()
        guard error == nil else {
            throw CloudSyncError.accountUnavailable(.temporarilyUnavailable)
        }
        guard status == .available else {
            throw CloudSyncError.accountUnavailable(ICloudAccountStatus(status))
        }
    }

    private func canonicalRecords(_ records: [CloudRecordEnvelope]) throws -> [CloudRecordEnvelope] {
        var recordsByName: [String: CloudRecordEnvelope] = [:]
        for envelope in records {
            try envelope.validate()
            let name = envelope.recordName
            if let existing = recordsByName[name] {
                guard existing.kind == envelope.kind, existing.id == envelope.id else {
                    throw CloudSyncError.hashCollision
                }
                if CloudRecordEnvelope.compare(existing, envelope) < 0 { recordsByName[name] = envelope }
            } else {
                recordsByName[name] = envelope
            }
        }
        return recordsByName.values.sorted { $0.recordName < $1.recordName }
    }

    private func recordID(for envelope: CloudRecordEnvelope) -> CKRecord.ID {
        CKRecord.ID(recordName: envelope.recordName, zoneID: zoneID)
    }
}
