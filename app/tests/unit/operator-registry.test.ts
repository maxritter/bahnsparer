import { describe, expect, it, vi } from 'vitest'
import {
	activeOperators, allTrips, blockedOperators, blockedReason, cheapestPerProvider, createOperators,
	connectionMatchesHiddenOperator, filterHiddenOperatorIntervals, OPERATOR_SETTINGS_CATALOG,
	scanOperatorDays, type OperatorQuery,
} from '../../src/lib/operator-registry.js'
import { cheapestUnderFilters } from '../../src/lib/filters.js'
import { cacheDays, cheapestTrip, type OperatorProvider, type OperatorTrip } from '../../src/lib/operators.js'
import { FLIX_ID } from '../../src/lib/operator-flix.js'
import { GOVOLTA_ID } from '../../src/lib/operator-govolta.js'
import { LEO_ID } from '../../src/lib/operator-leo.js'
import { NIGHTJET_ID } from '../../src/lib/operator-nightjet.js'
import { REGIOJET_ID } from '../../src/lib/operator-regiojet.js'
import { CD_OPERATOR_ID } from '../../src/lib/operator-cd.js'
import { EUROPEAN_SLEEPER_OPERATOR_ID } from '../../src/lib/operator-european-sleeper.js'
import { MAV_OPERATOR_ID } from '../../src/lib/operator-mav.js'
import { PKP_OPERATOR_ID } from '../../src/lib/operator-pkp.js'
import { SNALLTAGET_OPERATOR_ID } from '../../src/lib/operator-snalltaget.js'
import { WESTBAHN_ID } from '../../src/lib/operator-westbahn.js'
import {
	ALL_PRODUCTS, defaultFareOptions, LONG_DISTANCE_PRODUCTS, noFilters, REGIONAL_PRODUCTS,
} from '../../src/lib/types.js'
import { withOperatorFares } from '../../src/App-search.js'
import { operatorDirectionsOf } from '../../src/App-search-operators.js'
import { visibleOperatorFares } from '../../src/App-search-state.js'
import { makeLeg, makeOperatorTrip } from '../support/factories.js'
import type {
	Connection, FareInterval, FareOptions, Leg, Station, Transport,
} from '../../src/lib/types.js'

const station = (name: string, lat?: number, lon?: number): Station =>
	({ id: `id-${name}`, extId: name, name, ...(lat !== undefined ? { lat, lon } : {}) })

const BERLIN = station('Berlin Hbf', 52.5256, 13.3695)
const KOELN = station('Koeln Hbf', 50.9431, 6.9587)

/** The registry question for Berlin -> Koeln, the route the provider fixtures serve. */
const onRoute = (
	providers: OperatorProvider[],
	options: FareOptions = defaultFareOptions(),
	extra: Pick<OperatorQuery, 'hidden' | 'surface'> = {},
): OperatorQuery => ({ providers, origin: BERLIN, destination: KOELN, options, ...extra })

const trip = (over: Partial<OperatorTrip> = {}): OperatorTrip => makeOperatorTrip({
	providerId: 'a',
	operator: 'Alpha Rail',
	departure: '2026-08-20T08:00:00+02:00',
	arrival: '2026-08-20T13:00:00+02:00',
	durationMs: 5 * 3600_000,
	arrivalStation: 'Koeln Hbf',
	...over,
})

/**
 * A provider built to order.
 *
 * These tests are deliberately written against TWO made-up providers rather
 * than against Flix. The registry's whole job is to be indifferent to which
 * operators exist, and a suite that only ever exercises one cannot show that.
 */
const provider = (id: string, over: Partial<OperatorProvider> = {}): OperatorProvider => ({
	id,
	name: id,
	serves: (origin: Station) => (origin.name.startsWith('Berlin') ? { providerId: id } : null),
	blocks: () => null,
	day: vi.fn(async () => [trip({ providerId: id, operator: id })]),
	bookingLink: () => ({ href: `https://${id}.invalid/book`, precision: 'route-day' }),
	...over,
})

const dbLeg = (line: string, operator: string | null): Leg => makeLeg({
	line,
	product: line.startsWith('FLX') ? 'EC_IC' : 'ICE',
	category: line.split(' ')[0],
	number: line.split(' ')[1] ?? null,
	to: 'Koeln Hbf',
	toExtId: '8000207',
	departure: '2026-08-20T08:00:00+02:00',
	arrival: '2026-08-20T13:00:00+02:00',
	operator,
})

