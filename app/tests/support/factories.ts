/**
 * Typed fixture factories shared by the app tests.
 *
 * Each factory returns a complete, valid object with neutral defaults and
 * accepts a partial override, so a field added to a source type is defaulted
 * here once instead of breaking every hand-built fixture. Defaults describe a
 * plain second-class ICE trip Berlin Hbf -> Hamburg Hbf on 2026-08-20 for one
 * adult without discounts; override whatever a test is actually about.
 *
 * Stub builders (`makeDbApi`, `makeVendoApi`, `makeEcbRateProvider`,
 * `makeOperatorProvider`) return typed `vi.fn()` mocks that REJECT with
 * "... is not stubbed", so a test that reaches an unplanned request fails
 * loudly instead of reading an empty answer as "no trains".
 */
import { expect, vi, type Mock } from 'vitest'
import type { DbApi } from '../../src/lib/db-api.js'
import type { BoardRow, VendoApi } from '../../src/lib/db-vendo.js'
import type { FlixTrip } from '../../src/lib/flix-api.js'
import type { OperatorProvider, OperatorTrip } from '../../src/lib/operators.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import type { EcbRateProvider } from '../../src/lib/seller-fx.js'
import type { FareAlert } from '../../src/lib/watch-check-alert.js'
import {
	defaultFareOptions, noFilters,
	type CalendarCell, type Connection, type DayFares, type FareFilters, type FareInterval,
	type FareOffer, type FareOptions, type Leg, type Station,
} from '../../src/lib/types.js'

/** Default travel day and times shared by every time-bearing factory. */
export const FIXTURE_DAY = '2026-08-20'
export const FIXTURE_DEPARTURE = '2026-08-20T06:00:00Z'
export const FIXTURE_ARRIVAL = '2026-08-20T10:00:00Z'
const FIXTURE_DURATION_MS = 4 * 3600_000

const notStubbed = (name: string) => async (): Promise<never> => {
	throw new Error(`${name} is not stubbed`)
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * Asserts that `value` is neither undefined nor null and returns it narrowed.
 * Use it instead of a non-null assertion: a missing value fails the test with
 * `label` rather than a TypeError further down.
 */
export const required = <T>(value: T, label = 'value'): NonNullable<T> => {
	expect(value, `${label} is undefined`).not.toBeUndefined()
	expect(value, `${label} is null`).not.toBeNull()
	if (value === undefined || value === null) {
		throw new Error(`${label} is missing`)
	}
	return value
}

/**
 * The typed arguments of one recorded call; `index` may be negative to count
 * from the last call. Fails the test when that call did not happen.
 */
export const mockCall = <Args>(
	fn: { mock: { calls: Args[] } },
	index = 0,
): NonNullable<Args> => required(fn.mock.calls.at(index), `mock call ${index}`)

// ---------------------------------------------------------------------------
// Search inputs
// ---------------------------------------------------------------------------

/** Default: Berlin Hbf (EVA 8011160). */
export const makeStation = (over: Partial<Station> = {}): Station => ({
	id: 'A=1@O=Berlin Hbf@L=8011160@',
	extId: '8011160',
	name: 'Berlin Hbf',
	...over,
})

/** Default: `defaultFareOptions()` - one adult, second class, all products. */
export const makeFareOptions = (over: Partial<FareOptions> = {}): FareOptions => ({
	...defaultFareOptions(),
	...over,
})

/** Default: `noFilters()` - every limit null, every toggle off. */
export const makeFareFilters = (over: Partial<FareFilters> = {}): FareFilters => ({
	...noFilters(),
	...over,
})

// ---------------------------------------------------------------------------
// DB journeys and fares
// ---------------------------------------------------------------------------

/**
 * Default: ICE 1 Berlin Hbf -> Hamburg Hbf with German EVA ids (a
 * Deutschlandticket check only confirms journeys that stay in Germany), no UIC
 * codes, platforms, realtime, occupancy or operator, not cancelled.
 */
export const makeLeg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 1',
	product: 'ICE',
	category: 'ICE',
	number: '1',
	from: 'Berlin Hbf',
	to: 'Hamburg Hbf',
	fromExtId: '8011160',
	toExtId: '8002549',
	fromUic: null,
	toUic: null,
	departure: FIXTURE_DEPARTURE,
	arrival: FIXTURE_ARRIVAL,
	fromPlatform: null,
	toPlatform: null,
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: false,
	direction: null,
	amenities: [],
	occupancy: null,
	cancelled: false,
	...over,
})

/**
 * Default: one direct `makeLeg()` journey at 40 EUR with a complete price,
 * refresh token `ctx-1`, no stopovers, realtime, disruption, notices or
 * `runsOn` text. Optional fields stay absent unless overridden.
 */
