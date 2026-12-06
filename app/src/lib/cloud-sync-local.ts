import { defaultSettings, migrateSettings, migrateWatchConfig } from './settings.js'
import { isKind, recordKey, stableStringify } from './cloud-sync-records.js'
import type {
	CloudRecord, CloudRecordKind, SyncMetadata, SyncMetadataEntry, SyncSnapshot,
} from './cloud-sync-types.js'

interface LocalValue {
	kind: CloudRecordKind
	id: string
	value: unknown
}

interface LocalClock {
	deviceId: string
	changedAt: () => number
}

const positiveClock = (value: unknown): number =>
	typeof value === 'number' && Number.isFinite(value) ? Math.max(1, value) : 1

const initialModifiedAt = (kind: CloudRecordKind, value: unknown): number => {
	if (kind === 'watch' || kind === 'journey') {
		return positiveClock((value as { createdAt?: unknown }).createdAt)
	}
	if (kind === 'route') {
		return positiveClock((value as { lastUsedAt?: unknown }).lastUsedAt)
	}
	// A new device's defaults must lose to an existing cloud setting. Once this
	// device has metadata, real edits receive `now` below.
	return 1
}

const localValues = (snapshot: SyncSnapshot): LocalValue[] => [
	// Canonicalise schema migrations before fingerprinting. Otherwise the first
	// sync writes the legacy shape into metadata, the in-memory migrated shape
	// looks like a fresh local edit on the next sync, and can overwrite a newer
	// change from another device.
	...snapshot.watches.map(value => ({
		kind: 'watch' as const,
		id: value.id,
		value: migrateWatchConfig(value),
	})),
	...snapshot.journeys.map(value => ({ kind: 'journey' as const, id: value.id, value })),
	...snapshot.routes.map(({ id, origin, destination, lastUsedAt, pinned, lastSearch }) => ({
		kind: 'route' as const,
		id,
		value: {
			id, origin, destination, lastUsedAt, pinned,
			...(lastSearch ? { lastSearch } : {}),
		},
	})),
	{ kind: 'settings', id: 'settings', value: migrateSettings(snapshot.settings) },
]

/**
 * A logical floor keeps edits monotonic even when two devices disagree about
 * wall-clock time. Cloud conflicts compare this value before the device id.
 */
const logicalClock = (metadata: SyncMetadata, now: number): () => number => {
	let nextModifiedAt = Math.max(
		now,
		...Object.values(metadata.entries).map(entry => entry.modifiedAt + 1),
	)
	return () => nextModifiedAt++
}

const isDeletedDefaultSettings = (item: LocalValue, previous: SyncMetadataEntry, payload: string): boolean =>
	item.kind === 'settings' && previous.deleted && payload === stableStringify(defaultSettings())

const presentRecord = (
	item: LocalValue, previous: SyncMetadataEntry | undefined, clock: LocalClock,
): CloudRecord => {
	const payload = stableStringify(item.value)
	if (previous && isDeletedDefaultSettings(item, previous, payload)) {
		return {
			kind: item.kind,
			id: item.id,
			payload: null,
			modifiedAt: previous.modifiedAt,
			deviceId: previous.deviceId,
			deleted: true,
		}
	}
	if (previous && !previous.deleted && previous.fingerprint === payload) {
		return {
			kind: item.kind, id: item.id, payload, modifiedAt: previous.modifiedAt, deviceId: previous.deviceId, deleted: false,
		}
	}
	return {
		kind: item.kind,
		id: item.id,
		payload,
		modifiedAt: previous ? clock.changedAt() : initialModifiedAt(item.kind, item.value),
		deviceId: clock.deviceId,
		deleted: false,
	}
}

const parsedKey = (key: string): { kind: CloudRecordKind, id: string } | null => {
	const separator = key.indexOf(':')
	const kind = key.slice(0, separator)
	const id = key.slice(separator + 1)
	if (!isKind(kind) || !id) {
		return null
	}
	return { kind, id }
}

const tombstoneRecord = (key: string, previous: SyncMetadataEntry, clock: LocalClock): CloudRecord | null => {
	const parsed = parsedKey(key)
	if (!parsed) {
		return null
	}
	if (previous.deleted) {
		return { ...parsed, payload: null, modifiedAt: previous.modifiedAt, deviceId: previous.deviceId, deleted: true }
	}
	return { ...parsed, payload: null, modifiedAt: clock.changedAt(), deviceId: clock.deviceId, deleted: true }
}

export const localRecords = (
	snapshot: SyncSnapshot, metadata: SyncMetadata, deviceId: string, now: number,
): CloudRecord[] => {
	const records = new Map<string, CloudRecord>()
	const clock: LocalClock = { deviceId, changedAt: logicalClock(metadata, now) }
	for (const item of localValues(snapshot)) {
		const key = recordKey(item.kind, item.id)
		records.set(key, presentRecord(item, metadata.entries[key], clock))
	}
	for (const [key, previous] of Object.entries(metadata.entries)) {
		if (records.has(key)) {
			continue
		}
		const tombstone = tombstoneRecord(key, previous, clock)
		if (tombstone) {
			records.set(key, tombstone)
		}
	}
	return [...records.values()]
}