const dbConnection = (price: number, line: string, operator: string | null): Connection => ({
	departure: '2026-08-20T08:00:00+02:00',
	arrival: '2026-08-20T13:00:00+02:00',
	durationMs: 5 * 3600_000,
	changes: 0,
	price,
	legs: [dbLeg(line, operator)],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
})

const dbInterval = (connections: Connection[]): FareInterval => ({
	from: '2026-08-20T00:00:00+02:00',
	to: '2026-08-21T00:00:00+02:00',
	price: Math.min(...connections.map(connection => connection.price as number)),
	isBest: true,
	partial: false,
	connections,
})

describe('activeOperators', () => {
	it('keeps every provider that serves the route', () => {
		const active = activeOperators(onRoute([provider('a'), provider('b')]))
		expect(active.map(entry => entry.provider.id)).toEqual(['a', 'b'])
	})

	it('drops a provider that does not run this route, without asking it anything', () => {
		const b = provider('b', { serves: () => null })
		const active = activeOperators(onRoute([provider('a'), b]))

		expect(active.map(entry => entry.provider.id)).toEqual(['a'])
		expect(b.day).not.toHaveBeenCalled()
	})

	it('drops a provider that cannot price this party', () => {
		const b = provider('b', { blocks: () => 'party' })
		const active = activeOperators(onRoute([provider('a'), b]))

		expect(active.map(entry => entry.provider.id)).toEqual(['a'])
	})

	it('is empty when the registry is', () => {
		expect(activeOperators(onRoute([]))).toEqual([])
	})

	it('keeps expensive discovery on the opened day until calendar and background are enabled', () => {
		const openedDayOnly = provider('foreign', {
			role: 'journey-seller',
			surfaces: { dayList: true, calendar: false, background: false },
		})
		expect(activeOperators(onRoute([openedDayOnly], defaultFareOptions(), { surface: 'dayList' }))).toHaveLength(1)
		expect(activeOperators(onRoute([openedDayOnly], defaultFareOptions(), { surface: 'calendar' }))).toEqual([])
		expect(activeOperators(onRoute([openedDayOnly], defaultFareOptions(), { surface: 'background' }))).toEqual([])
	})
})

describe('blockedReason', () => {
	it('names only the providers that cannot price the selection', () => {
		const providers = [
			provider('supports'),
			provider('family-missing', { blocks: () => 'party' }),
		]
		expect(blockedOperators(onRoute(providers))).toEqual([{
			providerId: 'family-missing', name: 'family-missing', blocker: 'party', reason: null,
		}])
	})

	it('is null while at least one provider can answer', () => {
		const providers = [provider('a'), provider('b', { blocks: () => 'party' })]
		expect(blockedReason(onRoute(providers))).toBeNull()
	})

	it('reports the blocker when everyone who serves the route is blocked', () => {
		const providers = [provider('a', { blocks: () => 'first-class' })]
		expect(blockedReason(onRoute(providers))).toBe('first-class')
	})

	it('says nothing when nobody serves the route at all', () => {
		// Otherwise the UI would offer a fix - "we only compare adults" - for a
		// route where changing the party changes nothing.
		const providers = [provider('a', { serves: () => null, blocks: () => 'party' })]
		expect(blockedReason(onRoute(providers))).toBeNull()
	})
})

