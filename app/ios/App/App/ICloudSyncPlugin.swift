import Capacitor
import CloudKit
import CryptoKit
import Foundation

private let iCloudContainerIdentifier = "iCloud.de.bahnsparer.app"
private let syncZoneName = "BahnsparerSyncV1"
private let syncRecordType = "SyncItem"
private let encryptedEnvelopeKey = "envelope"
private let operationBatchSize = 200
private let conflictRetryLimit = 3

private enum ICloudAccountStatus: String, Codable {
	case available
	case noAccount
	case restricted
	case temporarilyUnavailable
}

private struct ICloudStatusResponse: Codable {
	let status: ICloudAccountStatus
	let accountId: String?
}

private enum CloudRecordKind: String, Codable {
	case watch
	case journey
	case route
	case settings
}

private struct CloudRecordEnvelope: Codable {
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

private struct PushOptions: Codable {
	let records: [CloudRecordEnvelope]
}

private enum CloudSyncError: LocalizedError {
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

private struct SaveCandidate {
	let name: String
	let envelope: CloudRecordEnvelope
	let record: CKRecord
}

private struct ModifyOutcome {
	let results: [CKRecord.ID: Result<CKRecord, Error>]
	let operationError: Error?
}

private actor ICloudRecordStore {
	private let container = CKContainer(identifier: iCloudContainerIdentifier)
	private let zoneID = CKRecordZone.ID(zoneName: syncZoneName, ownerName: CKCurrentUserDefaultName)

	private var database: CKDatabase {
		container.privateCloudDatabase
	}

	func status() async -> ICloudStatusResponse {
		let (accountStatus, error) = await readAccountStatus()
		guard error == nil else {
			return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
		}

		switch accountStatus {
		case .available:
			do {
				let userRecordID = try await readUserRecordID()
				return ICloudStatusResponse(
					status: .available,
					accountId: sha256(userRecordID.recordName)
				)
			} catch {
				return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
			}
		case .noAccount:
			return ICloudStatusResponse(status: .noAccount, accountId: nil)
		case .restricted:
			return ICloudStatusResponse(status: .restricted, accountId: nil)
		case .temporarilyUnavailable, .couldNotDetermine:
			return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
		@unknown default:
			return ICloudStatusResponse(status: .temporarilyUnavailable, accountId: nil)
		}
	}

	func pull() async throws -> [CloudRecordEnvelope] {
		try await requireAvailableAccount()
		do {
			return try await pullFromCurrentZone()
		} catch {
			guard isEncryptedDataKeyReset(error) else { throw translatedZoneError(error) }
			// Apple makes encrypted records permanently unreadable after the user
			// resets their iCloud encrypted-data key. Delete and recreate only our
			// dedicated zone; returning its now-empty contents makes the ordinary
			// pull-before-push round upload this device's local snapshot again.
			try await recoverZoneAfterEncryptedDataKeyReset()
			do {
				return try await pullFromCurrentZone()
			} catch {
				throw translatedZoneError(error)
			}
		}
	}

	func push(_ records: [CloudRecordEnvelope]) async throws -> [CloudRecordEnvelope] {
		let desired = try canonicalRecords(records)
		guard !desired.isEmpty else { return [] }

		try await requireAvailableAccount()
		do {
			return try await pushToCurrentZone(desired)
		} catch {
			guard isEncryptedDataKeyReset(error) else { throw translatedZoneError(error) }
			// A reset can happen after pull but before push. Recreate the zone and
			// retry the complete desired snapshot once so a successful response means
			// the local records really are back in CloudKit.
			try await recoverZoneAfterEncryptedDataKeyReset()
			do {
				return try await pushToCurrentZone(desired)
			} catch {
				throw translatedZoneError(error)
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
				let record = try result.get()
				envelopes.append(try decodeEnvelope(from: record))
			}
			guard let cursor = page.queryCursor else { break }
			page = try await database.records(
				continuingMatchFrom: cursor,
				desiredKeys: [encryptedEnvelopeKey]
			)
		}

		return envelopes.sorted { recordName(for: $0) < recordName(for: $1) }
	}

	private func pushToCurrentZone(_ desired: [CloudRecordEnvelope]) async throws -> [CloudRecordEnvelope] {
		try await ensureZone()

		let recordIDs = desired.map { recordID(for: $0) }
		let existing = try await fetchRecords(recordIDs)
		var winners: [String: CloudRecordEnvelope] = [:]
		var candidates: [SaveCandidate] = []

		for envelope in desired {
			let name = recordName(for: envelope)
			let recordID = CKRecord.ID(recordName: name, zoneID: zoneID)
			let serverRecord = existing[recordID]

			if let serverRecord,
			   let serverEnvelope = try? decodeEnvelope(from: serverRecord),
			   compare(envelope, serverEnvelope) <= 0 {
				winners[name] = serverEnvelope
				continue
			}

			let record = serverRecord ?? CKRecord(recordType: syncRecordType, recordID: recordID)
			try write(envelope, to: record)
			candidates.append(SaveCandidate(name: name, envelope: envelope, record: record))
		}

		for batch in chunks(candidates, size: operationBatchSize) {
			let outcome = await modify(batch.map(\.record))
			for candidate in batch {
				guard let result = outcome.results[candidate.record.recordID] else {
					if let operationError = outcome.operationError { throw operationError }
					throw CloudSyncError.missingCloudResult
				}
				switch result {
				case .success(let savedRecord):
					winners[candidate.name] = (try? decodeEnvelope(from: savedRecord)) ?? candidate.envelope
				case .failure(let error):
					if let operationError = outcome.operationError,
					   isZoneRecoveryError(operationError) {
						throw operationError
					}
					winners[candidate.name] = try await resolveConflict(candidate, error: error)
				}
			}
		}

		return try desired.map { envelope in
			guard let winner = winners[recordName(for: envelope)] else {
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
		guard status == .available else { throw CloudSyncError.accountUnavailable(accountStatus(status)) }
	}

	private func accountStatus(_ status: CKAccountStatus) -> ICloudAccountStatus {
		switch status {
		case .available:
			return .available
		case .noAccount:
			return .noAccount
		case .restricted:
			return .restricted
		case .temporarilyUnavailable, .couldNotDetermine:
			return .temporarilyUnavailable
		@unknown default:
			return .temporarilyUnavailable
		}
	}

	private func ensureZone() async throws {
		if try await zoneExists() { return }
		let zone = CKRecordZone(zoneID: zoneID)

		do {
			let changes = try await database.modifyRecordZones(saving: [zone], deleting: [])
			guard let result = changes.saveResults[zoneID] else {
				throw CloudSyncError.missingCloudResult
			}
			_ = try result.get()
		} catch {
			// Another scene or device may have created the zone between the fetch
			// and the save. Reading it back makes that race idempotent.
			if (try? await zoneExists()) == true { return }
			throw error
		}
	}

	private func recoverZoneAfterEncryptedDataKeyReset() async throws {
		do {
			let changes = try await database.modifyRecordZones(saving: [], deleting: [zoneID])
			if let result = changes.deleteResults[zoneID] {
				do {
					try result.get()
				} catch {
					guard isMissing(error) || isEncryptedDataKeyReset(error) else { throw error }
				}
			}
		} catch {
			guard isMissing(error) || isEncryptedDataKeyReset(error) else {
				throw translatedZoneError(error)
			}
		}

		let zone = CKRecordZone(zoneID: zoneID)
		do {
			let changes = try await database.modifyRecordZones(saving: [zone], deleting: [])
			guard let result = changes.saveResults[zoneID] else {
				throw CloudSyncError.missingCloudResult
			}
			_ = try result.get()
		} catch {
			// A concurrent scene may already have completed the same recovery.
			if (try? await zoneExists()) == true { return }
			throw translatedZoneError(error)
		}
	}

	private func zoneExists() async throws -> Bool {
		let results = try await database.recordZones(for: [zoneID])
		guard let result = results[zoneID] else { return false }
		do {
			_ = try result.get()
			return true
		} catch {
			if isMissing(error) { return false }
			throw error
		}
	}

	private func fetchRecords(_ recordIDs: [CKRecord.ID]) async throws -> [CKRecord.ID: CKRecord] {
		var records: [CKRecord.ID: CKRecord] = [:]
		for batch in chunks(recordIDs, size: operationBatchSize) {
			let results = try await database.records(for: batch, desiredKeys: [encryptedEnvelopeKey])
			for recordID in batch {
				guard let result = results[recordID] else { continue }
				do {
					records[recordID] = try result.get()
				} catch {
					if !isMissing(error) { throw error }
				}
			}
		}
		return records
	}

	private func canonicalRecords(_ records: [CloudRecordEnvelope]) throws -> [CloudRecordEnvelope] {
		var recordsByName: [String: CloudRecordEnvelope] = [:]
		for envelope in records {
			try envelope.validate()
			let name = recordName(for: envelope)
			if let existing = recordsByName[name] {
				guard existing.kind == envelope.kind, existing.id == envelope.id else {
					throw CloudSyncError.hashCollision
				}
				if compare(existing, envelope) < 0 { recordsByName[name] = envelope }
			} else {
				recordsByName[name] = envelope
			}
		}
		return recordsByName.values.sorted { recordName(for: $0) < recordName(for: $1) }
	}

	private func resolveConflict(_ candidate: SaveCandidate, error: Error) async throws -> CloudRecordEnvelope {
		var latestError = error
		for _ in 0..<conflictRetryLimit {
			guard isServerRecordChanged(latestError),
			      let conflictRecord = serverRecord(from: latestError) else {
				throw latestError
			}

			if let serverEnvelope = try? decodeEnvelope(from: conflictRecord),
			   compare(candidate.envelope, serverEnvelope) <= 0 {
				return serverEnvelope
			}

			try write(candidate.envelope, to: conflictRecord)
			let retry = await modify([conflictRecord])
			guard let retryResult = retry.results[conflictRecord.recordID] else {
				if let operationError = retry.operationError { throw operationError }
				throw CloudSyncError.missingCloudResult
			}

			switch retryResult {
			case .success(let savedRecord):
				return (try? decodeEnvelope(from: savedRecord)) ?? candidate.envelope
			case .failure(let retryError):
				if let operationError = retry.operationError,
				   isZoneRecoveryError(operationError) {
					throw operationError
				}
				latestError = retryError
			}
		}

		// The last failed save can still reveal that a genuinely newer server value
		// won the final race. Accept only that case. An older server value must not
		// make the still-newer local candidate look successfully persisted.
		if isServerRecordChanged(latestError),
		   let conflictRecord = serverRecord(from: latestError),
		   let serverEnvelope = try? decodeEnvelope(from: conflictRecord),
		   compare(candidate.envelope, serverEnvelope) <= 0 {
			return serverEnvelope
		}
		throw CloudSyncError.conflictRetryExhausted
	}

	private func modify(_ records: [CKRecord]) async -> ModifyOutcome {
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

	private func write(_ envelope: CloudRecordEnvelope, to record: CKRecord) throws {
		try envelope.validate()
		let encoder = JSONEncoder()
		encoder.outputFormatting = [.sortedKeys]
		let data = try encoder.encode(envelope)
		record.encryptedValues[encryptedEnvelopeKey] = data as NSData
	}

	private func decodeEnvelope(from record: CKRecord) throws -> CloudRecordEnvelope {
		guard record.recordType == syncRecordType,
		      let data = record.encryptedValues[encryptedEnvelopeKey] as? Data else {
			throw CloudSyncError.unreadableCloudRecord
		}
		let envelope = try JSONDecoder().decode(CloudRecordEnvelope.self, from: data)
		try envelope.validate()
		guard record.recordID.recordName == recordName(for: envelope) else {
			throw CloudSyncError.unreadableCloudRecord
		}
		return envelope
	}

	private func compare(_ left: CloudRecordEnvelope, _ right: CloudRecordEnvelope) -> Int {
		if left.modifiedAt != right.modifiedAt {
			return left.modifiedAt < right.modifiedAt ? -1 : 1
		}
		if left.deviceId == right.deviceId { return 0 }
		return left.deviceId < right.deviceId ? -1 : 1
	}

	private func recordID(for envelope: CloudRecordEnvelope) -> CKRecord.ID {
		CKRecord.ID(recordName: recordName(for: envelope), zoneID: zoneID)
	}

	private func recordName(for envelope: CloudRecordEnvelope) -> String {
		sha256("\(envelope.kind.rawValue):\(envelope.id)")
	}

	private func sha256(_ value: String) -> String {
		SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
	}

	private func isMissing(_ error: Error) -> Bool {
		guard let cloudError = error as? CKError,
		      !isEncryptedDataKeyReset(error),
		      !isUserDeletedZone(error) else { return false }
		return cloudError.code == .unknownItem || cloudError.code == .zoneNotFound
	}

	private func isEncryptedDataKeyReset(_ error: Error) -> Bool {
		let cocoaError = error as NSError
		if let didReset = cocoaError.userInfo[CKErrorUserDidResetEncryptedDataKey] as? NSNumber,
		   didReset.boolValue {
			return true
		}
		return partialErrors(from: error).contains(where: isEncryptedDataKeyReset)
	}

	private func isUserDeletedZone(_ error: Error) -> Bool {
		if (error as? CKError)?.code == .userDeletedZone { return true }
		return partialErrors(from: error).contains(where: isUserDeletedZone)
	}

	private func isZoneRecoveryError(_ error: Error) -> Bool {
		isEncryptedDataKeyReset(error) || isUserDeletedZone(error)
	}

	private func partialErrors(from error: Error) -> [Error] {
		let values = (error as NSError).userInfo[CKPartialErrorsByItemIDKey] as? [AnyHashable: Any]
		return values?.values.compactMap { $0 as? Error } ?? []
	}

	private func translatedZoneError(_ error: Error) -> Error {
		isUserDeletedZone(error) ? CloudSyncError.userDeletedZone : error
	}

	private func isServerRecordChanged(_ error: Error) -> Bool {
		(error as? CKError)?.code == .serverRecordChanged
	}

	private func serverRecord(from error: Error) -> CKRecord? {
		(error as NSError).userInfo[CKRecordChangedErrorServerRecordKey] as? CKRecord
	}

	private func chunks<Value>(_ values: [Value], size: Int) -> [[Value]] {
		guard !values.isEmpty else { return [] }
		return stride(from: 0, to: values.count, by: size).map { start in
			Array(values[start..<min(start + size, values.count)])
		}
	}
}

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
