import type { RouteEntry } from './history.js'
import { mergeJourneyObservations, readableJourneys, type TrackedJourney } from './journeys.js'
import { defaultSettings, migrateSettings, migrateWatchConfig, type Settings } from './settings.js'
import type { WatchConfig } from './types.js'

export const CLOUD_SYNC_VERSION = 1

export type CloudRecordKind = 'watch' | 'journey' | 'route' | 'settings'

/** One logical user-authored value stored as its own private CloudKit record. */
export interface CloudRecord {
	kind: CloudRecordKind
	id: string
	payload: string | null
	modifiedAt: number
	deviceId: string
	deleted: boolean
}

export interface SyncMetadataEntry {
	fingerprint: string | null
	modifiedAt: number
	deviceId: string
	deleted: boolean
}

/** Local-only clocks and tombstones. This object is never sent to iCloud. */
export interface SyncMetadata {
	version: number
	accountId: string | null
	entries: Record<string, SyncMetadataEntry>
}

export interface SyncSnapshot {
	watches: WatchConfig[]
	journeys: TrackedJourney[]
	routes: RouteEntry[]
	settings: Settings
}

export interface CloudReconcileResult {
	snapshot: SyncSnapshot
	metadata: SyncMetadata
	records: CloudRecord[]
	/** Remote additions, edits or deletions that changed the local snapshot. */
	received: number
}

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

const recordKey = (kind: CloudRecordKind, id: string): string => `${kind}:${id}`

const stableValue = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(stableValue)
	if (typeof value !== 'object' || value === null) return value
	const record = value as Record<string, unknown>
	return Object.fromEntries(
		Object.keys(record).sort((a, b) => a.localeCompare(b)).map(key => [key, stableValue(record[key])]),
	)
}

const stableStringify = (value: unknown): string => JSON.stringify(stableValue(value))

const initialModifiedAt = (kind: CloudRecordKind, value: unknown): number => {
	if (kind === 'watch' || kind === 'journey') {
		const createdAt = (value as { createdAt?: unknown }).createdAt
		return typeof createdAt === 'number' && Number.isFinite(createdAt) ? Math.max(1, createdAt) : 1
	}
	if (kind === 'route') {
		const lastUsedAt = (value as { lastUsedAt?: unknown }).lastUsedAt
		return typeof lastUsedAt === 'number' && Number.isFinite(lastUsedAt) ? Math.max(1, lastUsedAt) : 1
	}
	// A new device's defaults must lose to an existing cloud setting. Once this
	// device has metadata, real edits receive `now` below.
	return 1
}