describe('cheapestPerProvider', () => {
	const options: FareOptions = defaultFareOptions()

	it('returns one trip per provider, each their own cheapest', async () => {
		const a = provider('a', { day: vi.fn(async () => [trip({ price: 40 }), trip({ price: 22 })]) })
		const b = provider('b', { day: vi.fn(async () => [trip({ price: 31 })]) })
		const active = activeOperators(onRoute([a, b], options))

		const trips = await cheapestPerProvider(active, '2026-08-20', options)
		expect(trips.map(item => item.price).sort()).toEqual([22, 31])
	})

	it('uses the read-only price lane for calendar and background scans', async () => {
		const day = vi.fn(async () => [trip({ price: 40, booking: {
			href: 'bahnsparer-seller://foreground', precision: 'fare',
		} })])
		const scanDay = vi.fn(async () => [trip({ price: 22 })])
		const one = provider('a', { day, scanDay })
		const active = activeOperators(onRoute([one], options))

		const calendar = await cheapestPerProvider(active, '2026-08-20', options, 'calendar')
		const background = await cheapestPerProvider(active, '2026-08-20', options, 'background')
		expect(calendar).toEqual([expect.objectContaining({ price: 22 })])
		expect(background).toEqual([expect.objectContaining({ price: 22 })])
		expect(calendar[0]?.booking).toBeUndefined()
		expect(background[0]?.booking).toBeUndefined()
		expect(scanDay).toHaveBeenCalledTimes(2)
		expect(day).not.toHaveBeenCalled()
	})

	it('lets the others answer when one provider fails', async () => {
		const a = provider('a', { day: vi.fn(async () => { throw new Error('down') }) })
		const b = provider('b', { day: vi.fn(async () => [trip({ price: 19 })]) })
		const active = activeOperators(onRoute([a, b], options))

		const trips = await cheapestPerProvider(active, '2026-08-20', options)
		expect(trips.map(item => item.price)).toEqual([19])
	})

	it('returns nothing when a provider has no train that day', async () => {
		const a = provider('a', { day: vi.fn(async () => []) })
		const active = activeOperators(onRoute([a], options))

		expect(await cheapestPerProvider(active, '2026-08-20', options)).toEqual([])
	})

	it('keeps an all-failed day unknown instead of calling it no service', async () => {
		const a = provider('a', { day: vi.fn(async () => { throw new Error('network') }) })
		const active = activeOperators(onRoute([a], options))

		await expect(cheapestPerProvider(active, '2026-08-20', options)).rejects.toThrow('network')
	})
})

describe('allTrips', () => {
	it('merges every provider into one list, cheapest first', async () => {
		const a = provider('a', { day: vi.fn(async () => [trip({ providerId: 'a', price: 40 })]) })
		const b = provider('b', { day: vi.fn(async () => [trip({ providerId: 'b', price: 12 })]) })
		const active = activeOperators(onRoute([a, b]))

		const trips = await allTrips(active, '2026-08-20', defaultFareOptions())
		// One list, not one list per operator - the traveller chooses once.
		expect(trips.map(item => [item.providerId, item.price])).toEqual([['b', 12], ['a', 40]])
	})

	it('breaks a price tie on the shorter journey', async () => {
		const a = provider('a', {
			day: vi.fn(async () => [
				trip({ providerId: 'a', price: 20, durationMs: 9 * 3600_000, operator: 'slow' }),
				trip({ providerId: 'a', price: 20, durationMs: 4 * 3600_000, operator: 'quick' }),
			]),
		})
		const active = activeOperators(onRoute([a]))

		const trips = await allTrips(active, '2026-08-20', defaultFareOptions())
		expect(trips[0].operator).toBe('quick')
	})
})

describe('scanOperatorDays', () => {
	it('finds a provider-only day without requiring a DB fare', async () => {
		const failed = provider('failed', {
			scanPolicy: { concurrency: 1, spacingMs: 0 },
			scanDay: vi.fn(async (_route, day) => {
				if (day === '2026-08-20') throw new Error('down')
				return []
			}),
		})
		const available = provider('available', {
			scanPolicy: { concurrency: 1, spacingMs: 0 },
			scanDay: vi.fn(async () => [trip({ providerId: 'available', price: 17 })]),
		})
		const active = activeOperators(onRoute([failed, available], defaultFareOptions(), { surface: 'calendar' }))
		const onDay = vi.fn()
		const onFailure = vi.fn()

		const days = await scanOperatorDays(
			active, ['2026-08-20', '2026-08-21'], defaultFareOptions(), { onDay, onFailure },
		)

		expect(days['2026-08-20']).toMatchObject({ providerId: 'available', price: 17 })
		expect(days['2026-08-21']).toMatchObject({ providerId: 'available', price: 17 })
		expect(onFailure.mock.calls).toEqual([['2026-08-20', 'failed']])
		expect(onDay).toHaveBeenCalledWith(
			'2026-08-20', expect.objectContaining({ providerId: 'available', price: 17 }),
		)
		expect(failed.day).not.toHaveBeenCalled()
		expect(available.day).not.toHaveBeenCalled()
	})

	it.each(['success', 'failure'] as const)('ignores an in-flight provider %s after cancellation', async outcome => {
		const signal = { aborted: false }
		const pending = provider('pending', {
			scanPolicy: { concurrency: 1, spacingMs: 0 },
			scanDay: vi.fn(async () => {
				signal.aborted = true
				if (outcome === 'failure') throw new Error('cancelled in flight')
				return [trip({ providerId: 'pending', price: 12 })]
			}),
		})
		const onDay = vi.fn()
		const onFailure = vi.fn()
		const days = await scanOperatorDays(
			activeOperators(onRoute([pending], defaultFareOptions(), { surface: 'calendar' })),
			['2026-08-20', '2026-08-21'], defaultFareOptions(), { signal, onDay, onFailure },
		)
		expect(pending.scanDay).toHaveBeenCalledTimes(1)
		expect(days).toEqual({})
		expect(onDay).not.toHaveBeenCalled()
		expect(onFailure).not.toHaveBeenCalled()
	})
})

