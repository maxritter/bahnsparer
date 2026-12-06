import { describe, expect, it, vi } from 'vitest'
import { findSplit, splitCandidates } from '../../src/lib/split-ticket.js'
import type { DbApi } from '../../src/lib/db-api.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { Connection, FareOptions, Leg, Stopover } from '../../src/lib/types.js'
import type { SplitSellerResolver } from '../../src/lib/split-seller.js'
import type { SellerFareQuote, SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import { makeConnection, makeDbApi, makeLeg, makeSellerQuoteRequest } from '../support/factories.js'

/**
 * A complete Leg with every field defaulted, so a field added to the type does
 * not break every fixture that only cares about two of them.
 */
const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	// German station ids by default: DB names every stop it returns, and a
	// Deutschlandticket is only confirmed for a journey that stays in Germany.
	from: 'A', to: 'B', fromExtId: '8000001', toExtId: '8000002',
	departure: '', arrival: '',
	...over,
})

const OPTIONS: FareOptions = defaultFareOptions()

/** A complete seller quote for the given request; findSplit reads only the offer price. */
const sellerQuote = (request: SellerQuoteRequest, providerId: string): SellerFareQuote => ({
	id: `${providerId}-quote`,
	providerId,
	seller: { id: providerId, name: providerId },
	operators: [],
	fareName: 'Test',
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: 20, currency: 'EUR' },
	completeness: { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' },
	terms: {
		trainBinding: 'unknown', validity: { kind: 'unknown' }, refund: 'unknown', exchange: 'unknown',
		seatReservation: 'unknown', localTransit: 'unknown',
	},
	discounts: { bahnCard: 'unknown', deutschlandTicket: 'unknown' },
	booking: { href: 'https://example.test/', precision: 'homepage' },
})
const sellerRequest = makeSellerQuoteRequest()
const BERLIN = { id: 'lid-berlin', extId: '8011160', name: 'Berlin Hbf' }
const MUNICH = { id: 'lid-munich', extId: '8000261', name: 'Muenchen Hbf' }

const stop = (
	name: string,
	arrival: string | null,
	departure: string | null,
	// Most cases only join on the id. A Deutschlandticket case needs the real
	// station id, because that is what says the segment stays in Germany.
	extId: string = name,
): Stopover => ({ id: `lid-${name}`, extId, name, arrival, departure })

const through = (over: Partial<Connection> = {}): Connection => makeConnection({
	departure: '2026-08-19T08:00:00Z',
	arrival: '2026-08-19T12:00:00Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	price: 80,
	legs: [leg({ from: 'Berlin Hbf', to: 'Muenchen Hbf' })],
	stopovers: [
		stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z'),
		stop('Erfurt', '2026-08-19T10:00:00Z', '2026-08-19T10:05:00Z'),
	],
	...over,
})

const segment = (departure: string, arrival: string, price: number | null): Connection => ({
	departure, arrival, durationMs: 1, changes: 0, price, legs: [], stopovers: [],
	occupancy: null, notices: [], hasPartialPrice: false, cancelled: false,
	departureRealtime: null, arrivalRealtime: null, disruption: null, runsOn: null,
})

