import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../../src/lib/settings.js'
import {
	emptySyncMetadata, preserveLocalRouteCache, reconcileCloudRecords,
	type CloudRecord, type SyncSnapshot,
} from '../../src/lib/cloud-sync.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import type { WatchConfig } from '../../src/lib/types.js'

const watch = (id: string, label = ''): WatchConfig => ({
	id,
	origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: 'munich', extId: '8000261', name: 'Muenchen Hbf' },
	options: {
		firstClass: false,
		travellers: [{ type: 'ERWACHSENER', bahncard: null }],
		products: ['ICE'],
		maxTransfers: null,
		minTransferMinutes: null,
		bikeCarriage: false,
		deutschlandTicketOnly: false,
		arriveBy: false,
		via: [],
	},
	filters: {
		maxDurationHours: null,
		departureAfterMinutes: null,
		arrivalBeforeMinutes: null,
		excludeBus: false,
		hiddenOperators: [],
		maxOccupancy: null,
		minPunctualPercent: null,
		minScore: null,
		maxTransferWaitMinutes: null,
		overnight: 'any',
		excludeDisrupted: false,
	},
	threshold: null,
	days: 7,
	createdAt: 100,
	...(label ? { label } : {}),
})

const journey = (id: string, actualArrival: string | null = null): TrackedJourney => ({
	id,
	createdAt: 100,
	legs: [{
		line: 'ICE 100',
		category: 'ICE',
		number: '100',
		from: 'Berlin Hbf',
		to: 'Muenchen Hbf',
		fromExtId: '8011160',
		toExtId: '8000261',
		departure: '2026-09-01T08:00:00+02:00',
		arrival: '2026-09-01T12:00:00+02:00',
		actualArrival,
		cancelled: false,
	}],
	farePaidEur: null,
	lastCheckedAt: actualArrival ? 300 : null,
})

const snapshot = (over: Partial<SyncSnapshot> = {}): SyncSnapshot => ({
	watches: [],
	journeys: [],
	routes: [],
	settings: defaultSettings(),
	...over,
})

const cloud = (
	kind: CloudRecord['kind'], id: string, value: unknown, modifiedAt: number, deviceId = 'remote',
): CloudRecord => ({ kind, id, payload: JSON.stringify(value), modifiedAt, deviceId, deleted: false })

