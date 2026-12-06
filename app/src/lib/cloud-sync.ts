import type { RouteEntry } from './history.js'
import { mergeJourneyRecord } from './cloud-sync-journey-merge.js'
import { localRecords } from './cloud-sync-local.js'
import {
	compareRecords, recordKey, sameRecord, validRecord,
} from './cloud-sync-records.js'
import { snapshotFrom } from './cloud-sync-snapshot.js'
import type {
	CloudReconcileResult, CloudRecord, SyncMetadata, SyncMetadataEntry, SyncSnapshot,
} from './cloud-sync-types.js'

export type {
	CloudReconcileResult, CloudRecord, CloudRecordKind, SyncMetadata, SyncMetadataEntry, SyncSnapshot,
} from './cloud-sync-types.js'

export const CLOUD_SYNC_VERSION = 1

/** Restore route price hints that are deliberately never serialized to iCloud. */
export const preserveLocalRouteCache = (
	synced: RouteEntry[], local: RouteEntry[],
): RouteEntry[] => {
	const localById = new Map(local.map(route => [route.id, route]))
	return synced.map(route => {
		const lastCheapest = localById.get(route.id)?.lastCheapest
		return lastCheapest === undefined ? route : { ...route, lastCheapest }
	})
}

export const emptySyncMetadata = (): SyncMetadata => ({
	version: CLOUD_SYNC_VERSION,
	accountId: null,
	entries: {},
})

/** The newest valid remote record per key; malformed records are ignored. */
const latestRemoteRecords = (remote: CloudRecord[]): Map<string, CloudRecord> => {
	const remoteByKey = new Map<string, CloudRecord>()
	for (const candidate of remote) {
		const record = validRecord(candidate)
		if (!record) {
			continue
		}
		const key = recordKey(record.kind, record.id)
		const existing = remoteByKey.get(key)
		if (!existing || compareRecords(existing, record) < 0) {
			remoteByKey.set(key, record)
		}
	}
	return remoteByKey
}

interface ConflictContext {
	/** The key has no local metadata yet. */
	untracked: boolean
	deviceId: string
	now: number
}

const resolveConflict = (
	localRecord: CloudRecord, remoteRecord: CloudRecord, context: ConflictContext,
): CloudRecord => {
	// A metadata-free settings value is normally a fresh device's defaults.
	// Its synthetic timestamp is also 1, so a random device-id tie-break could
	// otherwise replace an established iCloud preference set on first launch.
	const freshLocalSettings = localRecord.kind === 'settings' && context.untracked
	const localWins = !freshLocalSettings && compareRecords(localRecord, remoteRecord) >= 0
	const winner = localWins ? localRecord : remoteRecord
	if (winner.kind !== 'journey') {
		return winner
	}
	const other = localWins ? remoteRecord : localRecord
	return mergeJourneyRecord(winner, other, context.deviceId, context.now)
}

interface MergedKey {
	record: CloudRecord
	/** The remote side changed the local value. */
	received: boolean
}

const mergeKey = (
	localRecord: CloudRecord | undefined, remoteRecord: CloudRecord | undefined, context: ConflictContext,
): MergedKey | null => {
	if (!localRecord) {
		return remoteRecord ? { record: remoteRecord, received: true } : null
	}
	if (!remoteRecord) {
		return { record: localRecord, received: false }
	}
	const winner = resolveConflict(localRecord, remoteRecord, context)
	return { record: winner, received: !sameRecord(localRecord, winner) }
}

const metadataEntries = (records: CloudRecord[]): Record<string, SyncMetadataEntry> => {
	const entries: Record<string, SyncMetadataEntry> = {}
	for (const record of records) {
		entries[recordKey(record.kind, record.id)] = {
			fingerprint: record.payload,
			modifiedAt: record.modifiedAt,
			deviceId: record.deviceId,
			deleted: record.deleted,
		}
	}
	return entries
}

/**
 * Merge the local allowlist with record-granular private CloudKit data.
 *
 * Pull always happens before this function's returned records may be pushed.
 * That ordering is what stops a fresh iPad's defaults from replacing an
 * existing iPhone library.
 */
export const reconcileCloudRecords = ({ local, metadata, remote, deviceId, now }: {
	local: SyncSnapshot
	metadata: SyncMetadata
	remote: CloudRecord[]
	deviceId: string
	now: number
}): CloudReconcileResult => {
	const localList = localRecords(local, metadata, deviceId, now)
	const localByKey = new Map(localList.map(record => [recordKey(record.kind, record.id), record]))
	const remoteByKey = latestRemoteRecords(remote)

	const merged: CloudRecord[] = []
	let received = 0
	for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
		const context = { untracked: metadata.entries[key] === undefined, deviceId, now }
		const outcome = mergeKey(localByKey.get(key), remoteByKey.get(key), context)
		if (!outcome) {
			continue
		}
		merged.push(outcome.record)
		if (outcome.received) {
			received++
		}
	}

	merged.sort((a, b) => recordKey(a.kind, a.id).localeCompare(recordKey(b.kind, b.id)))
	return {
		snapshot: snapshotFrom(merged, local.settings),
		metadata: { version: CLOUD_SYNC_VERSION, accountId: metadata.accountId, entries: metadataEntries(merged) },
		records: merged,
		received,
	}
}
