// The runner's config sync, exercised through the real event handler.
//
// `mergeConfigs` is what stands between a user nudging a price limit and the
// whole store of observations being reset: the UI pushes configs on every edit,
// and anything not carried across is gone for good. The handler is stubbed at
// the two globals the Background Runner provides (CapacitorKV, addEventListener)
// rather than reaching into the module, so this tests the path the device runs.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultFareOptions, noFilters, type Watch, type WatchConfig } from '../../src/lib/types.js'

const { captureJourneyMock, scheduleNotifications } = vi.hoisted(() => ({
	captureJourneyMock: vi.fn(),
	scheduleNotifications: vi.fn(),
}))

vi.mock('../../src/lib/journey-capture.js', () => ({ captureJourney: captureJourneyMock }))

type Handler = (
	resolve: (value?: unknown) => void,
	reject: (error?: unknown) => void,
	args: Record<string, unknown>,
) => void

const WATCHES_KEY = 'bahnsparer.watches'
const LOCALE_KEY = 'bahnsparer.locale'
const store = new Map<string, string>()
const handlers: Record<string, Handler> = {}

const station = (name: string) => ({ id: `id-${name}`, extId: name, name })

const config = (over: Partial<WatchConfig> = {}): WatchConfig => ({
	id: 'w1',
	origin: station('Berlin Hbf'),
	destination: station('Muenchen Hbf'),
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: 30,
	days: 7,
	createdAt: 0,
	...over,
})

const OBSERVED = {
	'2026-09-04': [{ at: 1, price: 39.99, connection: null }],
}

const seed = (watch: Partial<Watch> = {}): void => {
	store.set(WATCHES_KEY, JSON.stringify([{
		...config(),
		knownPrices: { '2026-09-04': 39.99 },
		notifiedPrices: {},
		notifiedRises: {},
		notifiedFlix: { '2026-09-04': 29.99 },
		altFares: {
			'2026-09-04': {
				price: 29.99, operator: 'Leo Express',
				departure: '2026-09-04T08:00:00+02:00', durationMs: 4 * 3600_000,
				changes: 0, departureStation: 'Frankfurt (Main) Sued',
			},
		},
		completedDays: ['2026-09-03'],
		cursor: 2,
		lastCheckedAt: 1_700_000_000_000,
		observations: OBSERVED,
		...watch,
	}]))
}

const save = (configs: WatchConfig[]): void => {
	handlers.saveWatches(() => {}, error => { throw error }, { watches: configs })
}

const load = (): Watch[] => {
	let loaded: Watch[] = []
	handlers.loadWatches(value => { loaded = (value as { watches: Watch[] }).watches }, error => { throw error }, {})
	return loaded
}

const stubRunnerGlobals = (): void => {
	vi.stubGlobal('CapacitorKV', {
		set: (key: string, value: string) => { store.set(key, value) },
		get: (key: string) => ({ value: store.get(key) }),
		remove: (key: string) => { store.delete(key) },
	})
	vi.stubGlobal('CapacitorNotifications', { schedule: scheduleNotifications })
	vi.stubGlobal('addEventListener', (event: string, handler: Handler) => { handlers[event] = handler })
}

beforeAll(async () => {
	stubRunnerGlobals()
	await import('../../src/runner/background.js')
})

beforeEach(() => {
	store.clear()
	captureJourneyMock.mockReset()
	scheduleNotifications.mockReset()
})

describe('merging UI config into the runner copy', () => {
	it('stores the selected notification language', () => {
		handlers.saveWatches(() => {}, error => { throw error }, { watches: [config()], locale: 'en' })
		expect(store.get(LOCALE_KEY)).toBe('en')
	})
	it('keeps the observations when only the price limit changed', () => {
		seed()
		save([config({ threshold: 25 })])
		const [watch] = load()
		expect(watch.threshold).toBe(25)
		expect(watch.observations).toEqual(OBSERVED)
		expect(watch.knownPrices).toEqual({ '2026-09-04': 39.99 })
		expect(watch.notifiedFlix).toEqual({ '2026-09-04': 29.99 })
		expect(watch.altFares?.['2026-09-04']?.operator).toBe('Leo Express')
		expect(watch.completedDays).toEqual(['2026-09-03'])
	})

	it('drops the observations when the route changed, because they price a different journey', () => {
		seed()
		save([config({ destination: station('Hamburg Hbf') })])
		const [watch] = load()
		expect(watch.observations).toEqual({})
		expect(watch.knownPrices).toEqual({})
		expect(watch.notifiedFlix).toEqual({})
		expect(watch.altFares).toEqual({})
		expect(watch.completedDays).toEqual([])
	})

	it('drops them when a fare option changed, for the same reason', () => {
		seed()
		save([config({ options: { ...defaultFareOptions(), firstClass: true } })])
		expect(load()[0].observations).toEqual({})
	})

	it('starts a watch the runner has never seen with an empty store', () => {
		seed()
		save([config({ id: 'w2' })])
		expect(load()[0].observations).toEqual({})
	})

	it('reads a watch stored before observations existed as an empty store, not undefined', () => {
		seed({ observations: undefined })
		save([config({ threshold: 25 })])
		expect(load()[0].observations).toEqual({})
	})
})

