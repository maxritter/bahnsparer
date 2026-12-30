import { describe, expect, it, vi } from 'vitest'
import {
	beyondBorderBookingHref,
	canCheckBeyondBorder,
	findBeyondBorderFare,
	matchesBeyondBorderConnection,
	reconcileBeyondBorderResult,
} from '../../src/lib/beyond-border.js'
import { connectionOf } from '../../src/lib/db-vendo-fares-journey.js'
import {
	borderContinuationFor,
	firstForeignStopAfter,
	isForeignEva,
	isGermanEva,
	lastStopEvaFromJourneyId,
} from '../../src/lib/beyond-border-stops.js'
import type { RunStop, TrainRun } from '../../src/lib/db-vendo.js'
import { parseShopLink } from '../../src/lib/shop-link.js'
import {
	makeConnection, makeDbApi, makeFareOptions, makeLeg, makeStation, makeVendoApi,
} from '../support/factories.js'

const FRANKFURT = makeStation({
	id: 'A=1@O=Frankfurt(Main)Hbf@L=8000105@',
	extId: '8000105',
	name: 'Frankfurt(Main)Hbf',
})
const MUENCHEN = makeStation({
	id: 'A=1@O=M\u00fcnchen Hbf@L=8000261@',
	extId: '8000261',
	name: 'M\u00fcnchen Hbf',
})
const SALZBURG = {
	id: 'A=1@O=Salzburg Hbf@X=13045820@Y=47813048@U=80@L=8100002@',
	extId: '8100002',
	name: 'Salzburg Hbf',
}
const FREIBURG = makeStation({
	id: 'A=1@O=Freiburg(Breisgau) Hbf@L=8000107@',
	extId: '8000107',
	name: 'Freiburg(Breisgau) Hbf',
})
const BASEL_SBB = {
	id: 'A=1@O=Basel SBB@X=7589566@Y=47547408@U=80@L=8500010@',
	extId: '8500010',
	name: 'Basel SBB',
}
const FREILASSING = makeStation({
	id: 'A=1@O=Freilassing@L=8000108@',
	extId: '8000108',
	name: 'Freilassing',
})

const runStop = (over: Partial<RunStop> = {}): RunStop => ({
	name: 'Stop',
	evaNr: '8000261',
	locationId: null,
	mainMastEvaNr: null,
	arrival: null,
	arrivalActual: null,
	departure: null,
	departureActual: null,
	platform: null,
	platformActual: null,
	cancelled: false,
	additional: false,
	occupancy: null,
	delayMinutes: null,
	lat: null,
	lon: null,
	...over,
})

const ice117JourneyId = '2|#VN#1#ST#1798478651#DA#140127#1S#8000105#1T#811#LS#8100173#LT#1801#CA#ICE#ZE#117#'
const domesticJourneyId = '2|#VN#1#ST#1798478651#DA#140127#1S#8000105#1T#950#LS#8000261#LT#1315#CA#ICE#ZE#593#'

const bookedIce117 = (over: Parameters<typeof makeConnection>[0] = {}) => makeConnection({
	departure: '2027-01-14T08:11:00',
	arrival: '2027-01-14T12:10:00',
	price: 69.99,
	legs: [makeLeg({
		line: 'ICE 117',
		product: 'ICE',
		category: 'ICE',
		number: '117',
		from: 'Frankfurt(Main)Hbf',
		to: 'M\u00fcnchen Hbf',
		fromExtId: '8000105',
		toExtId: '8000261',
		departure: '2027-01-14T08:11:00',
		arrival: '2027-01-14T12:10:00',
		direction: 'Graz Hbf',
		journeyId: ice117JourneyId,
	})],
	...over,
})

