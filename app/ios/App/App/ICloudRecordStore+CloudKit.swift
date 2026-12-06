import CloudKit
import Foundation

/// Zone lifecycle, batched record reads and conflict-aware saves against CloudKit.
extension ICloudRecordStore {
    func ensureZone() async throws {
        if try await zoneExists() { return }
        do {
            try await saveZone()
        } catch {
            // Another scene or device may have created the zone between the fetch
            // and the save. Reading it back makes that race idempotent.
            if (try? await zoneExists()) == true { return }
            throw error
        }
    }

    func recoverZoneAfterEncryptedDataKeyReset() async throws {
        do {
            let changes = try await database.modifyRecordZones(saving: [], deleting: [zoneID])
            if let result = changes.deleteResults[zoneID] {
                do {
                    try result.get()
                } catch {
                    guard error.isMissingCloudItem || error.didResetEncryptedDataKey else { throw error }
                }
            }
        } catch {
            guard error.isMissingCloudItem || error.didResetEncryptedDataKey else {
                throw error.translatedZoneError
            }
        }

        do {
            try await saveZone()
        } catch {
            // A concurrent scene may already have completed the same recovery.
            if (try? await zoneExists()) == true { return }
            throw error.translatedZoneError
        }
    }

    private func saveZone() async throws {
        let zone = CKRecordZone(zoneID: zoneID)
        let changes = try await database.modifyRecordZones(saving: [zone], deleting: [])
        guard let result = changes.saveResults[zoneID] else {
            throw CloudSyncError.missingCloudResult
        }
        _ = try result.get()
    }

    private func zoneExists() async throws -> Bool {
        let results = try await database.recordZones(for: [zoneID])
        guard let result = results[zoneID] else { return false }
        do {
            _ = try result.get()
            return true
        } catch {
            if error.isMissingCloudItem { return false }
            throw error
        }
    }

    func fetchRecords(_ recordIDs: [CKRecord.ID]) async throws -> [CKRecord.ID: CKRecord] {
        var records: [CKRecord.ID: CKRecord] = [:]
        for batch in recordIDs.chunked(into: operationBatchSize) {
            let results = try await database.records(for: batch, desiredKeys: [encryptedEnvelopeKey])
            for recordID in batch {
                guard let result = results[recordID] else { continue }
                do {
                    records[recordID] = try result.get()
                } catch {
                    if !error.isMissingCloudItem { throw error }
                }
            }
        }
        return records
    }

    func resolveConflict(_ candidate: SaveCandidate, error: Error) async throws -> CloudRecordEnvelope {
        var latestError = error
        for _ in 0..<conflictRetryLimit {
            guard let conflictRecord = latestError.changedServerRecord else {
                throw latestError
            }
            if let serverEnvelope = candidate.envelope.serverWinner(in: conflictRecord) {
                return serverEnvelope
            }

            try candidate.envelope.write(to: conflictRecord)
            let retry = await modify([conflictRecord])
            switch try retry.result(for: conflictRecord.recordID) {
            case .success(let savedRecord):
                return candidate.envelope.confirmed(by: savedRecord)
            case .failure(let retryError):
                try retry.throwIfZoneRecoveryNeeded()
                latestError = retryError
            }
        }

        // The last failed save can still reveal that a genuinely newer server value
        // won the final race. Accept only that case. An older server value must not
        // make the still-newer local candidate look successfully persisted.
        if let conflictRecord = latestError.changedServerRecord,
            let serverEnvelope = candidate.envelope.serverWinner(in: conflictRecord) {
            return serverEnvelope
        }
        throw CloudSyncError.conflictRetryExhausted
    }

    func modify(_ records: [CKRecord]) async -> ModifyOutcome {
        await withCheckedContinuation { continuation in
            let operation = CKModifyRecordsOperation(recordsToSave: records, recordIDsToDelete: nil)
            let lock = NSLock()
            var results: [CKRecord.ID: Result<CKRecord, Error>] = [:]
            operation.savePolicy = .ifServerRecordUnchanged
            operation.isAtomic = false
            operation.qualityOfService = .userInitiated
            operation.perRecordSaveBlock = { recordID, result in
                lock.lock()
                results[recordID] = result
                lock.unlock()
            }
            operation.modifyRecordsResultBlock = { result in
                let operationError: Error?
                switch result {
                case .success:
                    operationError = nil
                case .failure(let error):
                    operationError = error
                }
                lock.lock()
                let snapshot = results
                lock.unlock()
                continuation.resume(returning: ModifyOutcome(
                    results: snapshot,
                    operationError: operationError
                ))
            }
            database.add(operation)
        }
    }
}