/**
 * The direct-only search reaches every provider, not only DB.
 *
 * Reported 2026-09-02 for Coburg -> Berlin Suedkreuz: DB honoured
 * `maxUmstiege: 0`, Flix answered a "DB Regio + FlixTrain" itinerary with one
 * change at 27,98 EUR, and that fare priced every calendar day of a search the
 * traveller had explicitly limited to direct trains. Since the registry is the
 * one place every surface asks, the limit is applied here and not per adapter.
 */
describe('the transfer limit on provider trips', () => {
	const direct = (): OperatorTrip => trip({ id: 'direct', price: 40, changes: 0 })
	const oneChange = (): OperatorTrip => trip({ id: 'one-change', price: 20, changes: 1 })
	const twoChanges = (): OperatorTrip => trip({ id: 'two-changes', price: 10, changes: 2 })
	const directOnly: FareOptions = { ...defaultFareOptions(), maxTransfers: 0 }
	const quick = { concurrency: 1, spacingMs: 0 }
	const activeWith = (trips: OperatorTrip[], options: FareOptions) => activeOperators(
		onRoute([provider('a', { day: vi.fn(async () => trips) })], options),
	)

	it('lists only the departures the search may take', async () => {
		const ids = async (options: FareOptions): Promise<string[]> =>
			(await allTrips(activeWith([oneChange(), direct(), twoChanges()], options), '2026-08-20', options))
				.map(found => found.id)

		expect(await ids(directOnly)).toEqual(['direct'])
		expect(await ids({ ...directOnly, maxTransfers: 1 })).toEqual(['one-change', 'direct'])
		expect(await ids(defaultFareOptions())).toEqual(['two-changes', 'one-change', 'direct'])
	})

	it('never lets a cheaper itinerary with a change price a direct-only day', async () => {
		const active = activeWith([oneChange(), direct(), twoChanges()], directOnly)

		expect((await cheapestPerProvider(active, '2026-08-20', directOnly)).map(found => found.id))
			.toEqual(['direct'])

		const onDay = vi.fn()
		const days = await scanOperatorDays(active, ['2026-08-20'], directOnly, { onDay, defaultPolicy: quick })
		expect(days['2026-08-20']?.id).toBe('direct')
		expect(onDay).toHaveBeenCalledTimes(1)
		expect(onDay).toHaveBeenCalledWith('2026-08-20', expect.objectContaining({ id: 'direct', price: 40 }))
	})

	it('leaves a day without a direct departure unpriced rather than relaxing the limit', async () => {
		const active = activeWith([oneChange(), twoChanges()], directOnly)
		const onDay = vi.fn()

		expect(await allTrips(active, '2026-08-20', directOnly)).toEqual([])
		expect(await cheapestPerProvider(active, '2026-08-20', directOnly)).toEqual([])
		expect(await scanOperatorDays(active, ['2026-08-20'], directOnly, { onDay, defaultPolicy: quick })).toEqual({})
		expect(onDay).not.toHaveBeenCalled()
	})
	it('retains all scanned provider trips per day so local Tag filters can surface a later eligible trip', async () => {
		const early = trip({
			id: 'early', price: 15,
			departure: '2026-08-20T07:00:00+02:00', arrival: '2026-08-20T11:00:00+02:00',
		})
		const late = trip({
			id: 'late', price: 24,
			departure: '2026-08-20T14:00:00+02:00', arrival: '2026-08-20T18:00:00+02:00',
		})
		const active = activeWith([early, late], defaultFareOptions())
		let candidates = { outbound: {}, inbound: {} }
		await scanOperatorDays(active, ['2026-08-20'], defaultFareOptions(), {
			defaultPolicy: quick,
			onDayTrips: (isoDay, trips) => {
				candidates = withOperatorFares('outbound', isoDay, trips)(candidates)
			},
		})
		expect(visibleOperatorFares(candidates, noFilters()).outbound['2026-08-20']?.id).toBe('early')
		expect(
			visibleOperatorFares(candidates, { ...noFilters(), departureAfterMinutes: 12 * 60 }).outbound['2026-08-20']?.id,
		).toBe('late')
	})
})