/**
 * The same round trip for tracked journeys, and it guards a defect that is
 * invisible from either side alone.
 *
 * Journeys are observed by BOTH halves - the runner on its own schedule, and the
 * app itself on resume, which is the whole iOS fallback (BGTaskScheduler may not
 * fire inside a four-hour trip). A merge that simply preferred one side silently
 * threw the other's observation away, and DB will not answer for that arrival
 * again once the day is over.
 */
const JOURNEYS_KEY = 'bahnsparer.journeys'

const journeyLeg = (over: Record<string, unknown> = {}) => ({
	line: 'ICE 691', category: 'ICE', number: '691',
	from: 'Berlin Hbf', to: 'Muenchen Hbf',
	fromExtId: '8098160', toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	actualArrival: null, cancelled: false,
	...over,
})

const journeyOf = (over: Record<string, unknown> = {}) => ({
	id: 'j1', createdAt: 0, legs: [journeyLeg()],
	farePaidEur: null, lastCheckedAt: null,
	...over,
})

const seedJourneys = (journeys: unknown[]): void => {
	store.set(JOURNEYS_KEY, JSON.stringify(journeys))
}

const saveJourneys = (journeys: unknown[]): void => {
	handlers.saveJourneys(() => {}, error => { throw error }, { journeys })
}

const loadJourneys = (): Array<ReturnType<typeof journeyOf>> => {
	let loaded: Array<ReturnType<typeof journeyOf>> = []
	handlers.loadJourneys(
		value => { loaded = (value as { journeys: Array<ReturnType<typeof journeyOf>> }).journeys },
		error => { throw error },
		{},
	)
	return loaded
}

const checkPrices = (): Promise<unknown> => new Promise((resolve, reject) => {
	handlers.checkPrices(resolve, reject, {})
})

describe('price checks through the Android runner transport', () => {
	const day = '2026-08-20'
	const fare = readFileSync(join(import.meta.dirname, '../fixtures/tagesbestpreis.json'), 'utf8')

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-08-19T10:00:00Z'))
		save([config({ dates: [day], threshold: 100 })])
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		stubRunnerGlobals()
		vi.useRealTimers()
	})

	it('persists the fare that the shared Android client returns', async () => {
		const request = vi.fn(() => vi.stubGlobal('__dbOfferResult', { status: 200, body: fare }))
		vi.stubGlobal('_dbOfferRequest', request)
		const fetch = vi.fn()
		vi.stubGlobal('fetch', fetch)

		await expect(checkPrices()).resolves.toMatchObject({ watches: 1, alerts: 1, low: expect.any(Number) })
		expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('/tagesbestpreis') }))
		expect(fetch).not.toHaveBeenCalled()
		const [watch] = load()
		expect(watch.knownPrices[day]).toBeGreaterThan(0)
		expect(watch.lastCheckedAt).toBe(Date.now())
		expect(scheduleNotifications).toHaveBeenCalledOnce()
	})

	it('keeps the previous check time when the provider rejects the fare requests', async () => {
		const request = vi.fn(() => vi.stubGlobal('__dbOfferResult', { status: 403, body: 'OPS_BLOCKED' }))
		vi.stubGlobal('_dbOfferRequest', request)
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

		try {
			await expect(checkPrices()).resolves.toMatchObject({ watches: 1, alerts: 0, failed: true })
			expect(load()[0].lastCheckedAt).toBeNull()
			expect(scheduleNotifications).not.toHaveBeenCalled()
		} finally {
			warn.mockRestore()
		}
	})
})

