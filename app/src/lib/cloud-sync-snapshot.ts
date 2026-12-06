import type { RouteEntry } from './history.js'
import type { TrackedJourney } from './journeys.js'
import { defaultSettings, type Settings } from './settings.js'
import type { WatchConfig } from './types.js'
import { decodePayload } from './cloud-sync-records.js'
import type { CloudRecord, SyncSnapshot } from './cloud-sync-types.js'

const byCreation = (a: { createdAt: number, id: string }, b: { createdAt: number, id: string }): number =>
	a.createdAt - b.createdAt || a.id.localeCompare(b.id)

const byRouteOrder = (a: RouteEntry, b: RouteEntry): number =>
	(Number(b.pinned) - Number(a.pinned)) || (b.lastUsedAt - a.lastUsedAt)

const addToSnapshot = (snapshot: SyncSnapshot, record: CloudRecord): void => {
	if (record.deleted) {
		if (record.kind === 'settings') {
			snapshot.settings = defaultSettings()
		}
		return
	}
	const value = decodePayload(record)
	if (value === null) {
		return
	}
	if (record.kind === 'watch') {
		snapshot.watches.push(value as WatchConfig)
	} else if (record.kind === 'journey') {
		snapshot.journeys.push(value as TrackedJourney)
	} else if (record.kind === 'route') {
		snapshot.routes.push(value as RouteEntry)
	} else {
		snapshot.settings = value as Settings
	}
}

export const snapshotFrom = (records: CloudRecord[], fallbackSettings: Settings): SyncSnapshot => {
	const snapshot: SyncSnapshot = { watches: [], journeys: [], routes: [], settings: fallbackSettings }
	for (const record of records) {
		addToSnapshot(snapshot, record)
	}
	snapshot.watches.sort(byCreation)
	snapshot.journeys.sort(byCreation)
	snapshot.routes.sort(byRouteOrder)
	return snapshot
}