describe('cheapestTrip', () => {
	it('picks the cheapest, then the shorter of a tie', () => {
		expect(cheapestTrip([])).toBeNull()
		expect(cheapestTrip([trip({ price: 30 }), trip({ price: 12 })])?.price).toBe(12)
		expect(cheapestTrip([
			trip({ price: 20, durationMs: 9 * 3600_000, operator: 'slow' }),
			trip({ price: 20, durationMs: 4 * 3600_000, operator: 'quick' }),
		])?.operator).toBe('quick')
	})
})

describe('the shipped registry', () => {
	const transport: Transport = async () => ({ status: 200, body: '[]' })

	it('ships every measured provider, each on the routes its own shop sells', () => {
		const providers = createOperators(transport)
		expect(providers.map(item => item.id)).toEqual([
			FLIX_ID, WESTBAHN_ID, LEO_ID, REGIOJET_ID, GOVOLTA_ID, NIGHTJET_ID,
			EUROPEAN_SLEEPER_OPERATOR_ID, SNALLTAGET_OPERATOR_ID,
			MAV_OPERATOR_ID, PKP_OPERATOR_ID, CD_OPERATOR_ID,
		])
		expect(providers.map(item => item.id)).toEqual(OPERATOR_SETTINGS_CATALOG.map(item => item.id))
		for (const item of providers) {
			expect(typeof item.serves).toBe('function')
			expect(typeof item.blocks).toBe('function')
			expect(typeof item.day).toBe('function')
			expect(typeof item.bookingLink).toBe('function')
			expect(item.name.length).toBeGreaterThan(0)
		}
	})

	it('keeps European Sleeper available to read-only background scans without a checkout runtime', () => {
		const europeanSleeper = createOperators(transport)
			.find(provider => provider.id === EUROPEAN_SLEEPER_OPERATOR_ID)

		expect(europeanSleeper?.surfaces).toEqual({
			dayList: false, calendar: true, background: true,
		})
		expect(typeof europeanSleeper?.scanDay).toBe('function')
		const mav = createOperators(transport).find(provider => provider.id === MAV_OPERATOR_ID)
		expect(mav?.surfaces).toEqual({ dayList: false, calendar: true, background: true })
		expect(typeof mav?.scanDay).toBe('function')
		const snalltaget = createOperators(transport).find(provider => provider.id === SNALLTAGET_OPERATOR_ID)
		expect(snalltaget?.surfaces).toEqual({ dayList: false, calendar: true, background: true })
	})

	it('answers "not on this route" for free, without touching the network', () => {
		const calls: string[] = []
		const spy: Transport = async request => { calls.push(request.url); return { status: 200, body: '[]' } }
		const providers = createOperators(spy)
		// Muenchen carries has_train_station false, so it is absent from the
		// shipped city list entirely.
		const muenchen = station('Muenchen Hbf', 48.1402, 11.5583)

		expect(activeOperators({ ...onRoute(providers), destination: muenchen })).toEqual([])
		expect(calls).toEqual([])
	})

	it('enables RegioJet directly and session-bound providers only with their checkout runtime', () => {
		const exact = async () => null
		const providers = createOperators(transport, {
			europeanSleeperBooking: exact,
			snalltagetBooking: exact,
			mavBooking: exact,
		})
		expect(providers.filter(provider => provider.surfaces?.dayList).map(provider => provider.id))
			.toEqual([REGIOJET_ID, NIGHTJET_ID, EUROPEAN_SLEEPER_OPERATOR_ID, SNALLTAGET_OPERATOR_ID, MAV_OPERATOR_ID])
	})

	it('respects options.products and deutschlandTicketOnly across every competing operator', async () => {
		const exact = async () => null
		const providers = createOperators(transport, {
			europeanSleeperBooking: exact,
			snalltagetBooking: exact,
			mavBooking: exact,
			pkpBooking: exact,
			cdFareEvidence: async () => null,
			cdBooking: exact,
		})
		const allServing = providers.map(item => ({
			...item,
			serves: () => ({ providerId: item.id }),
			blocks: () => null,
		}))

		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: ['ICE'] }))).toEqual([])
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: [] }))).toEqual([])
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: [...REGIONAL_PRODUCTS] }))).toEqual([])
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), deutschlandTicketOnly: true }))).toEqual([])
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: [...ALL_PRODUCTS] })).map(entry => entry.provider.id))
			.toEqual(providers.map(item => item.id))
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: [...LONG_DISTANCE_PRODUCTS] })).map(entry => entry.provider.id))
			.toEqual(providers.map(item => item.id))
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: ['IR'] })).map(entry => entry.provider.id))
			.toEqual([
				FLIX_ID, NIGHTJET_ID, EUROPEAN_SLEEPER_OPERATOR_ID, SNALLTAGET_OPERATOR_ID,
				MAV_OPERATOR_ID, PKP_OPERATOR_ID, CD_OPERATOR_ID,
			])
		expect(activeOperators(onRoute(allServing, { ...defaultFareOptions(), products: ['EC_IC'] })).map(entry => entry.provider.id))
			.not.toContain(FLIX_ID)

		const mixedFlixProvider = provider(FLIX_ID, {
			products: ['IR'],
			day: vi.fn(async () => [
				trip({ providerId: FLIX_ID, price: 27.98, id: 'kombi', operator: 'DB Regio + FlixTrain', changes: 1, products: ['IR', 'REGIONAL'] }),
				trip({ providerId: FLIX_ID, price: 34.99, id: 'direct', operator: 'FlixTrain', changes: 0, products: ['IR'] }),
			]),
		})
		const mixedActive = activeOperators(onRoute([mixedFlixProvider], { ...defaultFareOptions(), products: [...LONG_DISTANCE_PRODUCTS] }))
		expect((await allTrips(mixedActive, '2026-08-20', { ...defaultFareOptions(), products: [...LONG_DISTANCE_PRODUCTS] })).map(t => t.id))
			.toEqual(['direct'])
		expect((await allTrips(mixedActive, '2026-08-20', defaultFareOptions())).map(t => t.id))
			.toEqual(['kombi', 'direct'])

		const blocked = allServing.map(item => ({ ...item, blocks: () => 'party' as const }))
		expect(blockedOperators(onRoute(blocked, { ...defaultFareOptions(), products: ['ICE'] }))).toEqual([])
		expect(blockedOperators(onRoute(blocked, { ...defaultFareOptions(), products: [...REGIONAL_PRODUCTS] }))).toEqual([])
		expect(blockedOperators(onRoute(blocked, { ...defaultFareOptions(), deutschlandTicketOnly: true }))).toEqual([])
		expect(blockedReason(onRoute(blocked, { ...defaultFareOptions(), products: ['ICE'] }))).toBeNull()

		const flix = provider(FLIX_ID)
		const activeFlix = activeOperators(onRoute([flix], defaultFareOptions()))
		expect(activeFlix).toHaveLength(1)
		expect(await allTrips(activeFlix, '2026-08-20', { ...defaultFareOptions(), products: ['ICE'] })).toEqual([])
		expect(await cheapestPerProvider(activeFlix, '2026-08-20', { ...defaultFareOptions(), products: [...REGIONAL_PRODUCTS] })).toEqual([])
		expect(await scanOperatorDays(activeFlix, ['2026-08-20'], { ...defaultFareOptions(), deutschlandTicketOnly: true })).toEqual({})
		expect(flix.day).not.toHaveBeenCalled()

		const context = {
			operators: [flix],
			search: { filters: noFilters() },
		} as Parameters<typeof operatorDirectionsOf>[2]
		const leg = { key: 'outbound' as const, from: BERLIN, to: KOELN, cells: [] }
		expect(operatorDirectionsOf([leg], defaultFareOptions(), context)).toHaveLength(1)
		expect(operatorDirectionsOf([leg], { ...defaultFareOptions(), deutschlandTicketOnly: true }, context)).toEqual([])
		expect(operatorDirectionsOf([leg], { ...defaultFareOptions(), products: ['ICE'] }, context)).toEqual([])
		expect(operatorDirectionsOf([leg], { ...defaultFareOptions(), products: [...REGIONAL_PRODUCTS] }, context)).toEqual([])
	})
})

