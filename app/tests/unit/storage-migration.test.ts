import { beforeEach, describe, expect, it, vi } from 'vitest'

const { native, dispatchEvent, failedWrites } = vi.hoisted(() => ({
	native: { value: false },
	dispatchEvent: vi.fn(),
	failedWrites: new Set<string>(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => native.value },
}))
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: localStorage.getItem(key) })),
		set: vi.fn(async ({ key, value }: { key: string, value: string }) => {
			if (failedWrites.has(key)) throw new Error(`write failed: ${key}`)
			localStorage.setItem(key, value)
		}),
	},
}))
vi.mock('@capacitor/background-runner', () => ({
	BackgroundRunner: { dispatchEvent },
}))

const {
	APP_STATE_KEY,
	JOURNEYS_KEY,
	STORAGE_BACKUP_SUFFIX,
	STORAGE_RECOVERY_SUFFIX,
	WATCHES_KEY,
	emptyAppState,
	loadAppState,
	loadJourneyState,
	loadJourneys,
	loadWatchConfigState,
	loadWatchConfigs,
	resyncJourneys,
	resyncWatchConfigs,
	saveJourneys,
} = await import('../../src/lib/storage.js')

const journey = (id: string) => ({
	id,
	createdAt: 1,
	legs: [{
		line: 'ICE 1',
		category: 'ICE',
		number: '1',
		from: 'Berlin Hbf',
		to: 'Muenchen Hbf',
		fromExtId: '8011160',
		toExtId: '8000261',
		departure: '2026-09-01T08:00:00+02:00',
		arrival: '2026-09-01T12:00:00+02:00',
		actualArrival: null,
		cancelled: false,
	}],
	farePaidEur: null,
	lastCheckedAt: null,
})

const watch = (id: string) => ({
	id,
	origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: 'munich', extId: '8000261', name: 'Muenchen Hbf' },
	options: {
		firstClass: false,
		travellers: [{ type: 'ERWACHSENER', bahncard: null }],
		products: ['ICE'],
		maxTransfers: null,
		bikeCarriage: false,
		deutschlandTicketOnly: false,
		arriveBy: false,
		via: [],
	},
	filters: {},
	threshold: null,
	days: 7,
	createdAt: 1,
})

const backup = (key: string): string => `${key}${STORAGE_BACKUP_SUFFIX}`
const recovery = (key: string): string => `${key}${STORAGE_RECOVERY_SUFFIX}`

beforeEach(() => {
	native.value = false
	dispatchEvent.mockReset()
	failedWrites.clear()
	localStorage.clear()
})

describe('migration-safe storage', () => {
	it('recovers app settings from the last readable copy', async () => {
		const good = JSON.stringify({ ...emptyAppState(), onboardedAt: 123 })
		localStorage.setItem(APP_STATE_KEY, '{broken')
		localStorage.setItem(backup(APP_STATE_KEY), good)

		expect((await loadAppState()).onboardedAt).toBe(123)
		expect(localStorage.getItem(APP_STATE_KEY)).toBe(good)
	})

	it('keeps the pre-migration JSON before decoding it for the first time', async () => {
		const raw = JSON.stringify([journey('j1')])
		localStorage.setItem(JOURNEYS_KEY, raw)

		expect((await loadJourneys()).map(one => one.id)).toEqual(['j1'])
		expect(localStorage.getItem(recovery(JOURNEYS_KEY))).toBe(raw)
	})

	it('recovers journeys from the last readable copy instead of collapsing to an empty list', async () => {
		const good = JSON.stringify([journey('j1')])
		localStorage.setItem(JOURNEYS_KEY, '{broken')
		localStorage.setItem(backup(JOURNEYS_KEY), good)

		expect((await loadJourneys()).map(one => one.id)).toEqual(['j1'])
		expect(localStorage.getItem(JOURNEYS_KEY)).toBe(good)
	})

	it('returns a readable primary when its recovery copy cannot be written', async () => {
		const raw = JSON.stringify([journey('j1')])
		localStorage.setItem(JOURNEYS_KEY, raw)
		native.value = true
		failedWrites.add(recovery(JOURNEYS_KEY))

		expect((await loadJourneys()).map(one => one.id)).toEqual(['j1'])
	})

	it('returns a readable backup when repairing the primary fails', async () => {
		const good = JSON.stringify([journey('j1')])
		localStorage.setItem(JOURNEYS_KEY, '{broken')
		localStorage.setItem(backup(JOURNEYS_KEY), good)
		native.value = true
		failedWrites.add(JOURNEYS_KEY)

		const loaded = await loadJourneyState()
		expect(loaded.value.map(one => one.id)).toEqual(['j1'])
		expect(loaded.status).toBe('recovered')
	})

	it('falls back when a syntactically valid watch list cannot be migrated', async () => {
		const good = JSON.stringify([watch('w1')])
		localStorage.setItem(WATCHES_KEY, JSON.stringify([null]))
		localStorage.setItem(backup(WATCHES_KEY), good)

		expect((await loadWatchConfigs()).map(one => one.id)).toEqual(['w1'])
		expect(localStorage.getItem(WATCHES_KEY)).toBe(good)
	})

	it('marks an unreadable primary so startup cannot push an empty list into the runner', async () => {
		localStorage.setItem(WATCHES_KEY, '{broken')
		localStorage.setItem(JOURNEYS_KEY, JSON.stringify([null]))

		expect((await loadWatchConfigState()).status).toBe('unreadable')
		expect((await loadJourneyState()).status).toBe('unreadable')
	})

	it('does not overwrite the runner when every local recovery copy is unreadable', async () => {
		localStorage.setItem(WATCHES_KEY, '{broken')
		localStorage.setItem(JOURNEYS_KEY, '{broken')
		native.value = true

		await resyncWatchConfigs()
		await resyncJourneys()

		expect(dispatchEvent).not.toHaveBeenCalled()
	})

	it('preserves the previous readable list before replacing it', async () => {
		const previous = JSON.stringify([journey('old')])
		localStorage.setItem(JOURNEYS_KEY, previous)

		await saveJourneys([journey('new')])

		expect(localStorage.getItem(backup(JOURNEYS_KEY))).toBe(previous)
		expect((await loadJourneys()).map(one => one.id)).toEqual(['new'])
	})

	it('does not resurrect deliberately deleted journeys from a recovery copy', async () => {
		localStorage.setItem(JOURNEYS_KEY, JSON.stringify([journey('j1')]))
		await loadJourneys()

		await saveJourneys([])
		localStorage.setItem(JOURNEYS_KEY, '{broken')

		expect(await loadJourneys()).toEqual([])
		expect(localStorage.getItem(recovery(JOURNEYS_KEY))).toBe('[]')
	})
})