const beyondIce117 = (over: Parameters<typeof makeConnection>[0] = {}) => makeConnection({
	departure: '2027-01-14T08:11:00',
	arrival: '2027-01-14T13:59:00',
	price: 44.99,
	firstClass: false,
	legs: [makeLeg({
		line: 'ICE 117',
		product: 'ICE',
		category: 'ICE',
		number: '117',
		from: 'Frankfurt(Main)Hbf',
		to: 'Salzburg Hbf',
		fromExtId: '8000105',
		toExtId: '8100002',
		departure: '2027-01-14T08:11:00',
		arrival: '2027-01-14T13:59:00',
		direction: 'Graz Hbf',
	})],
	stopovers: [
		{ id: FRANKFURT.id, extId: '8000105', name: 'Frankfurt(Main)Hbf', departure: '2027-01-14T08:11:00', arrival: null },
		{ id: MUENCHEN.id, extId: '8000261', name: 'M\u00fcnchen Hbf', departure: '2027-01-14T12:16:00', arrival: '2027-01-14T12:10:00' },
		{ id: SALZBURG.id, extId: '8100002', name: 'Salzburg Hbf', departure: null, arrival: '2027-01-14T13:59:00' },
	],
	...over,
})

describe('beyond-border stops helpers', () => {
	it('distinguishes German 80xxxxx EVAs from foreign 7-digit EVAs', () => {
		expect(isGermanEva('8000261')).toBe(true)
		expect(isGermanEva('8000026')).toBe(true) // Basel Bad Bf is DB domestic tariff
		expect(isGermanEva('8100002')).toBe(false)
		expect(isForeignEva('8100002')).toBe(true)
		expect(isForeignEva('5400003')).toBe(true)
		expect(isForeignEva('8000261')).toBe(false)
		expect(isForeignEva('bad')).toBe(false)
	})

	it('extracts the final stop EVA from DB journeyId', () => {
		expect(lastStopEvaFromJourneyId(ice117JourneyId)).toBe('8100173')
		expect(lastStopEvaFromJourneyId(domesticJourneyId)).toBe('8000261')
		expect(lastStopEvaFromJourneyId('opaque-id')).toBeNull()
	})

	it('picks the first non-cancelled foreign stop after exit, skipping Basel Bad Bf (8000026)', () => {
		const stops: RunStop[] = [
			runStop({ name: 'Frankfurt(Main)Hbf', evaNr: '8000105' }),
			runStop({ name: 'Freiburg(Breisgau) Hbf', evaNr: '8000107' }),
			runStop({ name: 'Basel Bad Bf', evaNr: '8000026' }),
			runStop({ name: 'Basel SBB', evaNr: '8500010', locationId: BASEL_SBB.id }),
			runStop({ name: 'Z\u00fcrich HB', evaNr: '8503000' }),
		]
		expect(firstForeignStopAfter(stops, '8000107')).toEqual({
			id: BASEL_SBB.id,
			extId: '8500010',
			name: 'Basel SBB',
		})
	})

	it('matches level stations through mainMastEvaNr and skips cancelled foreign stops', () => {
		const stops: RunStop[] = [
			runStop({ name: 'M\u00fcnchen Hbf Gl.5-10', evaNr: '8098262', mainMastEvaNr: '8000261' }),
			runStop({ name: 'Salzburg Hbf', evaNr: '8100002', cancelled: true }),
			runStop({ name: 'Golling-Abtenau', evaNr: '8100041', locationId: 'A=1@O=Golling-Abtenau@L=8100041@' }),
		]
		expect(firstForeignStopAfter(stops, '8000261')).toEqual({
			id: 'A=1@O=Golling-Abtenau@L=8100041@',
			extId: '8100041',
			name: 'Golling-Abtenau',
		})
	})

	it('returns verified adjacent foreign stations for German border terminals', () => {
		expect(borderContinuationFor('8000108')?.extId).toBe('8100002')
		expect(borderContinuationFor('8000026')?.extId).toBe('8500010')
		expect(borderContinuationFor('8000261')).toBeNull()
	})
})