/**
 * The per-provider switch.
 *
 * Applied inside `activeOperators` rather than at each surface, so this one
 * suite covers the calendar markers, the day list, the summary check and the
 * background run at once - which is also the only way "off" can mean the same
 * thing in all four.
 */
describe('switching a provider off', () => {
	const options = defaultFareOptions()

	it('removes exactly that provider and leaves the others', () => {
		const active = activeOperators(onRoute([provider('a'), provider('b')], options, { hidden: ['a'] }))
		expect(active.map(entry => entry.provider.id)).toEqual(['b'])
	})

	it('leaves nothing active when every provider is switched off', () => {
		const active = activeOperators(onRoute([provider('a'), provider('b')], options, { hidden: ['a', 'b'] }))
		expect(active).toEqual([])
	})

	it('never asks a switched-off provider anything', async () => {
		const a = provider('a')
		const active = activeOperators(onRoute([a], options, { hidden: ['a'] }))
		await cheapestPerProvider(active, '2026-08-20', options)

		expect(a.day).not.toHaveBeenCalled()
	})

	it('stays silent about a switched-off provider rather than explaining it', () => {
		// The traveller turned it off; telling them "we only compare adults"
		// offers a fix for something they already decided.
		const providers = [provider('a', { blocks: () => 'party' })]
		expect(blockedReason(onRoute(providers, options, { hidden: ['a'] }))).toBeNull()
		expect(blockedReason(onRoute(providers, options, { hidden: [] }))).toBe('party')
	})

	it('shows a provider that is not on the hidden list, including a new one', () => {
		// Stored as what is HIDDEN, so a provider shipped later is visible
		// without migrating anybody's saved filter.
		const active = activeOperators(onRoute([provider('a'), provider('brand-new')], options, { hidden: ['a'] }))
		expect(active.map(entry => entry.provider.id)).toEqual(['brand-new'])
	})
})