interface LocalValue {
	kind: CloudRecordKind
	id: string
	value: unknown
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

const localRecords = (
	snapshot: SyncSnapshot, metadata: SyncMetadata, deviceId: string, now: number,
): CloudRecord[] => {
	const records = new Map<string, CloudRecord>()
	const present = new Set<string>()
	// A logical floor keeps edits monotonic even when two devices disagree about
	// wall-clock time. Cloud conflicts compare this value before the device id.
	let nextModifiedAt = Math.max(
		now,
		...Object.values(metadata.entries).map(entry => entry.modifiedAt + 1),
	)
	const changedAt = (): number => nextModifiedAt++
	for (const item of localValues(snapshot)) {
		const key = recordKey(item.kind, item.id)
		present.add(key)
		const payload = stableStringify(item.value)
		const previous = metadata.entries[key]
		if (item.kind === 'settings' && previous?.deleted
			&& payload === stableStringify(defaultSettings())) {
			records.set(key, {
				kind: item.kind,
				id: item.id,
				payload: null,
				modifiedAt: previous.modifiedAt,
				deviceId: previous.deviceId,
				deleted: true,
			})
			continue
		}
		const unchanged = previous && !previous.deleted && previous.fingerprint === payload
		records.set(key, {
			kind: item.kind,
			id: item.id,
			payload,
			modifiedAt: unchanged ? previous.modifiedAt : previous ? changedAt() : initialModifiedAt(item.kind, item.value),
			deviceId: unchanged ? previous.deviceId : deviceId,
			deleted: false,
		})
	}

	for (const [key, previous] of Object.entries(metadata.entries)) {
		if (present.has(key)) continue
		const separator = key.indexOf(':')
		const kind = key.slice(0, separator) as CloudRecordKind
		const id = key.slice(separator + 1)
		if (!isKind(kind) || !id) continue
		records.set(key, {
			kind,
			id,
			payload: null,
			modifiedAt: previous.deleted ? previous.modifiedAt : changedAt(),
			deviceId: previous.deleted ? previous.deviceId : deviceId,
			deleted: true,
		})
	}
	return [...records.values()]
}

const isKind = (value: unknown): value is CloudRecordKind =>
	value === 'watch' || value === 'journey' || value === 'route' || value === 'settings'

const isRecordEnvelope = (value: unknown): value is CloudRecord => {
	const record = value as Partial<CloudRecord> | null
	return !!record && isKind(record.kind) && typeof record.id === 'string' && record.id.length > 0
		&& typeof record.modifiedAt === 'number' && Number.isFinite(record.modifiedAt)
		&& typeof record.deviceId === 'string' && record.deviceId.length > 0
		&& typeof record.deleted === 'boolean'
		&& (record.deleted ? record.payload === null : typeof record.payload === 'string')
}

const routeOf = (value: unknown): RouteEntry | null => {
	const route = value as Partial<RouteEntry> | null
	if (!route || typeof route.id !== 'string' || typeof route.lastUsedAt !== 'number'
		|| typeof route.pinned !== 'boolean' || typeof route.origin !== 'object'
		|| route.origin === null || typeof route.destination !== 'object' || route.destination === null) return null
	return route as RouteEntry
}

const watchOf = (value: unknown): WatchConfig | null => {
	const watch = value as Partial<WatchConfig> | null
	if (!watch || typeof watch.id !== 'string' || typeof watch.origin !== 'object' || watch.origin === null
		|| typeof watch.destination !== 'object' || watch.destination === null
		|| typeof watch.createdAt !== 'number') return null
	try {
		return migrateWatchConfig(watch as WatchConfig)
	} catch {
		return null
	}
}

const decodePayload = (record: CloudRecord): unknown | null => {
	if (record.deleted || record.payload === null) return null
	let parsed: unknown
	try {
		parsed = JSON.parse(record.payload) as unknown
	} catch {
		return null
	}
	if (record.kind === 'watch') return watchOf(parsed)
	if (record.kind === 'journey') return readableJourneys([parsed])[0] ?? null
	if (record.kind === 'route') return routeOf(parsed)
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
	return migrateSettings(parsed)
}

const validRecord = (value: unknown): CloudRecord | null => {
	if (!isRecordEnvelope(value)) return null
	if (!value.deleted && decodePayload(value) === null) return null
	return value
}

const compareRecords = (left: CloudRecord, right: CloudRecord): number => {
	if (left.modifiedAt !== right.modifiedAt) return left.modifiedAt - right.modifiedAt
	return left.deviceId.localeCompare(right.deviceId)
}

const sameRecord = (left: CloudRecord | undefined, right: CloudRecord): boolean => !!left
	&& left.kind === right.kind && left.id === right.id && left.payload === right.payload
	&& left.modifiedAt === right.modifiedAt && left.deviceId === right.deviceId && left.deleted === right.deleted

const mergeJourneyRecord = (
	winner: CloudRecord, other: CloudRecord, deviceId: string, now: number,
): CloudRecord => {
	if (winner.deleted || other.deleted) return winner
	const primary = decodePayload(winner) as TrackedJourney | null
	const secondary = decodePayload(other) as TrackedJourney | null
	if (!primary || !secondary) return winner
	const observed = mergeJourneyObservations([primary], [secondary])[0]
	const primaryFareAt = primary.fareUpdatedAt ?? winner.modifiedAt
	const secondaryFareAt = secondary.fareUpdatedAt ?? other.modifiedAt
	const fareOwner = primaryFareAt >= secondaryFareAt ? primary : secondary
	const primaryCompensationAt = primary.compensationUpdatedAt
		?? (primary.compensationReceivedEur !== undefined ? winner.modifiedAt : Number.NEGATIVE_INFINITY)
	const secondaryCompensationAt = secondary.compensationUpdatedAt
		?? (secondary.compensationReceivedEur !== undefined ? other.modifiedAt : Number.NEGATIVE_INFINITY)
	const compensationOwner = primaryCompensationAt >= secondaryCompensationAt ? primary : secondary
	const merged: TrackedJourney = {
		...secondary,
		...primary,
		...observed,
		farePaidEur: fareOwner.farePaidEur,
		fareSource: fareOwner.fareSource,
		fareUpdatedAt: fareOwner.fareUpdatedAt,
		compensationReceivedEur: compensationOwner.compensationReceivedEur,
		compensationUpdatedAt: compensationOwner.compensationUpdatedAt,
		...(primary.existingTicket ?? secondary.existingTicket
			? { existingTicket: primary.existingTicket ?? secondary.existingTicket }
			: {}),
		...(primary.options ?? secondary.options ? { options: primary.options ?? secondary.options } : {}),
		...(primary.booking ?? secondary.booking ? { booking: primary.booking ?? secondary.booking } : {}),
		...(primary.bookedAt ?? secondary.bookedAt ? { bookedAt: primary.bookedAt ?? secondary.bookedAt } : {}),
	}
	const payload = stableStringify(merged)
	if (payload === winner.payload) return winner
	return {
		...winner,
		payload,
		modifiedAt: Math.max(now, winner.modifiedAt + 1, other.modifiedAt + 1),
		deviceId,
	}
}

const snapshotFrom = (records: CloudRecord[], fallbackSettings: Settings): SyncSnapshot => {
	const watches: WatchConfig[] = []
	const journeys: TrackedJourney[] = []
	const routes: RouteEntry[] = []
	let settings = fallbackSettings
	for (const record of records) {
		if (record.deleted) {
			if (record.kind === 'settings') settings = defaultSettings()
			continue
		}
		const value = decodePayload(record)
		if (value === null) continue
		if (record.kind === 'watch') watches.push(value as WatchConfig)
		else if (record.kind === 'journey') journeys.push(value as TrackedJourney)
		else if (record.kind === 'route') routes.push(value as RouteEntry)
		else settings = value as Settings
	}
	return {
		watches: watches.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
		journeys: journeys.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
		routes: routes.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.lastUsedAt - a.lastUsedAt)),
		settings,
	}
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
	const remoteByKey = new Map<string, CloudRecord>()
	for (const candidate of remote) {
		const record = validRecord(candidate)
		if (!record) continue
		const key = recordKey(record.kind, record.id)
		const existing = remoteByKey.get(key)
		if (!existing || compareRecords(existing, record) < 0) remoteByKey.set(key, record)
	}

	const merged: CloudRecord[] = []
	let received = 0
	for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
		const localRecord = localByKey.get(key)
		const remoteRecord = remoteByKey.get(key)
		if (!localRecord && remoteRecord) {
			merged.push(remoteRecord)
			received++
			continue
		}
		if (localRecord && !remoteRecord) {
			merged.push(localRecord)
			continue
		}
		if (!localRecord || !remoteRecord) continue
		// A metadata-free settings value is normally a fresh device's defaults.
		// Its synthetic timestamp is also 1, so a random device-id tie-break could
		// otherwise replace an established iCloud preference set on first launch.
		const freshLocalSettings = localRecord.kind === 'settings' && metadata.entries[key] === undefined
		let winner = freshLocalSettings
			? remoteRecord
			: compareRecords(localRecord, remoteRecord) >= 0 ? localRecord : remoteRecord
		const other = winner === localRecord ? remoteRecord : localRecord
		if (winner.kind === 'journey') winner = mergeJourneyRecord(winner, other, deviceId, now)
		merged.push(winner)
		if (!sameRecord(localRecord, winner) && remoteByKey.has(key)) received++
	}

	merged.sort((a, b) => recordKey(a.kind, a.id).localeCompare(recordKey(b.kind, b.id)))
	const entries: Record<string, SyncMetadataEntry> = {}
	for (const record of merged) {
		entries[recordKey(record.kind, record.id)] = {
			fingerprint: record.payload,
			modifiedAt: record.modifiedAt,
			deviceId: record.deviceId,
			deleted: record.deleted,
		}
	}
	return {
		snapshot: snapshotFrom(merged, local.settings),
		metadata: { version: CLOUD_SYNC_VERSION, accountId: metadata.accountId, entries },
		records: merged,
		received,
	}
}