describe('canCheckBeyondBorder eligibility gate', () => {
	const options = makeFareOptions()

	it('accepts one-way domestic cross-border trains in 2nd and 1st class', () => {
		expect(canCheckBeyondBorder(bookedIce117(), MUENCHEN, options)).toBe(true)
		expect(canCheckBeyondBorder(
			bookedIce117({ firstClass: true }),
			MUENCHEN,
			makeFareOptions({ firstClass: true }),
		)).toBe(true)
	})

	it('accepts trains terminating at a verified German border station', () => {
		const borderConn = makeConnection({
			price: 49.99,
			legs: [makeLeg({
				to: 'Freilassing',
				toExtId: '8000108',
				journeyId: '2|#VN#1#LS#8000108#',
			})],
		})
		expect(canCheckBeyondBorder(borderConn, FREILASSING, options)).toBe(true)
	})

	it('rejects ordinary domestic trains that terminate inside Germany', () => {
		const domestic = bookedIce117({
			legs: [makeLeg({
				fromExtId: '8000105',
				toExtId: '8000261',
				direction: 'M\u00fcnchen Hbf',
				journeyId: domesticJourneyId,
			})],
		})
		expect(canCheckBeyondBorder(domestic, MUENCHEN, options)).toBe(false)
	})

	it('rejects non-German destinations', () => {
		const foreignDest = makeStation(SALZBURG)
		const intlConn = bookedIce117({
			legs: [makeLeg({ fromExtId: '8000105', toExtId: '8100002', journeyId: ice117JourneyId })],
		})
		expect(canCheckBeyondBorder(intlConn, foreignDest, options)).toBe(false)
	})

	it('suppresses automatically for round trips', () => {
		expect(canCheckBeyondBorder(bookedIce117(), MUENCHEN, options, { roundTrip: true })).toBe(false)
	})

	it('rejects partial, cancelled, zero-priced, and D-Ticket-only connections', () => {
		expect(canCheckBeyondBorder(bookedIce117({ hasPartialPrice: true }), MUENCHEN, options)).toBe(false)
		expect(canCheckBeyondBorder(bookedIce117({ cancelled: true }), MUENCHEN, options)).toBe(false)
		expect(canCheckBeyondBorder(bookedIce117({ price: 0 }), MUENCHEN, options)).toBe(false)
		expect(canCheckBeyondBorder(bookedIce117({ price: null }), MUENCHEN, options)).toBe(false)
		expect(canCheckBeyondBorder(bookedIce117(), MUENCHEN, makeFareOptions({ deutschlandTicketOnly: true }))).toBe(false)
	})
})