describe('cross-provider split integration', () => {
	const exact = (): Connection => through({
		legs: [leg({ from: BERLIN.name, to: MUNICH.name, fromExtId: BERLIN.extId, toExtId: MUNICH.extId,
			departure: '2026-08-19T08:00:00Z', arrival: '2026-08-19T12:00:00Z' })],
		stopovers: [stop('Erfurt', '2026-08-19T10:00:00Z', '2026-08-19T10:05:00Z', '8000105')],
	})
	it('asks sellers for exact parts even when DB has no complete part fare', async () => {
		const resolver: SplitSellerResolver = vi.fn(async () => ({
			offer: { price: 20, approximate: false, request: sellerRequest, quote: sellerQuote(sellerRequest, 'test') },
			failures: [],
		}))
		const result = await findSplit(makeDbApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async () => []) }), exact(), { origin: BERLIN, destination: MUNICH }, OPTIONS,
			{ spacingMs: 0, sellerResolver: resolver })
		expect(result?.options[0]).toMatchObject({ total: 40, saving: 40 })
		expect(resolver).toHaveBeenCalledTimes(2)
		const first = vi.mocked(resolver).mock.calls[0][0].connection.legs[0]
		expect(first).toMatchObject({ number: '1', fromExtId: BERLIN.extId, toExtId: '8000105', arrival: '2026-08-19T10:00:00Z' })
	})
	it('does not complete a split from only one quoted part', async () => {
		const resolver: SplitSellerResolver = async context => ({
			offer: context.origin.extId === BERLIN.extId
				? { price: 20, approximate: false, request: sellerRequest, quote: sellerQuote(sellerRequest, 'test') } : null,
			failures: [],
		})
		const result = await findSplit(makeDbApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async () => []) }), exact(), { origin: BERLIN, destination: MUNICH }, OPTIONS,
			{ spacingMs: 0, sellerResolver: resolver })
		expect(result?.options).toEqual([])
	})
	it('bounds exact seller work to four segment checks and two concurrent checks', async () => {
		let active = 0
		let peak = 0
		const resolver: SplitSellerResolver = vi.fn(async () => {
			active++
			peak = Math.max(peak, active)
			await new Promise(resolve => setTimeout(resolve, 1))
			active--
			return { offer: null, failures: [] }
		})
		const selected = exact()
		selected.stopovers = [0, 1, 2, 3].map(index => stop(`S${index}`,
			`2026-08-19T${String(9 + Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}:00Z`,
			`2026-08-19T${String(9 + Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '35' : '05'}:00Z`, `800010${index}`))
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [])
		const result = await findSplit(makeDbApi({ journeysAt }), selected, { origin: BERLIN, destination: MUNICH }, OPTIONS,
			{ spacingMs: 0, sellerResolver: resolver })
		expect(journeysAt).toHaveBeenCalledTimes(14)
		expect(resolver).toHaveBeenCalledTimes(4)
		expect(peak).toBe(2)
		expect(result?.sellerCandidatesChecked).toBe(2)
	})
	it('does not combine a DB fare for a different train at the same times', async () => {
		const api = makeDbApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async (_from, _to, departure) => {
			const first = departure.includes('08:00')
			const arrival = first ? '2026-08-19T10:00:00Z' : '2026-08-19T12:00:00Z'
			return [{ ...segment(departure, arrival, 5), legs: [leg({
				departure, arrival, number: '999', fromExtId: first ? BERLIN.extId : '8000105', toExtId: first ? '8000105' : MUNICH.extId,
			})] }]
		}) })
		const result = await findSplit(api, exact(), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options).toEqual([])
	})
	it('keeps a proven DB split when one seller request fails', async () => {
		const api = makeDbApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async (_from, _to, departure) => {
			const first = departure.includes('08:00')
			const arrival = first ? '2026-08-19T10:00:00Z' : '2026-08-19T12:00:00Z'
			return [{ ...segment(departure, arrival, 25), legs: [leg({
				departure, arrival, fromExtId: first ? BERLIN.extId : '8000105', toExtId: first ? '8000105' : MUNICH.extId,
			})] }]
		}) })
		const result = await findSplit(api, exact(), { origin: BERLIN, destination: MUNICH }, OPTIONS, {
			spacingMs: 0, sellerResolver: async () => { throw new Error('offline') },
		})
		expect(result?.options[0].total).toBe(50)
		expect(result?.sellerFailures?.length).toBeGreaterThan(0)
	})
})