describe('record-wise iCloud reconciliation', () => {
	it('unions additions made on two devices', () => {
		const result = reconcileCloudRecords({
			local: snapshot({ watches: [watch('local')] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('watch', 'remote', watch('remote'), 200)],
			deviceId: 'phone',
			now: 300,
		})

		expect(result.snapshot.watches.map(one => one.id).sort()).toEqual(['local', 'remote'])
	})

	it('uses the newer edit of the same record', () => {
		const first = reconcileCloudRecords({
			local: snapshot({ watches: [watch('same', 'Lokal')] }),
			metadata: emptySyncMetadata(),
			remote: [],
			deviceId: 'phone',
			now: 200,
		})
		const result = reconcileCloudRecords({
			local: first.snapshot,
			metadata: first.metadata,
			remote: [cloud('watch', 'same', watch('same', 'Vom iPad'), 500)],
			deviceId: 'phone',
			now: 600,
		})

		expect(result.snapshot.watches[0].label).toBe('Vom iPad')
		expect(result.received).toBe(1)
	})

	it('lets existing cloud settings beat a fresh device default even when timestamps tie', () => {
		const remoteSettings = defaultSettings()
		// Any value the fresh device would not have picked itself.
		remoteSettings.defaults.bikeCarriage = true
		const result = reconcileCloudRecords({
			local: snapshot(),
			metadata: emptySyncMetadata(),
			remote: [cloud('settings', 'settings', remoteSettings, 1, 'aaa-remote')],
			deviceId: 'zzz-new-ipad',
			now: 300,
		})

		expect(result.snapshot.settings.defaults.bikeCarriage).toBe(true)
	})

	it('keeps a newer tombstone from resurrecting a deleted item', () => {
		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [journey('gone')] }),
			metadata: emptySyncMetadata(),
			remote: [{
				kind: 'journey', id: 'gone', payload: null, modifiedAt: 900,
				deviceId: 'tablet', deleted: true,
			}],
			deviceId: 'phone',
			now: 1000,
		})

		expect(result.snapshot.journeys).toEqual([])
		expect(result.metadata.entries['journey:gone']?.deleted).toBe(true)
	})

	it('turns a local removal into a tombstone', () => {
		const first = reconcileCloudRecords({
			local: snapshot({ watches: [watch('remove')] }),
			metadata: emptySyncMetadata(),
			remote: [],
			deviceId: 'phone',
			now: 200,
		})
		const removed = reconcileCloudRecords({
			local: snapshot(),
			metadata: first.metadata,
			remote: first.records,
			deviceId: 'phone',
			now: 400,
		})

		expect(removed.records).toContainEqual(expect.objectContaining({
			kind: 'watch', id: 'remove', deleted: true, payload: null, modifiedAt: 400,
		}))
	})

	it('applies a settings tombstone as defaults without recreating the record', () => {
		const customized = defaultSettings()
		customized.defaults.bikeCarriage = true
		const seeded = reconcileCloudRecords({
			local: snapshot({ settings: customized }),
			metadata: emptySyncMetadata(),
			remote: [],
			deviceId: 'phone',
			now: 100,
		})
		const first = reconcileCloudRecords({
			local: snapshot({ settings: customized }),
			metadata: seeded.metadata,
			remote: [{
				kind: 'settings', id: 'settings', payload: null, modifiedAt: 500,
				deviceId: 'tablet', deleted: true,
			}],
			deviceId: 'phone',
			now: 600,
		})

		expect(first.snapshot.settings).toEqual(defaultSettings())
		const second = reconcileCloudRecords({
			local: first.snapshot,
			metadata: first.metadata,
			remote: first.records,
			deviceId: 'phone',
			now: 700,
		})
		expect(second.records.find(record => record.kind === 'settings')).toMatchObject({ deleted: true })
	})

	it('merges observed journey facts instead of letting a stale copy erase them', () => {
		const local = journey('j1', '2026-09-01T12:45:00+02:00')
		local.farePaidEur = 49.9
		const remote = journey('j1')
		remote.legs[0].cancelled = true
		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [local] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('journey', 'j1', remote, 50)],
			deviceId: 'phone',
			now: 600,
		})

		expect(result.snapshot.journeys[0].farePaidEur).toBe(49.9)
		expect(result.snapshot.journeys[0].legs[0].actualArrival).toBe('2026-09-01T12:45:00+02:00')
		expect(result.snapshot.journeys[0].legs[0].cancelled).toBe(true)
	})

	it('keeps the explicitly chosen route when a newer cloud envelope still has the booked route', () => {
		const local = journey('j1')
		local.bookedLegs = local.legs.map(leg => ({ ...leg }))
		local.legs = [{
			...local.legs[0], line: 'ICE 579', number: '579',
			departure: '2026-09-01T10:30:00+02:00', arrival: '2026-09-01T13:00:00+02:00',
		}]
		local.routeUpdatedAt = 800
		local.routeChangeKind = 'disruption-rescue'
		local.lastCheckedAt = null
		const remote = journey('j1', '2026-09-01T12:45:00+02:00')

		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [local] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('journey', 'j1', remote, 900)],
			deviceId: 'phone',
			now: 1_000,
		})

		expect(result.snapshot.journeys[0].legs[0].line).toBe('ICE 579')
		expect(result.snapshot.journeys[0].legs[0].actualArrival).toBeNull()
		expect(result.snapshot.journeys[0].bookedLegs?.[0].line).toBe('ICE 100')
		expect(result.snapshot.journeys[0].routeUpdatedAt).toBe(800)
		expect(result.snapshot.journeys[0].routeChangeKind).toBe('disruption-rescue')
	})

	it('keeps a Flex ticket choice as the sole baseline across a stale cloud envelope', () => {
		const local = journey('j1')
		local.legs = [{
			...local.legs[0], line: 'ICE 579', number: '579',
			departure: '2026-09-01T10:30:00+02:00', arrival: '2026-09-01T13:00:00+02:00',
		}]
		local.routeUpdatedAt = 800
		local.routeChangeKind = 'ticket-choice'
		local.existingTicket = {
			kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true,
		}
		const remote = journey('j1')

		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [local] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('journey', 'j1', remote, 900)],
			deviceId: 'phone',
			now: 1_000,
		})

		expect(result.snapshot.journeys[0].legs[0].line).toBe('ICE 579')
		expect(result.snapshot.journeys[0].bookedLegs).toBeUndefined()
		expect(result.snapshot.journeys[0].routeChangeKind).toBe('ticket-choice')
		expect(result.snapshot.journeys[0].existingTicket?.kind).toBe('flex')
	})

	it('keeps a later manual fare edit when another device updates the journey record', () => {
		const local = journey('j1')
		local.farePaidEur = 59.9
		local.fareSource = 'manual'
		local.fareUpdatedAt = 800
		const remote = journey('j1', '2026-09-01T12:10:00+02:00')
		remote.farePaidEur = 49.9
		remote.fareSource = 'search'
		remote.fareUpdatedAt = 700

		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [local] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('journey', 'j1', remote, 900)],
			deviceId: 'phone',
			now: 1_000,
		})

		expect(result.snapshot.journeys[0].farePaidEur).toBe(59.9)
		expect(result.snapshot.journeys[0].fareSource).toBe('manual')
		expect(result.snapshot.journeys[0].legs[0].actualArrival)
			.toBe('2026-09-01T12:10:00+02:00')
	})

	it('keeps a received reimbursement when a newer legacy copy has no reimbursement field', () => {
		const local = journey('j1')
		local.compensationReceivedEur = 44.95
		local.compensationUpdatedAt = 800
		const remote = journey('j1', '2026-09-01T12:10:00+02:00')

		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [local] }),
			metadata: emptySyncMetadata(),
			remote: [cloud('journey', 'j1', remote, 900)],
			deviceId: 'phone',
			now: 1_000,
		})

		expect(result.snapshot.journeys[0].compensationReceivedEur).toBe(44.95)
		expect(result.snapshot.journeys[0].compensationUpdatedAt).toBe(800)
		expect(result.snapshot.journeys[0].legs[0].actualArrival)
			.toBe('2026-09-01T12:10:00+02:00')
	})

	it('keeps an explicit fare removal from the newer journey winner', () => {
		const priced = journey('j1')
		priced.farePaidEur = 49.9
		const first = reconcileCloudRecords({
			local: snapshot({ journeys: [priced] }),
			metadata: emptySyncMetadata(),
			remote: [],
			deviceId: 'phone',
			now: 200,
		})
		const cleared = journey('j1')
		cleared.farePaidEur = null
		const result = reconcileCloudRecords({
			local: snapshot({ journeys: [cleared] }),
			metadata: first.metadata,
			remote: first.records,
			deviceId: 'phone',
			now: 600,
		})

		expect(result.snapshot.journeys[0].farePaidEur).toBeNull()
	})

	it('restores local-only route price hints after a cloud merge', () => {
		const synced = [{
			id: 'berlin>munich',
			origin: { id: 'berlin', name: 'Berlin Hbf' },
			destination: { id: 'munich', name: 'Muenchen Hbf' },
			lastUsedAt: 200,
			pinned: true,
		}]
		const restored = preserveLocalRouteCache(synced, [{ ...synced[0], lastCheapest: 19.99 }])

		expect(restored[0].lastCheapest).toBe(19.99)
	})

	it('ignores malformed and unknown cloud records', () => {
		const result = reconcileCloudRecords({
			local: snapshot(),
			metadata: emptySyncMetadata(),
			remote: [
				cloud('watch', 'broken', { id: 'broken' }, 200),
				{ kind: 'unknown', id: 'x', payload: '{}', modifiedAt: 200, deviceId: 'remote', deleted: false },
			] as CloudRecord[],
			deviceId: 'phone',
			now: 300,
		})

		expect(result.snapshot.watches).toEqual([])
		expect(result.records.some(record => record.id === 'broken' || record.id === 'x')).toBe(false)
	})

	it('serializes only the explicit sync allowlist', () => {
		const local = snapshot({
			watches: [watch('w1')],
			journeys: [journey('j1')],
			routes: [{
				id: 'berlin>munich',
				origin: { id: 'berlin', name: 'Berlin Hbf' },
				destination: { id: 'munich', name: 'Muenchen Hbf' },
				lastUsedAt: 100,
				pinned: true,
				lastCheapest: 19.99,
				lastSearch: {
					outbound: { kind: 'day', day: '2026-09-10' },
					inbound: { kind: 'day', day: '2026-09-15' },
				},
			}],
		})
		const result = reconcileCloudRecords({
			local,
			metadata: emptySyncMetadata(),
			remote: [],
			deviceId: 'phone',
			now: 300,
		})
		const serialized = JSON.stringify(result.records)

		expect(serialized).not.toMatch(/cache|token|notification|onboarded|knownPrices|observations|lastCheapest/)
		const routeRecord = result.records.find(record => record.kind === 'route')
		expect(JSON.parse(routeRecord?.payload ?? '{}')).toMatchObject({
			lastSearch: {
				outbound: { kind: 'day', day: '2026-09-10' },
				inbound: { kind: 'day', day: '2026-09-15' },
			},
		})
	})
})