describe('DB-listed trains from a switched-off provider', () => {
	const flix = provider('flixtrain', {
		matchesLeg: leg => /(^|\b)flx(?:train)?\b/i.test(leg.line) || /flix/i.test(leg.operator ?? ''),
	})

	it('uses the provider matcher instead of hardcoding a Flix train name', () => {
		const byLine = dbConnection(9.99, 'FLX 20', null)
		const byOperator = dbConnection(12.99, 'IC 2020', 'FlixTrain GmbH')
		const db = dbConnection(39.99, 'ICE 1001', 'DB Fernverkehr AG')

		expect(connectionMatchesHiddenOperator(byLine, [flix], ['flixtrain'])).toBe(true)
		expect(connectionMatchesHiddenOperator(byOperator, [flix], ['flixtrain'])).toBe(true)
		expect(connectionMatchesHiddenOperator(db, [flix], ['flixtrain'])).toBe(false)
	})

	it('cannot set the calendar headline while an allowed DB train remains', () => {
		const intervals = filterHiddenOperatorIntervals([
			dbInterval([
				dbConnection(9.99, 'FLX 20', 'FlixTrain GmbH'),
				dbConnection(39.99, 'ICE 1001', 'DB Fernverkehr AG'),
			]),
		], [flix], ['flixtrain'])

		expect(intervals[0].connections.map(connection => connection.legs[0].line)).toEqual(['ICE 1001'])
		expect(intervals[0].price).toBe(39.99)
		expect(cheapestUnderFilters(intervals, noFilters())?.price).toBe(39.99)
	})

	it('leaves no calendar price when every returned train belongs to it', () => {
		const intervals = filterHiddenOperatorIntervals([
			dbInterval([dbConnection(9.99, 'FLX 20', 'FlixTrain GmbH')]),
		], [flix], ['flixtrain'])

		expect(intervals[0].connections).toEqual([])
		expect(intervals[0].price).toBeNull()
		expect(cheapestUnderFilters(intervals, noFilters())).toBeNull()
	})
})

/**
 * One day, one request.
 *
 * The calendar pass prices every day to place its markers and the day list then
 * wants the day the traveller opened. Measured before this existed: 20 requests
 * on a 14-day search, each 1.7-4.7 s, with the duplicate queued behind the pass
 * - which is why the competing rows arrived long after the DB ones.
 */