describe('splitCandidates', () => {
	it('returns the intermediate stops', () => {
		expect(splitCandidates(through()).map(s => s.name)).toEqual(['Halle', 'Erfurt'])
	})

	it('excludes the journey endpoints', () => {
		const connection = through({
			stopovers: [
				// Same instants as the journey start/end: not split points.
				stop('Berlin Hbf', '2026-08-19T08:00:00Z', '2026-08-19T08:00:00Z'),
				stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z'),
				stop('Muenchen Hbf', '2026-08-19T12:00:00Z', '2026-08-19T12:00:00Z'),
			],
		})
		expect(splitCandidates(connection).map(s => s.name)).toEqual(['Halle'])
	})

	it('deduplicates repeated stop ids', () => {
		const duplicate = stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z')
		expect(splitCandidates(through({ stopovers: [duplicate, duplicate] }))).toHaveLength(1)
	})

	// DB lists a change twice: the arriving leg's last stop carries only the
	// arrival, the departing leg's first stop only the onward departure. Read
	// separately neither has both times, so the change - the one split point that
	// needs no same-train proof at all - was silently dropped.
	it('merges the two halves of a change into one candidate', () => {
		const connection = through({
			changes: 1,
			stopovers: [
				stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z'),
				stop('Erfurt', '2026-08-19T10:00:00Z', null),
				stop('Erfurt', null, '2026-08-19T10:20:00Z'),
			],
		})
		const candidates = splitCandidates(connection)
		expect(candidates.map(s => s.name)).toEqual(['Halle', 'Erfurt'])
		expect(candidates[1]).toMatchObject({
			arrival: '2026-08-19T10:00:00Z',
			departure: '2026-08-19T10:20:00Z',
			transfer: true,
		})
		expect(candidates[0].transfer).toBe(false)
	})

	// A train that calls at the same station twice is not a change. Pairing the
	// first arrival with the second departure would leave the stretch between
	// them covered by neither ticket.
	it('does not merge a stop the journey returns to later', () => {
		const connection = through({
			stopovers: [
				stop('Ring', '2026-08-19T09:00:00Z', null),
				stop('Halle', '2026-08-19T09:30:00Z', '2026-08-19T09:35:00Z'),
				stop('Ring', null, '2026-08-19T10:00:00Z'),
			],
		})
		expect(splitCandidates(connection).map(s => s.name)).toEqual(['Halle'])
	})

	it('samples across the route instead of truncating to the first N', () => {
		const stops = Array.from({ length: 10 }, (_, i) =>
			stop(`S${i}`, `2026-08-19T${String(9 + i).padStart(2, '0')}:00:00Z`, `2026-08-19T${String(9 + i).padStart(2, '0')}:05:00Z`))
		const picked = splitCandidates(through({ arrival: '2026-08-19T23:00:00Z', stopovers: stops }), 3)
		expect(picked).toHaveLength(3)
		// First and last candidate retained, so long routes are covered end to end.
		expect(picked[0].name).toBe('S0')
		expect(picked[2].name).toBe('S9')
	})

	it('spends the budget on the changes first, in journey order', () => {
		const stops: Stopover[] = []
		for (let i = 0; i < 8; i++) {
			const hour = String(9 + i).padStart(2, '0')
			stops.push(stop(`S${i}`, `2026-08-19T${hour}:00:00Z`, `2026-08-19T${hour}:05:00Z`))
		}
		// S3 and S6 are changes: each listed twice, adjacent, split across records.
		const withChanges: Stopover[] = []
		for (const entry of stops) {
			if (entry.name === 'S3' || entry.name === 'S6') {
				withChanges.push({ ...entry, departure: null })
				withChanges.push({ ...entry, arrival: null })
			} else {
				withChanges.push(entry)
			}
		}
		const picked = splitCandidates(through({ arrival: '2026-08-19T23:00:00Z', stopovers: withChanges }), 3)
		expect(picked.map(s => s.name)).toContain('S3')
		expect(picked.map(s => s.name)).toContain('S6')
		expect(picked).toHaveLength(3)
		// Journey order is preserved, so the UI can list them front to back.
		expect(picked.map(s => s.name)).toEqual([...picked.map(s => s.name)].sort())
	})

	it('marks only a regional to long-distance transfer for a D-Ticket check', () => {
		const change = stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z')
		const connection = through({
			changes: 1,
			stopovers: [{ ...change, departure: null }, { ...change, arrival: null }],
			legs: [
				leg({ product: 'REGIONAL', toExtId: change.extId }),
				leg({ product: 'ICE', fromExtId: change.extId }),
			],
		})
		expect(splitCandidates(connection)[0]).toMatchObject({
			name: 'Halle', transfer: true, deutschlandTicketPriority: true,
		})
	})

	it('marks the last German and first foreign station at a border', () => {
		const german = {
			...stop('Bad Bentheim', '2026-08-19T09:00:00Z', '2026-08-19T09:02:00Z'),
			extId: '8000879',
		}
		const foreign = {
			...stop('Hengelo', '2026-08-19T09:20:00Z', '2026-08-19T09:22:00Z'),
			extId: '8400316',
		}
		const candidates = splitCandidates(through({ stopovers: [german, foreign] }))
		expect(candidates).toMatchObject([
			{ name: 'Bad Bentheim', deutschlandTicketPriority: true },
			{ name: 'Hengelo', deutschlandTicketPriority: true },
		])
	})
})