export const makeConnection = (over: Partial<Connection> = {}): Connection => ({
	departure: FIXTURE_DEPARTURE,
	arrival: FIXTURE_ARRIVAL,
	durationMs: FIXTURE_DURATION_MS,
	changes: 0,
	price: 40,
	refreshToken: 'ctx-1',
	legs: [makeLeg()],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
	...over,
})

/** Default: the 00:00-07:00 interval, unpriced, not best, not partial, no connections. */
export const makeFareInterval = (over: Partial<FareInterval> = {}): FareInterval => ({
	from: `${FIXTURE_DAY}T00:00:00`,
	to: `${FIXTURE_DAY}T07:00:00`,
	price: null,
	isBest: false,
	partial: false,
	connections: [],
	...over,
})

/** Default: an answered day with no intervals, no DB messages and no timetable end. */
export const makeDayFares = (over: Partial<DayFares> = {}): DayFares => ({
	isoDay: FIXTURE_DAY,
	intervals: [],
	messages: [],
	lastBookableDay: null,
	...over,
})

/** Default: a bookable, unrequested day (no price, no intervals). */
export const makeCalendarCell = (over: Partial<CalendarCell> = {}): CalendarCell => ({
	isoDay: FIXTURE_DAY,
	past: false,
	...over,
})

/**
 * Default: a complete second-class "Sparpreis" at 40 EUR without conditions,
 * BahnCard saving, upgrade requirement or BahnCard product flag.
 */
export const makeFareOffer = (over: Partial<FareOffer> = {}): FareOffer => ({
	name: 'Sparpreis',
	firstClass: false,
	price: 40,
	conditions: [],
	partial: false,
	requiresSecondClassTicket: false,
	bahncardSaving: null,
	isBahnCardOffer: false,
	...over,
})

/** Default: on-time ICE 1 towards Hamburg Hbf, no platform, notes or carriage order. */
export const makeBoardRow = (over: Partial<BoardRow> = {}): BoardRow => ({
	zuglaufId: null,
	line: 'ICE 1',
	towards: 'Hamburg Hbf',
	platform: null,
	platformActual: null,
	time: FIXTURE_DEPARTURE,
	timeActual: null,
	delayMinutes: null,
	cancelled: false,
	notes: [],
	hasCoachSequence: false,
	...over,
})

// ---------------------------------------------------------------------------
// Other operators and sellers
// ---------------------------------------------------------------------------

/**
 * Default: a direct 30 EUR trip `trip-1` from provider `test-provider`
 * (operator `Test Operator`), Berlin Hbf -> Hamburg Hbf, without provider stop
 * ids (so `bookingLink` would open the whole day), class name or booking.
 */
export const makeOperatorTrip = (over: Partial<OperatorTrip> = {}): OperatorTrip => ({
	id: 'trip-1',
	providerId: 'test-provider',
	operator: 'Test Operator',
	departure: FIXTURE_DEPARTURE,
	arrival: FIXTURE_ARRIVAL,
	durationMs: FIXTURE_DURATION_MS,
	price: 30,
	changes: 0,
	departureStation: 'Berlin Hbf',
	arrivalStation: 'Hamburg Hbf',
	departureStopId: '',
	arrivalStopId: '',
	...over,
})

/** Default: direct FlixTrain trip `flix-1` at 30 EUR with no booking fee and no stop ids. */
export const makeFlixTrip = (over: Partial<FlixTrip> = {}): FlixTrip => ({
	id: 'flix-1',
	departure: FIXTURE_DEPARTURE,
	arrival: FIXTURE_ARRIVAL,
	durationMs: FIXTURE_DURATION_MS,
	price: 30,
	fare: 30,
	changes: 0,
	departureStation: 'Berlin Hbf',
	arrivalStation: 'Hamburg Hbf',
	departureStopId: '',
	arrivalStopId: '',
	operators: ['flixtrain'],
	...over,
})

/**
 * Default: one adult without discounts, second class, no bicycle, on the
 * single rail leg ICE 1 Berlin Hbf (8011160) -> Hamburg Hbf (8002549).
 */