describe('merging journeys between the app and the runner', () => {
	it('keeps an arrival the RUNNER captured when the app saves an older copy', () => {
		seedJourneys([journeyOf({
			legs: [journeyLeg({ actualArrival: '2026-08-12T13:13:00+02:00' })],
			lastCheckedAt: 500,
		})])
		saveJourneys([journeyOf()])
		expect(loadJourneys()[0].legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
	})

	it('keeps an arrival the APP captured when the runner has not seen one', () => {
		// The regression: preferring the runner's copy reverted a freshly-captured
		// arrival back to "unobserved" the moment it round-tripped, which defeated
		// the iOS fallback exactly where it was needed.
		seedJourneys([journeyOf()])
		saveJourneys([journeyOf({
			legs: [journeyLeg({ actualArrival: '2026-08-12T13:13:00+02:00' })],
			lastCheckedAt: 900,
		})])
		expect(loadJourneys()[0].legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
	})

	it('never lets a non-observation overwrite an observation', () => {
		seedJourneys([journeyOf({ legs: [journeyLeg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })])
		saveJourneys([journeyOf({ legs: [journeyLeg({ actualArrival: null })] })])
		expect(loadJourneys()[0].legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
	})

	it('keeps a cancellation whichever side saw it', () => {
		seedJourneys([journeyOf({ legs: [journeyLeg({ cancelled: true })] })])
		saveJourneys([journeyOf()])
		expect(loadJourneys()[0].legs[0].cancelled).toBe(true)
	})

	it('takes the LATER capture attempt, so the ten-minute floor is not reset', () => {
		seedJourneys([journeyOf({ lastCheckedAt: 900 })])
		saveJourneys([journeyOf({ lastCheckedAt: 500 })])
		expect(loadJourneys()[0].lastCheckedAt).toBe(900)
	})

	it('lets the UI own the fare, which the runner never learns', () => {
		seedJourneys([journeyOf({ farePaidEur: null })])
		saveJourneys([journeyOf({ farePaidEur: 89.9 })])
		expect(loadJourneys()[0].farePaidEur).toBe(89.9)
	})

	it('drops a journey the traveller removed in the app', () => {
		seedJourneys([journeyOf(), journeyOf({ id: 'j2' })])
		saveJourneys([journeyOf()])
		expect(loadJourneys().map(one => one.id)).toEqual(['j1'])
	})

	it('does not let the runner restore the booked train after the traveller took an alternative', () => {
		seedJourneys([journeyOf({
			legs: [journeyLeg({ line: 'ICE 645', actualArrival: '2026-08-12T12:40:00+02:00' })],
			lastCheckedAt: 900,
		})])
		saveJourneys([journeyOf({
			bookedLegs: [journeyLeg({ line: 'ICE 645' })],
			legs: [journeyLeg({
				line: 'ICE 579', departure: '2026-08-12T10:30:00+02:00',
				arrival: '2026-08-12T13:00:00+02:00',
			})],
			routeUpdatedAt: 1_000,
			lastCheckedAt: null,
		})])

		const [saved] = loadJourneys()
		expect(saved.legs[0].line).toBe('ICE 579')
		expect(saved.legs[0].actualArrival).toBeNull()
		expect(saved.lastCheckedAt).toBeNull()
	})
})

describe('claim notifications from the background capture', () => {
	const runningJourney = (delayMinutes: number) => {
		const now = Date.now()
		const departure = new Date(now - 120 * 60_000).toISOString()
		const arrival = new Date(now - 70 * 60_000).toISOString()
		const actualArrival = new Date(new Date(arrival).getTime() + delayMinutes * 60_000).toISOString()
		const before = journeyOf({ legs: [journeyLeg({ departure, arrival })] })
		const after = journeyOf({ legs: [journeyLeg({ departure, arrival, actualArrival })], lastCheckedAt: now })
		return { before, after }
	}

	it('notifies once at 60 minutes even when there is no watch or known fare', async () => {
		const { before, after } = runningJourney(60)
		seedJourneys([before])
		captureJourneyMock.mockResolvedValue(after)

		await checkPrices()
		expect(scheduleNotifications).toHaveBeenCalledOnce()
		expect(scheduleNotifications.mock.calls[0][0]).toEqual([
			expect.objectContaining({
				title: expect.stringContaining('Fahrgastrechte pr\u00fcfen'),
				// Hours once the delay passes one (tester request, 2026-08-20).
				body: expect.stringContaining('1 h Versp\u00e4tung'),
				scheduleAt: expect.any(Date),
			}),
		])

		await checkPrices()
		expect(scheduleNotifications).toHaveBeenCalledOnce()
	})

	it('reports a captured delay under the statutory hour as a fact, once', async () => {
		const { before, after } = runningJourney(59)
		seedJourneys([before])
		captureJourneyMock.mockResolvedValue(after)

		await checkPrices()
		expect(scheduleNotifications).toHaveBeenCalledOnce()
		expect(scheduleNotifications.mock.calls[0][0]).toEqual([
			expect.objectContaining({
				title: 'Ankunft erfasst: +59 min',
				body: expect.stringContaining('kein Anspruch nach Fahrgastrechten'),
			}),
		])

		await checkPrices()
		expect(scheduleNotifications).toHaveBeenCalledOnce()
	})

	it('stays silent under five minutes of captured delay', async () => {
		const { before, after } = runningJourney(4)
		seedJourneys([before])
		captureJourneyMock.mockResolvedValue(after)

		await checkPrices()
		expect(scheduleNotifications).not.toHaveBeenCalled()
	})
})