describe('findSplit', () => {
	/** Prices A->X and X->B, matching only on exact departure/arrival instants. */
	const apiWith = (prices: Record<string, number | null>): DbApi => makeDbApi({
		journeysAt: vi.fn<DbApi['journeysAt']>(async (from, to, when) => {
			const price = prices[`${from}|${to}`] ?? null
			if (price === null) return []
			const arrival = to === MUNICH.id ? '2026-08-19T12:00:00Z' : (from === BERLIN.id ? whenToArrival(to) : '')
			return [segment(when, arrival, price)]
		}),
	})
	const whenToArrival = (to: string) => (to === 'lid-Halle' ? '2026-08-19T09:00:00Z' : '2026-08-19T10:00:00Z')

	it('finds a split that beats the through fare', async () => {
		const api = apiWith({
			[`${BERLIN.id}|lid-Halle`]: 20,
			[`lid-Halle|${MUNICH.id}`]: 30,
			[`${BERLIN.id}|lid-Erfurt`]: 45,
			[`lid-Erfurt|${MUNICH.id}`]: 45,
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options[0]).toMatchObject({ vias: ['Halle'], total: 50, saving: 30 })
	})

	// Every priced candidate is already paid for, so throwing all but the winner
	// away costs the traveller a choice for nothing.
	it('keeps every cheaper split, cheapest first', async () => {
		const api = apiWith({
			[`${BERLIN.id}|lid-Halle`]: 20,
			[`lid-Halle|${MUNICH.id}`]: 30,
			[`${BERLIN.id}|lid-Erfurt`]: 30,
			[`lid-Erfurt|${MUNICH.id}`]: 30,
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options.map(option => option.vias.join(', '))).toEqual(['Halle', 'Erfurt'])
		expect(result?.options.map(option => option.total)).toEqual([50, 60])
	})

	it('reports an empty option list when no split is cheaper', async () => {
		const api = apiWith({
			[`${BERLIN.id}|lid-Halle`]: 50,
			[`lid-Halle|${MUNICH.id}`]: 50,
			[`${BERLIN.id}|lid-Erfurt`]: 60,
			[`lid-Erfurt|${MUNICH.id}`]: 60,
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options).toEqual([])
		expect(result).toMatchObject({ candidatesChecked: 2, stopsTotal: 2 })
	})

	it('ignores a saving smaller than a cent of rounding noise', async () => {
		const api = apiWith({
			[`${BERLIN.id}|lid-Halle`]: 40,
			[`lid-Halle|${MUNICH.id}`]: 39.995,
			[`${BERLIN.id}|lid-Erfurt`]: 90,
			[`lid-Erfurt|${MUNICH.id}`]: 90,
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options).toEqual([])
	})

	it('rejects a segment whose train does not match the original journey', async () => {
		// Priced, but departing at a different time: a different train, so the two
		// tickets would not actually cover the journey being taken.
		const api: DbApi = makeDbApi({
			journeysAt: vi.fn<DbApi['journeysAt']>(async () => [segment('2026-08-19T07:00:00Z', '2026-08-19T11:00:00Z', 1)]),
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options).toEqual([])
	})

	it('returns null for a connection with no intermediate stops', async () => {
		const api = apiWith({})
		expect(await findSplit(api, through({ stopovers: [] }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })).toBeNull()
	})

	it('returns null when the through price is unknown', async () => {
		const api = apiWith({})
		expect(await findSplit(api, through({ price: null }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })).toBeNull()
	})

	// The DP prices every sub-segment pair except the known through fare:
	// two candidates -> four nodes -> C(4,2) - 1 = 5 requests.
	it('prices every sub-segment pair except the known through fare', async () => {
		const api = apiWith({})
		await findSplit(api, through(), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0, maxCandidates: 2 })
		expect(api.journeysAt).toHaveBeenCalledTimes(5)
	})

	// "6 of 14 stops checked" is the honest headline for a capped scan; without
	// the total it reads as if the whole journey had been searched.
	it('reports how much of the journey was priced', async () => {
		const stops = Array.from({ length: 9 }, (_, i) =>
			stop(`S${i}`, `2026-08-19T${String(9 + i).padStart(2, '0')}:00:00Z`, `2026-08-19T${String(9 + i).padStart(2, '0')}:05:00Z`))
		const result = await findSplit(
			apiWith({}),
			through({ arrival: '2026-08-19T23:00:00Z', stopovers: stops }),
			{ origin: BERLIN, destination: MUNICH }, OPTIONS,
			{ spacingMs: 0, maxCandidates: 4 },
		)
		expect(result).toMatchObject({ candidatesChecked: 4, stopsTotal: 9 })
	})

	it('reports progress as pairs are priced', async () => {
		const onProgress = vi.fn()
		await findSplit(apiWith({}), through(), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0, onProgress })
		expect(onProgress).toHaveBeenCalledTimes(5)
	})

	// The DP's whole point: a three-ticket chain when it beats every two-ticket
	// split. Berlin->Halle->Erfurt->Muenchen at 15+15+15 = 45 beats via Halle (55)
	// and via Erfurt (60), and the alternatives are still listed.
	it('finds a three-ticket split that beats every two-ticket one', async () => {
		const arrivalOf: Record<string, string> = {
			'lid-Halle': '2026-08-19T09:00:00Z',
			'lid-Erfurt': '2026-08-19T10:00:00Z',
			[MUNICH.id]: '2026-08-19T12:00:00Z',
		}
		const prices: Record<string, number> = {
			[`${BERLIN.id}|lid-Halle`]: 15,
			['lid-Halle|lid-Erfurt']: 15,
			[`lid-Erfurt|${MUNICH.id}`]: 15,
			[`${BERLIN.id}|lid-Erfurt`]: 40, // via-Erfurt two-ticket = 40 + 15 = 55
			[`lid-Halle|${MUNICH.id}`]: 45, // via-Halle two-ticket = 15 + 45 = 60
		}
		const api: DbApi = makeDbApi({
			journeysAt: vi.fn<DbApi['journeysAt']>(async (from, to, when) => {
				const price = prices[`${from}|${to}`]
				return price == null ? [] : [segment(when, arrivalOf[to], price)]
			}),
		})
		const result = await findSplit(api, through({ price: 80 }), { origin: BERLIN, destination: MUNICH }, OPTIONS, { spacingMs: 0 })
		expect(result?.options[0]).toMatchObject({ vias: ['Halle', 'Erfurt'], total: 45, saving: 35 })
		expect(result?.options[0].segments).toHaveLength(3)
		// The two-ticket alternatives are still offered, cheapest first after the winner.
		expect(result?.options.map(option => option.total)).toEqual([45, 55, 60])
	})

	it('applies an existing D-Ticket only to the confirmed regional segment', async () => {
		const change = stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z', '8010159')
		const regional = segment('2026-08-19T08:00:00Z', '2026-08-19T09:00:00Z', 20)
		regional.legs = [leg({
			line: 'RE 1', product: 'REGIONAL',
			from: 'Berlin Hbf', to: 'Halle',
			fromExtId: BERLIN.extId, toExtId: change.extId,
			departure: regional.departure, arrival: regional.arrival,
		})]
		const covered = { ...regional, price: null }
		const onward = segment('2026-08-19T09:05:00Z', '2026-08-19T12:00:00Z', 40)
		onward.legs = [leg({
			line: 'ICE 1', product: 'ICE',
			from: 'Halle', to: 'Muenchen Hbf',
			fromExtId: change.extId, toExtId: MUNICH.extId,
			departure: onward.departure, arrival: onward.arrival,
		})]
		const selected = through({
			price: 80,
			changes: 1,
			stopovers: [{ ...change, departure: null }, { ...change, arrival: null }],
			legs: [...regional.legs, ...onward.legs],
		})
		const options: FareOptions = {
			...OPTIONS,
			travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true }],
		}
		const api: DbApi = makeDbApi({
			journeysAt: vi.fn<DbApi['journeysAt']>(async (from, to, _when, requestOptions, extras) => {
				if (from === BERLIN.id && to === MUNICH.id) {
					if (requestOptions.deutschlandTicketOnly) return []
					return [{ ...selected, price: extras?.deutschlandTicketOwned ? 70 : 80 }]
				}
				if (from === BERLIN.id && to === change.id) {
					return requestOptions.deutschlandTicketOnly ? [covered] : [regional]
				}
				if (from === change.id && to === MUNICH.id) {
					return requestOptions.deutschlandTicketOnly ? [] : [onward]
				}
				return []
			}),
		})

		const result = await findSplit(api, selected, { origin: BERLIN, destination: MUNICH }, options, { spacingMs: 0 })
		expect(result?.originalPrice).toBe(70)
		expect(result?.options[0].total).toBe(40)
		expect(result?.options[0].segments[0]).toMatchObject({
			regularPrice: 20,
			price: 0,
			deutschlandTicketCoveredTravellers: 1,
		})
		const withVoucher = await findSplit(api, selected, { origin: BERLIN, destination: MUNICH }, options, {
			spacingMs: 0, vouchers: [{ amount: 10, minimum: 65 }],
		})
		expect(withVoucher?.originalPrice).toBe(60)
		expect(withVoucher?.options[0].saving).toBe(20)
	})

	it('deducts only the covered holder in a mixed two-adult group', async () => {
		const change = {
			...stop('Halle', '2026-08-19T09:00:00Z', '2026-08-19T09:05:00Z'),
			extId: '8010159',
		}
		const regional = segment('2026-08-19T08:00:00Z', '2026-08-19T09:00:00Z', 40)
		regional.legs = [leg({
			line: 'RE 1', product: 'REGIONAL', from: 'Berlin Hbf', to: 'Halle',
			fromExtId: BERLIN.extId, toExtId: change.extId,
			departure: regional.departure, arrival: regional.arrival,
		})]
		const covered = { ...regional, price: null }
		const onward = segment('2026-08-19T09:05:00Z', '2026-08-19T12:00:00Z', 80)
		onward.legs = [leg({
			line: 'ICE 1', product: 'ICE', from: 'Halle', to: 'Muenchen Hbf',
			fromExtId: change.extId, toExtId: MUNICH.extId,
			departure: onward.departure, arrival: onward.arrival,
		})]
		const selected = through({
			price: 160,
			changes: 1,
			stopovers: [{ ...change, departure: null }, { ...change, arrival: null }],
			legs: [...regional.legs, ...onward.legs],
		})
		const options: FareOptions = {
			...OPTIONS,
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true },
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false },
			],
		}
		const api: DbApi = makeDbApi({
			journeysAt: vi.fn<DbApi['journeysAt']>(async (from, to, _when, requestOptions, extras) => {
				const count = requestOptions.travellers.length
				if (from === BERLIN.id && to === MUNICH.id) {
					if (requestOptions.deutschlandTicketOnly) return []
					return [{ ...selected, price: extras?.deutschlandTicketOwned ? 70 : 80 * count }]
				}
				if (from === BERLIN.id && to === change.id) {
					return requestOptions.deutschlandTicketOnly
						? [covered]
						: [{ ...regional, price: 20 * count }]
				}
				if (from === change.id && to === MUNICH.id) {
					if (requestOptions.deutschlandTicketOnly) return []
					return [{ ...onward, price: 40 * count }]
				}
				return []
			}),
		})

		const result = await findSplit(api, selected, { origin: BERLIN, destination: MUNICH }, options, { spacingMs: 0 })
		expect(result?.originalPrice).toBe(150)
		expect(result?.options[0].total).toBe(100)
		expect(result?.options[0].segments[0]).toMatchObject({
			regularPrice: 40,
			price: 20,
			deutschlandTicketCoveredTravellers: 1,
		})
		expect(result?.options[0].segments[1]).toMatchObject({
			regularPrice: 80,
			price: 80,
			deutschlandTicketCoveredTravellers: 0,
		})
	})
})