export const makeSellerQuoteRequest = (over: Partial<SellerQuoteRequest> = {}): SellerQuoteRequest => {
	const origin = { identifiers: ['8011160'], displayName: 'Berlin Hbf' }
	const destination = { identifiers: ['8002549'], displayName: 'Hamburg Hbf' }
	return {
		origin,
		destination,
		isoDay: FIXTURE_DAY,
		travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		itinerary: {
			legs: [{
				mode: 'rail',
				origin,
				destination,
				departure: FIXTURE_DEPARTURE,
				arrival: FIXTURE_ARRIVAL,
				trainCategory: 'ICE',
				trainNumber: '1',
			}],
		},
		...over,
	}
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

/**
 * Default: a threshold alert for watch `watch-1` at 40 EUR without a limit,
 * previous price, departure, operator comparison, occupancy or disruption.
 */
export const makeFareAlert = (over: Partial<FareAlert> = {}): FareAlert => ({
	watchId: 'watch-1',
	// Same "<origin> <U+2192> <destination>" shape as the runner's route label.
	route: `Berlin Hbf ${String.fromCharCode(0x2192)} Hamburg Hbf`,
	isoDay: FIXTURE_DAY,
	price: 40,
	previousPrice: null,
	threshold: null,
	departure: null,
	reason: 'threshold',
	operatorPrice: null,
	operatorName: null,
	occupancy: null,
	disrupted: false,
	...over,
})

// ---------------------------------------------------------------------------
// Service stubs
// ---------------------------------------------------------------------------

type RequiredDbApiMethod = Exclude<keyof DbApi, 'reservationPrice'>

/** A `DbApi` whose methods are typed mocks, so `.mock.calls` keeps its argument types. */
export type DbApiStub = { [K in RequiredDbApiMethod]: Mock<DbApi[K]> } & {
	reservationPrice?: Mock<NonNullable<DbApi['reservationPrice']>>
}

/**
 * Default: every required method rejects with "DbApi.<name> is not stubbed";
 * the optional `reservationPrice` stays absent, as for a client without it.
 */
export const makeDbApi = (over: Partial<DbApiStub> = {}): DbApiStub => ({
	locations: vi.fn<DbApi['locations']>(notStubbed('DbApi.locations')),
	bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(notStubbed('DbApi.bestPriceForDay')),
	journeysAt: vi.fn<DbApi['journeysAt']>(notStubbed('DbApi.journeysAt')),
	fareLadder: vi.fn<DbApi['fareLadder']>(notStubbed('DbApi.fareLadder')),
	journeyFromShare: vi.fn<DbApi['journeyFromShare']>(notStubbed('DbApi.journeyFromShare')),
	...over,
})

/** A `VendoApi` whose methods are typed mocks. */
export type VendoApiStub = { [K in keyof VendoApi]: Mock<VendoApi[K]> }

/** Default: every method rejects with "VendoApi.<name> is not stubbed". */
export const makeVendoApi = (over: Partial<VendoApiStub> = {}): VendoApiStub => ({
	searchStations: vi.fn<VendoApi['searchStations']>(notStubbed('VendoApi.searchStations')),
	nearbyStations: vi.fn<VendoApi['nearbyStations']>(notStubbed('VendoApi.nearbyStations')),
	departures: vi.fn<VendoApi['departures']>(notStubbed('VendoApi.departures')),
	arrivals: vi.fn<VendoApi['arrivals']>(notStubbed('VendoApi.arrivals')),
	trainRun: vi.fn<VendoApi['trainRun']>(notStubbed('VendoApi.trainRun')),
	...over,
})

/** An `EcbRateProvider` whose methods are typed mocks. */
export type EcbRateProviderStub = { [K in keyof EcbRateProvider]: Mock<EcbRateProvider[K]> }

/** Default: every method rejects with "EcbRateProvider.<name> is not stubbed". */
export const makeEcbRateProvider = (over: Partial<EcbRateProviderStub> = {}): EcbRateProviderStub => ({
	rates: vi.fn<EcbRateProvider['rates']>(notStubbed('EcbRateProvider.rates')),
	toApproximateEur: vi.fn<EcbRateProvider['toApproximateEur']>(
		notStubbed('EcbRateProvider.toApproximateEur')),
	savingAgainstEuro: vi.fn<EcbRateProvider['savingAgainstEuro']>(
		notStubbed('EcbRateProvider.savingAgainstEuro')),
	...over,
})

type OperatorProviderMethod = 'serves' | 'blocks' | 'day' | 'bookingLink'

/** An `OperatorProvider` whose required methods are typed mocks. */
export type OperatorProviderStub = Omit<OperatorProvider, OperatorProviderMethod> & {
	[K in OperatorProviderMethod]: Mock<OperatorProvider[K]>
}

/**
 * Default: provider `test-provider` ("Test Provider") that serves every route,
 * blocks no party, links to `https://example.invalid/<id>` for the whole day
 * and rejects `day` with "OperatorProvider.day is not stubbed". Optional
 * members (`role`, `surfaces`, `matchesLeg`, `scanDay`, ...) stay absent.
 */
export const makeOperatorProvider = (over: Partial<OperatorProviderStub> = {}): OperatorProviderStub => {
	const id = over.id ?? 'test-provider'
	return {
		id,
		name: 'Test Provider',
		serves: vi.fn<OperatorProvider['serves']>(() => ({ providerId: id })),
		blocks: vi.fn<OperatorProvider['blocks']>(() => null),
		day: vi.fn<OperatorProvider['day']>(notStubbed('OperatorProvider.day')),
		bookingLink: vi.fn<OperatorProvider['bookingLink']>(() => ({
			href: `https://example.invalid/${id}`,
			precision: 'route-day',
		})),
		...over,
	}
}
