import type { CloudRecord, SyncMetadata } from './cloud-sync.js'
import type { ICloudBridge, ICloudSyncState } from './icloud-sync-service.js'

type Entries = SyncMetadata['entries']

const cloudKind = (value: string): CloudRecord['kind'] | null =>
	value === 'watch' || value === 'journey' || value === 'route' || value === 'settings' ? value : null

const recordKey = (record: Pick<CloudRecord, 'kind' | 'id'>): string => `${record.kind}:${record.id}`

const isConflict = (record: CloudRecord): boolean => !record.deleted

/** Every pulled record, plus the ones this device knows of but the pull missed. */
const knownRecords = (pulled: CloudRecord[], entries: Entries): Map<string, CloudRecord> => {
	const byKey = new Map<string, CloudRecord>()
	for (const record of pulled) {
		if (cloudKind(record.kind) && record.id) {
			byKey.set(recordKey(record), record)
		}
	}
	for (const [key, metadata] of Object.entries(entries)) {
		const separator = key.indexOf(':')
		const kind = cloudKind(key.slice(0, separator))
		const id = key.slice(separator + 1)
		if (!kind || !id || byKey.has(key)) {
			continue
		}
		byKey.set(key, {
			kind,
			id,
			payload: null,
			modifiedAt: metadata.modifiedAt,
			deviceId: metadata.deviceId,
			deleted: metadata.deleted,
		})
	}
	return byKey
}

const tombstonesFor = (byKey: Map<string, CloudRecord>, state: ICloudSyncState, now: number): CloudRecord[] =>
	[...byKey.entries()].map(([key, record]) => ({
		...record,
		payload: null,
		modifiedAt: Math.max(now, record.modifiedAt + 1, (state.metadata.entries[key]?.modifiedAt ?? 0) + 1),
		deviceId: state.deviceId,
		deleted: true,
	}))

const outdatedTombstones = (tombstones: CloudRecord[], conflicts: CloudRecord[]): CloudRecord[] => {
	const conflictByKey = new Map(conflicts.map(record => [recordKey(record), record]))
	return tombstones.map(record => {
		const conflict = conflictByKey.get(recordKey(record))
		return conflict
			? { ...record, modifiedAt: Math.max(record.modifiedAt + 1, conflict.modifiedAt + 1) }
			: record
	})
}

/** Push the tombstones, retrying once past newer records; returns what was stored. */
const pushTombstones = async (bridge: ICloudBridge, tombstones: CloudRecord[]): Promise<CloudRecord[]> => {
	const saved = await bridge.push(tombstones)
	const conflicts = saved.records.filter(isConflict)
	if (conflicts.length === 0) {
		return tombstones
	}
	const retry = outdatedTombstones(tombstones, conflicts)
	const retried = await bridge.push(retry)
	if (retried.records.some(isConflict)) {
		throw new Error('CloudKit delete conflict')
	}
	return retry
}

const deletedEntry = (modifiedAt: number, deviceId: string): Entries[string] => ({
	fingerprint: null,
	modifiedAt,
	deviceId,
	deleted: true,
})

/** Tombstone every private record and return the metadata entries that record it. */
export const deleteAllICloudRecords = async (
	state: ICloudSyncState, bridge: ICloudBridge, now: number,
): Promise<Entries> => {
	const pulled = await bridge.pull()
	const tombstones = tombstonesFor(knownRecords(pulled.records, state.metadata.entries), state, now)
	const stored = await pushTombstones(bridge, tombstones)
	const entries: Entries = {}
	for (const record of stored) {
		entries[recordKey(record)] = deletedEntry(record.modifiedAt, record.deviceId)
	}
	return entries
}

/** Local tombstones for a delete-all that must be retried. */
export const pendingDeletionEntries = (state: ICloudSyncState, now: number): Entries => {
	const entries: Entries = {}
	for (const [key, entry] of Object.entries(state.metadata.entries)) {
		entries[key] = deletedEntry(Math.max(now, entry.modifiedAt + 1), state.deviceId)
	}
	return entries
}
