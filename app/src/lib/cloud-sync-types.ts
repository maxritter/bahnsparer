import type { RouteEntry } from './history.js'
import type { TrackedJourney } from './journeys.js'
import type { Settings } from './settings.js'
import type { WatchConfig } from './types.js'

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