describe('cacheDays', () => {
	const options = defaultFareOptions()
	const route = { providerId: 'a' }

	it('serves a second ask for the same day from memory', async () => {
		const inner = provider('a')
		const cached = cacheDays(inner)

		await cached.day(route, '2026-08-20', options)
		await cached.day(route, '2026-08-20', options)

		expect(inner.day).toHaveBeenCalledTimes(1)
	})

	it('never reuses a scan result as a foreground checkout result', async () => {
		const scanDay = vi.fn(async () => [trip({ price: 12 })])
		const inner = provider('a', { scanDay })
		const cached = cacheDays(inner)

		await cached.scanDay!(route, '2026-08-20', options)
		await cached.day(route, '2026-08-20', options)

		expect(scanDay).toHaveBeenCalledTimes(1)
		expect(inner.day).toHaveBeenCalledTimes(1)
	})

	it('joins a request already in flight instead of starting a second', async () => {
		let release: (v: OperatorTrip[]) => void = () => {}
		const inner = provider('a', { day: vi.fn(() => new Promise<OperatorTrip[]>(r => { release = r })) })
		const cached = cacheDays(inner)

		// The pass asks, then the traveller opens the same day mid-flight.
		const first = cached.day(route, '2026-08-20', options)
		const second = cached.day(route, '2026-08-20', options)
		release([trip({ price: 12 })])

		expect(await first).toEqual(await second)
		expect(inner.day).toHaveBeenCalledTimes(1)
	})

	it('keeps different days, parties and classes apart', async () => {
		const inner = provider('a')
		const cached = cacheDays(inner)

		await cached.day(route, '2026-08-20', options)
		await cached.day(route, '2026-08-21', options)
		await cached.day(route, '2026-08-20', { ...options, firstClass: true })
		await cached.day(route, '2026-08-20', {
			...options,
			travellers: [...options.travellers, { type: 'ERWACHSENER', bahncard: null }],
		})

		// A cache that ignored any of these would quote one party's fare to
		// another, which is the failure the whole comparison exists to avoid.
		expect(inner.day).toHaveBeenCalledTimes(4)
	})

	it('refreshes a settled fare and keeps the new empty day', async () => {
		const day = vi.fn<OperatorProvider['day']>()
			.mockResolvedValueOnce([trip({ price: 12 })]).mockResolvedValueOnce([])
		const cached = cacheDays(provider('a', { day }))
		await expect(cached.day(route, '2026-08-20', options)).resolves.toHaveLength(1)
		await expect(cached.refreshDay!(route, '2026-08-20', options)).resolves.toEqual([])
		await expect(cached.day(route, '2026-08-20', options)).resolves.toEqual([])
		expect(day).toHaveBeenCalledTimes(2)
	})

	it('does not let the stale in-flight result overwrite a fresh day', async () => {
		let releaseStale: (trips: OperatorTrip[]) => void = () => {}
		const day = vi.fn<OperatorProvider['day']>()
			.mockImplementationOnce(() => new Promise(resolve => { releaseStale = resolve }))
			.mockResolvedValueOnce([trip({ price: 33 })])
		const cached = cacheDays(provider('a', { day }))
		const stale = cached.day(route, '2026-08-20', options)
		const fresh = cached.refreshDay!(route, '2026-08-20', options)
		const follower = cached.day(route, '2026-08-20', options)
		await expect(fresh).resolves.toEqual([trip({ price: 33 })])
		await expect(follower).resolves.toEqual([trip({ price: 33 })])
		releaseStale([trip({ price: 12 })])
		await stale
		await expect(cached.day(route, '2026-08-20', options)).resolves.toEqual([trip({ price: 33 })])
		expect(day).toHaveBeenCalledTimes(2)
	})

	it('asks again once the entry has expired', async () => {
		const inner = provider('a')
		const cached = cacheDays(inner, 0)

		await cached.day(route, '2026-08-20', options)
		await cached.day(route, '2026-08-20', options)

		expect(inner.day).toHaveBeenCalledTimes(2)
	})

	it('does not cache a failure, so a transient error is retried', async () => {
		let calls = 0
		const inner = provider('a', {
			day: vi.fn(async () => {
				calls++
				if (calls === 1) throw new Error('network')
				return [trip({ price: 9 })]
			}),
		})
		const cached = cacheDays(inner)

		await expect(cached.day(route, '2026-08-20', options)).rejects.toThrow()
		expect((await cached.day(route, '2026-08-20', options))[0].price).toBe(9)
	})
})
