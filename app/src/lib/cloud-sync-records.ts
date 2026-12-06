import type { RouteEntry } from './history.js'
import { readableJourneys, type TrackedJourney } from './journeys.js'
import { migrateSettings, migrateWatchConfig, type Settings } from './settings.js'
import type { WatchConfig } from './types.js'
import type { CloudRecord, CloudRecordKind } from './cloud-sync-types.js'

export type DecodedPayload = WatchConfig | TrackedJourney | RouteEntry | Settings

export const recordKey = (kind: CloudRecordKind, id: string): string => `${kind}:${id}`

const stableValue = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		return value.map(stableValue)
	}
	if (typeof value !== 'object' || value === null) {
		return value
	}
	const record = value as Record<string, unknown>
	return Object.fromEntries(
		Object.keys(record).sort((a, b) => a.localeCompare(b)).map(key => [key, stableValue(record[key])]),
	)
}

export const stableStringify = (value: unknown): string => JSON.stringify(stableValue(value))

export const isKind = (value: unknown): value is CloudRecordKind =>
	value === 'watch' || value === 'journey' || value === 'route' || value === 'settings'

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0

const isObjectValue = (value: unknown): value is object => typeof value === 'object' && value !== null

const hasRecordIdentity = (record: Partial<CloudRecord>): boolean =>
	isKind(record.kind) && isNonEmptyString(record.id)

const hasRecordClock = (record: Partial<CloudRecord>): boolean =>
	typeof record.modifiedAt === 'number' && Number.isFinite(record.modifiedAt) && isNonEmptyString(record.deviceId)

/** A tombstone carries no payload; a live record always carries one. */
const payloadMatchesDeletion = (record: Partial<CloudRecord>): boolean => {
	if (typeof record.deleted !== 'boolean') {
		return false
	}
	return record.deleted ? record.payload === null : typeof record.payload === 'string'
}

const isRecordEnvelope = (value: unknown): value is CloudRecord => {
	const record = value as Partial<CloudRecord> | null
	return !!record && hasRecordIdentity(record) && hasRecordClock(record) && payloadMatchesDeletion(record)
}

const hasEndpoints = (value: { origin?: unknown, destination?: unknown }): boolean =>
	isObjectValue(value.origin) && isObjectValue(value.destination)

const routeOf = (value: unknown): RouteEntry | null => {
	const route = value as Partial<RouteEntry> | null
	if (!route || typeof route.id !== 'string' || !hasEndpoints(route)) {
		return null
	}
	if (typeof route.lastUsedAt !== 'number' || typeof route.pinned !== 'boolean') {
		return null
	}
	return route as RouteEntry
}

const watchOf = (value: unknown): WatchConfig | null => {
	const watch = value as Partial<WatchConfig> | null
	if (!watch || typeof watch.id !== 'string' || typeof watch.createdAt !== 'number' || !hasEndpoints(watch)) {
		return null
	}
	try {
		return migrateWatchConfig(watch as WatchConfig)
	} catch {
		return null
	}
}

const journeyOf = (value: unknown): TrackedJourney | null => readableJourneys([value])[0] ?? null

const settingsOf = (value: unknown): Settings | null =>
	isObjectValue(value) && !Array.isArray(value) ? migrateSettings(value) : null

const DECODERS: Record<CloudRecordKind, (value: unknown) => DecodedPayload | null> = {
	watch: watchOf,
	journey: journeyOf,
	route: routeOf,
	settings: settingsOf,
}

const parsedJson = (text: string): { value: unknown } | null => {
	try {
		return { value: JSON.parse(text) as unknown }
	} catch {
		return null
	}
}

export const decodePayload = (record: CloudRecord): DecodedPayload | null => {
	if (record.deleted || record.payload === null) {
		return null
	}
	const parsed = parsedJson(record.payload)
	return parsed ? DECODERS[record.kind](parsed.value) : null
}

export const validRecord = (value: unknown): CloudRecord | null => {
	if (!isRecordEnvelope(value)) {
		return null
	}
	if (!value.deleted && decodePayload(value) === null) {
		return null
	}
	return value
}

export const compareRecords = (left: CloudRecord, right: CloudRecord): number => {
	if (left.modifiedAt !== right.modifiedAt) {
		return left.modifiedAt - right.modifiedAt
	}
	return left.deviceId.localeCompare(right.deviceId)
}

const sameIdentity = (left: CloudRecord, right: CloudRecord): boolean =>
	left.kind === right.kind && left.id === right.id

const sameContent = (left: CloudRecord, right: CloudRecord): boolean =>
	left.payload === right.payload && left.modifiedAt === right.modifiedAt &&
	left.deviceId === right.deviceId && left.deleted === right.deleted

export const sameRecord = (left: CloudRecord | undefined, right: CloudRecord): boolean =>
	left !== undefined && sameIdentity(left, right) && sameContent(left, right)