describe('findBeyondBorderFare', () => {
	const options = makeFareOptions()

	it('returns a strictly cheaper same-train beyond-border option via trainRun', async () => {
		const run: TrainRun = {
			line: 'ICE 117',
			number: '117',
			category: 'ICE',
			destination: 'Graz Hbf',
			stops: [
				runStop({ name: 'Frankfurt(Main)Hbf', evaNr: '8000105' }),
				runStop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261' }),
				runStop({ name: 'Freilassing', evaNr: '8000108' }),
				runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
			],
			notices: [],
			polyline: [],
		}
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => run) })
		const api = makeDbApi({ journeysAt: vi.fn(async () => [beyondIce117({ price: 44.99 })]) })

		const result = await findBeyondBorderFare({
			api,
			vendoApi,
			connection: bookedIce117({ price: 69.99 }),
			origin: FRANKFURT,
			destination: MUENCHEN,
			options,
		})

		expect(result?.checkedStop).toEqual(SALZBURG)
		expect(result?.option).not.toBeNull()
		expect(result?.option?.price).toBe(44.99)
		expect(result?.option?.originalPrice).toBe(69.99)
		expect(result?.option?.saving).toBe(25)
		expect(result?.option?.sameTrainContinues).toBe(true)
		expect(vendoApi.trainRun).toHaveBeenCalledWith(ice117JourneyId)
		expect(api.journeysAt).toHaveBeenCalledTimes(1)
	})

	it('resolves foreign station id via api.locations when trainRun omits locationId', async () => {
		const run: TrainRun = {
			line: 'ICE 117',
			number: '117',
			category: 'ICE',
			destination: 'Graz Hbf',
			stops: [
				runStop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261' }),
				runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: null }),
			],
			notices: [],
			polyline: [],
		}
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => run) })
		const api = makeDbApi({
			locations: vi.fn(async () => [makeStation(SALZBURG)]),
			journeysAt: vi.fn(async () => [beyondIce117({ price: 49.99 })]),
		})

		const result = await findBeyondBorderFare({
			api,
			vendoApi,
			connection: bookedIce117({ price: 69.99 }),
			origin: FRANKFURT,
			destination: MUENCHEN,
			options,
		})

		expect(api.locations).toHaveBeenCalledWith('8100002', { limit: 3 })
		expect(result?.option?.saving).toBe(20)
	})

	it('matches multi-leg journeys with identical transfer station and train numbers', async () => {
		const booked = makeConnection({
			departure: '2027-01-21T09:50:00',
			arrival: '2027-01-21T12:03:00',
			changes: 1,
			price: 59.99,
			legs: [
				makeLeg({
					line: 'ICE 593', category: 'ICE', number: '593',
					from: 'Frankfurt(Main)Hbf', to: 'Mannheim Hbf',
					fromExtId: '8000105', toExtId: '8000244',
					departure: '2027-01-21T09:50:00', arrival: '2027-01-21T10:28:00',
				}),
				makeLeg({
					line: 'ICE 103', category: 'ICE', number: '103',
					from: 'Mannheim Hbf', to: 'Freiburg(Breisgau) Hbf',
					fromExtId: '8000244', toExtId: '8000107',
					departure: '2027-01-21T10:36:00', arrival: '2027-01-21T12:03:00',
					direction: 'Basel SBB',
					journeyId: '2|#VN#1#LS#8500010#CA#ICE#ZE#103#',
				}),
			],
		})
		const candidate = makeConnection({
			departure: '2027-01-21T09:50:00',
			arrival: '2027-01-21T12:47:00',
			changes: 1,
			price: 39.99,
			firstClass: false,
			legs: [
				booked.legs[0],
				makeLeg({
					line: 'ICE 103', category: 'ICE', number: '103',
					from: 'Mannheim Hbf', to: 'Basel SBB',
					fromExtId: '8000244', toExtId: '8500010',
					departure: '2027-01-21T10:36:00', arrival: '2027-01-21T12:47:00',
				}),
			],
			stopovers: [
				{ id: FREIBURG.id, extId: '8000107', name: 'Freiburg(Breisgau) Hbf', departure: '2027-01-21T12:05:00', arrival: '2027-01-21T12:03:00' },
			],
		})
		const vendoApi = makeVendoApi({
			trainRun: vi.fn(async () => ({
				line: 'ICE 103', number: '103', category: 'ICE', destination: 'Basel SBB',
				stops: [
					runStop({ name: 'Freiburg(Breisgau) Hbf', evaNr: '8000107' }),
					runStop({ name: 'Basel SBB', evaNr: '8500010', locationId: BASEL_SBB.id }),
				],
				notices: [], polyline: [],
			})),
		})
		const api = makeDbApi({ journeysAt: vi.fn(async () => [candidate]) })

		const result = await findBeyondBorderFare({
			api, vendoApi, connection: booked, origin: FRANKFURT, destination: FREIBURG, options,
		})
		expect(result?.option?.foreignStop.extId).toBe('8500010')
		expect(result?.option?.saving).toBe(20)
	})

	it('supports direct border-station continuation (+1 leg) and clears arriveBy/maxTransfers', async () => {
		const booked = makeConnection({
			departure: '2027-01-14T08:11:00',
			arrival: '2027-01-14T13:45:00',
			price: 75.99,
			legs: [makeLeg({
				line: 'IC 2083', category: 'IC', number: '2083',
				from: 'Frankfurt(Main)Hbf', to: 'Freilassing',
				fromExtId: '8000105', toExtId: '8000108',
				departure: '2027-01-14T08:11:00', arrival: '2027-01-14T13:45:00',
				journeyId: '2|#VN#1#LS#8000108#',
			})],
		})
		const continuation = makeConnection({
			departure: '2027-01-14T08:11:00',
			arrival: '2027-01-14T14:05:00',
			changes: 1,
			price: 49.99,
			firstClass: false,
			legs: [
				booked.legs[0],
				makeLeg({
					line: 'S 3', category: 'S', number: '3',
					from: 'Freilassing', to: 'Salzburg Hbf',
					fromExtId: '8000108', toExtId: '8100002',
					departure: '2027-01-14T13:55:00', arrival: '2027-01-14T14:05:00',
				}),
			],
		})
		const vendoApi = makeVendoApi() // Must NOT be called when journeyId ends inside Germany
		const api = makeDbApi({ journeysAt: vi.fn(async () => [continuation]) })
		const arriveByOptions = makeFareOptions({ arriveBy: true, maxTransfers: 0 })

		const result = await findBeyondBorderFare({
			api, vendoApi, connection: booked, origin: FRANKFURT, destination: FREILASSING, options: arriveByOptions,
		})

		expect(vendoApi.trainRun).not.toHaveBeenCalled()
		expect(api.journeysAt).toHaveBeenCalledWith(
			FRANKFURT.id,
			SALZBURG.id,
			booked.departure,
			expect.objectContaining({ arriveBy: false, maxTransfers: null }),
		)
		expect(result?.option?.saving).toBe(26)
		expect(result?.option?.sameTrainContinues).toBe(false)
	})

	it('rejects different train, missing exit stopover, wrong class, partial, or non-cheaper fares', () => {
		const booked = bookedIce117({ price: 50 })

		// Different train number
		expect(matchesBeyondBorderConnection(
			booked,
			beyondIce117({
				legs: [makeLeg({ ...beyondIce117().legs[0], line: 'ICE 593', number: '593' })],
			}),
			SALZBURG, MUENCHEN, options,
		)).toBeNull()

		// Different departure time
		expect(matchesBeyondBorderConnection(
			booked,
			beyondIce117({
				departure: '2027-01-14T09:11:00',
				legs: [makeLeg({ ...beyondIce117().legs[0], departure: '2027-01-14T09:11:00' })],
			}),
			SALZBURG, MUENCHEN, options,
		)).toBeNull()

		// Does not stop at the user's actual exit station
		expect(matchesBeyondBorderConnection(
			booked,
			beyondIce117({ stopovers: [] }),
			SALZBURG, MUENCHEN, options,
		)).toBeNull()

		// Wrong class
		expect(matchesBeyondBorderConnection(
			booked,
			beyondIce117({ firstClass: true }),
			SALZBURG, MUENCHEN, options,
		)).toBeNull()

		// Partial fare
		expect(matchesBeyondBorderConnection(
			booked,
			beyondIce117({ hasPartialPrice: true }),
			SALZBURG, MUENCHEN, options,
		)).toBeNull()
	})

	it('rejects equal or more expensive beyond-border fares and respects DB voucher minimums', async () => {
		const run: TrainRun = {
			line: 'ICE 117', number: '117', category: 'ICE', destination: 'Graz Hbf',
			stops: [
				runStop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261' }),
				runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
			],
			notices: [], polyline: [],
		}
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => run) })

		// Same price -> no option
		const sameApi = makeDbApi({ journeysAt: vi.fn(async () => [beyondIce117({ price: 50 })]) })
		const same = await findBeyondBorderFare({
			api: sameApi, vendoApi, connection: bookedIce117({ price: 50 }),
			origin: FRANKFURT, destination: MUENCHEN, options,
		})
		expect(same?.option).toBeNull()
		expect(same?.checkedStop).toEqual(SALZBURG)

		// Voucher 10 EUR ab 50 EUR: domestic 55 -> 45 EUR; beyond 48 EUR does not meet 50 EUR minimum -> stays 48 > 45 -> rejected!
		const voucherApi = makeDbApi({ journeysAt: vi.fn(async () => [beyondIce117({ price: 48 })]) })
		const voucherRes = await findBeyondBorderFare({
			api: voucherApi, vendoApi, connection: bookedIce117({ price: 55 }),
			origin: FRANKFURT, destination: MUENCHEN, options,
			vouchers: [{ amount: 10, minimum: 50 }],
		})
		expect(voucherRes?.option).toBeNull()
	})

	it('builds a bahn.de booking link pre-filled to the foreign station', () => {
		const option = {
			foreignStop: SALZBURG,
			actualDestination: MUENCHEN.name,
			price: 44.99,
			originalPrice: 69.99,
			saving: 25,
			connection: beyondIce117(),
			sameTrainContinues: true,
		}
		const href = beyondBorderBookingHref(
			FRANKFURT,
			option,
			makeFareOptions({ firstClass: true, arriveBy: true }),
		)
		const parsed = parseShopLink(href)
		expect(parsed?.origin.name).toBe('Frankfurt(Main)Hbf')
		expect(parsed?.destination.name).toBe('Salzburg Hbf')
		expect(parsed?.destination.id).toBe(SALZBURG.id)
		expect(parsed?.firstClass).toBe(true)
		expect(href).toContain('d=true')
		expect(href).toContain('dltv=false')
	})

	it('rejects a cancelled domestic exit stop in both trainRun and raw Vendo stopovers (H1)', async () => {
		const cancelledExitStops: RunStop[] = [
			runStop({ name: 'Frankfurt(Main)Hbf', evaNr: '8000105' }),
			runStop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261', cancelled: true }),
			runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
		]
		expect(firstForeignStopAfter(cancelledExitStops, '8000261')).toBeNull()

		const rawVendoCancelled = connectionOf({
			verbindung: {
				umstiegeAnzahl: 0,
				verbindungsAbschnitte: [{
					typ: 'FAHRZEUG',
					produktGattung: 'ICE',
					kurztext: 'ICE',
					mitteltext: 'ICE 117',
					zugNummer: '117',
					abgangsDatum: '2027-01-14T08:11:00+01:00',
					ankunftsDatum: '2027-01-14T13:59:00+01:00',
					abgangsOrt: { name: 'Frankfurt(Main)Hbf', evaNr: '8000105', locationId: FRANKFURT.id },
					ankunftsOrt: { name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id },
					halte: [
						{ ort: { name: 'Frankfurt(Main)Hbf', evaNr: '8000105', locationId: FRANKFURT.id }, abgangsDatum: '2027-01-14T08:11:00+01:00' },
						{
							ort: { name: 'M\u00fcnchen Hbf', evaNr: '8000261', locationId: MUENCHEN.id },
							ankunftsDatum: '2027-01-14T12:10:00+01:00',
							abgangsDatum: '2027-01-14T12:16:00+01:00',
							ersatzhaltNotiz: { typ: 'GECANCELT' },
						},
						{ ort: { name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }, ankunftsDatum: '2027-01-14T13:59:00+01:00' },
					],
				}],
			},
			angebote: { preise: { istTeilpreis: false, gesamt: { klasse: 'KLASSE_2', ab: { betrag: 25 } } } },
		}, false)
		expect(rawVendoCancelled).not.toBeNull()
		expect(matchesBeyondBorderConnection(bookedIce117(), rawVendoCancelled!, SALZBURG, MUENCHEN, options)).toBeNull()
	})

	it('never falls back to full domestic price when referencePrice is confirmed 0 EUR (H2)', async () => {
		const vendoApi = makeVendoApi()
		const api = makeDbApi()
		const result = await findBeyondBorderFare({
			api,
			vendoApi,
			connection: bookedIce117({ price: 40 }),
			origin: FRANKFURT,
			destination: MUENCHEN,
			options,
			referencePrice: 0,
		})
		expect(result).toEqual({ option: null, checkedStop: null })
		expect(vendoApi.trainRun).not.toHaveBeenCalled()
		expect(api.journeysAt).not.toHaveBeenCalled()
	})

	it('rejects KLASSENMIX quotes and unverified regional first-class supplements (H3)', async () => {
		const firstClassOptions = makeFareOptions({ firstClass: true })
		const mixed = beyondIce117({ price: 30, firstClass: true, quotedClass: 'KLASSENMIX' })
		expect(matchesBeyondBorderConnection(bookedIce117({ firstClass: true }), mixed, SALZBURG, MUENCHEN, firstClassOptions))
			.toBeNull()

		const regionalBooked = makeConnection({
			departure: '2027-01-14T08:11:00',
			arrival: '2027-01-14T10:10:00',
			price: 40,
			firstClass: true,
			legs: [makeLeg({
				line: 'RE 5', product: 'REGIONAL', category: 'RE', number: '5',
				from: 'M\u00fcnchen Hbf', to: 'Freilassing',
				fromExtId: '8000261', toExtId: '8000108',
				departure: '2027-01-14T08:11:00', arrival: '2027-01-14T10:10:00',
				journeyId: '2|#VN#1#LS#8100002#',
			})],
		})
		const regionalSupplement = makeConnection({
			departure: '2027-01-14T08:11:00',
			arrival: '2027-01-14T10:25:00',
			price: 3,
			firstClass: true,
			quotedClass: 'KLASSE_1',
			legs: [makeLeg({
				line: 'RE 5', product: 'REGIONAL', category: 'RE', number: '5',
				from: 'M\u00fcnchen Hbf', to: 'Salzburg Hbf',
				fromExtId: '8000261', toExtId: '8100002',
				departure: '2027-01-14T08:11:00', arrival: '2027-01-14T10:25:00',
			})],
			stopovers: [{ id: FREILASSING.id, extId: '8000108', name: 'Freilassing', departure: '2027-01-14T10:12:00', arrival: '2027-01-14T10:10:00' }],
		})
		const vendoApi = makeVendoApi({
			trainRun: vi.fn(async () => ({
				line: 'RE 5', number: '5', category: 'RE', destination: 'Salzburg Hbf',
				stops: [
					runStop({ name: 'Freilassing', evaNr: '8000108' }),
					runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
				],
				notices: [], polyline: [],
			})),
		})
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [regionalSupplement]),
			fareLadder: vi.fn(async (_token, _at, query) => query.firstClass
				? [{
					name: '1.Klasse-\u00dcbergang Nahverkehr',
					firstClass: true,
					price: 3,
					conditions: ['Vorliegen eines 2.Klasse Tickets n\u00f6tig'],
					partial: false,
					requiresSecondClassTicket: true,
					bahncardSaving: null,
					isBahnCardOffer: false,
				}]
				: []),
		})
		const res = await findBeyondBorderFare({
			api, vendoApi, connection: regionalBooked, origin: MUENCHEN, destination: FREILASSING, options: firstClassOptions,
		})
		expect(api.fareLadder).toHaveBeenCalled()
		expect(res?.option).toBeNull()
	})

	it('rejects foreign origins and bus-only journeys (M4) and matches offsetless/offset timestamps abroad (M3)', () => {
		const foreignOrigin = makeStation(SALZBURG)
		const fromAbroad = bookedIce117({
			legs: [makeLeg({ ...bookedIce117().legs[0], fromExtId: '8100002' })],
		})
		expect(canCheckBeyondBorder(fromAbroad, MUENCHEN, options, { origin: foreignOrigin })).toBe(false)

		const busOnly = bookedIce117({
			legs: [makeLeg({ ...bookedIce117().legs[0], product: 'BUS', category: 'Bus', line: 'Bus 117' })],
		})
		expect(canCheckBeyondBorder(busOnly, MUENCHEN, options, { origin: FRANKFURT })).toBe(false)

		const previousTz = process.env.TZ
		process.env.TZ = 'America/New_York'
		try {
			const vendoCandidate = beyondIce117({
				departure: '2027-01-14T08:11:00+01:00',
				legs: [makeLeg({ ...beyondIce117().legs[0], departure: '2027-01-14T08:11:00+01:00' })],
				stopovers: [{ id: MUENCHEN.id, extId: '8000261', name: 'M\u00fcnchen Hbf', departure: '2027-01-14T12:16:00+01:00', arrival: '2027-01-14T12:10:00+01:00' }],
			})
			expect(matchesBeyondBorderConnection(bookedIce117(), vendoCandidate, SALZBURG, MUENCHEN, options))
				.toEqual({ sameTrainContinues: true })
		} finally {
			if (previousTz === undefined) delete process.env.TZ
			else process.env.TZ = previousTz
		}
	})

	it('ranks voucher-aware candidates by net saving (L1) and reconciles after D-Ticket retry (M2)', async () => {
		const run: TrainRun = {
			line: 'ICE 117', number: '117', category: 'ICE', destination: 'Graz Hbf',
			stops: [
				runStop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261' }),
				runStop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
			],
			notices: [], polyline: [],
		}
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => run) })
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondIce117({ price: 25 }), beyondIce117({ price: 31 })]),
		})
		const result = await findBeyondBorderFare({
			api, vendoApi, connection: bookedIce117({ price: 40 }),
			origin: FRANKFURT, destination: MUENCHEN, options,
			vouchers: [{ amount: 10, minimum: 30 }],
		})
		expect(result?.option?.price).toBe(31)
		expect(result?.option?.saving).toBe(9)

		const reconciled = reconcileBeyondBorderResult(result!, 30, [{ amount: 10, minimum: 30 }])
		expect(reconciled.option).toBeNull()
		expect(reconciled.checkedStop).toEqual(SALZBURG)
	})
})
