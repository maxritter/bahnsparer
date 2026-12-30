import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { DbApi } from '../../src/lib/db-api.js'
import { fareOffersOf } from '../../src/lib/db-vendo-fares-offers.js'
import { resolveVerifiedPrice } from '../../src/lib/first-class-fares-offers.js'
import { fareForTravelDay } from '../../src/lib/travel-day.js'
import { cachedFareLadder, invalidateFareLadder } from '../../src/lib/first-class-fares.js'
import { defaultFareOptions, type Connection, type DayFares, type FareOffer } from '../../src/lib/types.js'
import { makeDbApi, makeLeg } from '../support/factories.js'
const options = { ...defaultFareOptions(), firstClass: true }
const NOW = new Date('2026-10-02T08:00:00Z')
it('an explicit retry refreshes an empty quote without discarding another party quote', async () => {
	const client = makeDbApi({
		fareLadder: vi.fn<DbApi['fareLadder']>().mockResolvedValueOnce([]).mockResolvedValue([offer(17.99)]),
	})
	const at = '2026-10-07T04:39:00+02:00'
	const other = { ...options, firstClass: false }
	await cachedFareLadder(client, 'retry-empty', at, options)
	await cachedFareLadder(client, 'retry-empty', at, other)
	expect(await cachedFareLadder(client, 'retry-empty', at, options)).toEqual([])
	invalidateFareLadder(client, 'retry-empty', at, options)
	expect(await cachedFareLadder(client, 'retry-empty', at, options)).toEqual([offer(17.99)])
	await cachedFareLadder(client, 'retry-empty', at, other)
	expect(client.fareLadder).toHaveBeenCalledTimes(3)
})
const connection = (token: string, price: number, ice = false): Connection => ({
	departure: '2026-10-07T04:39:00+02:00', arrival: '2026-10-07T05:38:00+02:00',
	durationMs: 59 * 60_000, changes: 0, price, firstClass: true, refreshToken: token,
	legs: [ice ? makeLeg() : makeLeg({ line: 'RE 1', product: 'REGIONAL', category: 'RE' })], stopovers: [],
	occupancy: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
	departureRealtime: null, arrivalRealtime: null, disruption: null,
})

it('caps automatic regional checks and never uses remaining bare supplements', async () => {
	const { client, day } = fixture(Array.from({ length: 10 }, (_, i) => connection(`regional-${i}`, 12.9)))
	const result = await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW, { maxFareRequests: 4 })
	expect(client.fareLadder).toHaveBeenCalledTimes(4)
	expect(result.intervals[0].connections.filter(c => c.price !== null)).toHaveLength(2)
	expect(result.intervals[0].price).toBe(38.7)
})

it('keeps failed tariffs retryable and separates travelling-party quotes', async () => {
	const { client, day } = fixture([connection('retry', 12.9)])
	vi.mocked(client.fareLadder).mockRejectedValueOnce(new Error('offline'))
	expect((await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)).intervals[0].price).toBeNull()
	expect((await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)).intervals[0].price).toBe(38.7)
	await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, {
		...options, travellers: [...options.travellers, ...options.travellers],
	}, NOW)
	expect(client.fareLadder).toHaveBeenCalledTimes(5)
})

it('preserves the first 429 for the shared request pool', async () => {
	const { client, day } = fixture([connection('rate-limited', 12.9)])
	const error = new Error('429')
	error.name = 'RateLimitError'
	vi.mocked(client.fareLadder).mockRejectedValue(error)
	await expect(fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)).rejects.toThrow('429')
})
const offer = (price: number, firstClass = true, upgrade = false): FareOffer => ({
	name: upgrade ? 'NRWupgrade1.KlasseFahrt' : 'EinzelTicket', price, firstClass,
	requiresSecondClassTicket: upgrade, partial: false, isBahnCardOffer: false, bahncardSaving: null,
	conditions: ['Einfache Fahrt'],
})
const fixture = (connections: Connection[]) => {
	const day: DayFares = { isoDay: '2026-10-07', messages: [], lastBookableDay: null,
		intervals: [{ from: '2026-10-07T00:00:00', to: '2026-10-07T07:00:00', price: 12.9,
			isBest: true, partial: false, connections }] }
	const client = makeDbApi({
		bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async () => day),
		fareLadder: vi.fn<DbApi['fareLadder']>(async (_token, _at, query) =>
			[query.firstClass ? offer(12.9, true, true) : offer(25.8, false)]),
	})
	return { client, day }
}
describe('first-class day prices', () => {
	it('keeps an explicitly expired fare out of verified prices without requiring an availability field on DB offers', async () => {
		const { client, day } = fixture([connection('expired', 12.9)])
		const expired = { ...offer(12.9), regionalEvidence: {
			itinerary: null, conditions: [], currency: 'EUR', partyKey: '',
			coverageKnown: true, classKnown: true, explicitlyUnavailable: true,
		} }
		vi.mocked(client.fareLadder).mockResolvedValue([expired, offer(24.99)])
		const result = await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		expect(result.intervals[0].price).toBe(24.99)
	})

	it('automatically compares the complete ICE fare with base ticket plus regional upgrade', async () => {
		const { client, day } = fixture([connection('regional', 12.9), connection('ice', 17.99, true)])
		const result = await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		expect(result.intervals[0].price).toBe(17.99)
		expect(result.intervals[0].connections.map(c => c.price)).toEqual([38.7, 17.99])
		expect(client.fareLadder).toHaveBeenCalledTimes(2)
		expect(day.intervals[0].connections[0].price).toBe(12.9)
	})
	it('keeps an upgrade unknown when the required base ticket cannot be priced', async () => {
		const { client, day } = fixture([connection('regional', 12.9)])
		vi.mocked(client.fareLadder).mockImplementation(async (_token, _at, query) =>
			query.firstClass ? [offer(12.9, true, true)] : [])
		const result = await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		expect(result.intervals[0].price).toBeNull()
		expect(result.intervals[0].connections[0].price).toBeNull()
	})
	it('does not turn a failed recon into the old upgrade headline price', async () => {
		const { client, day } = fixture([connection('regional', 12.9)])
		vi.mocked(client.fareLadder).mockRejectedValue(new Error('offline'))
		const result = await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		expect(result.intervals[0].price).toBeNull()
		expect(result.intervals[0].connections).toHaveLength(1)
	})
	it('reuses the same exact tariff in repeated intervals and scans', async () => {
		const { client, day } = fixture([connection('regional', 12.9)])
		day.intervals.push({ ...day.intervals[0], from: '2026-10-07T07:00:00' })
		await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		expect(client.fareLadder).toHaveBeenCalledTimes(2)
	})
	it('leaves long-distance and second-class day pricing request-free', async () => {
		const { client, day } = fixture([connection('ice', 17.99, true)])
		await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, options, NOW)
		await fareForTravelDay(client, { from: 'Hagen', to: 'Koeln', isoDay: day.isoDay }, defaultFareOptions(), NOW)
		expect(client.fareLadder).not.toHaveBeenCalled()
	})

	it('classifies recorded RMV Zuschlag Erw./Kind as a supplement and pairs it with the adult base fare (H4)', async () => {
		const hessen = JSON.parse(readFileSync(
			join(dirname(fileURLToPath(import.meta.url)), '../fixtures/regional/hessen-recon.json'),
			'utf8',
		))
		const offers = fareOffersOf(hessen)
		const zuschlag = offers.find(item => item.name === 'Zuschlag Erw./Kind')
		expect(zuschlag?.firstClass).toBe(true)
		expect(zuschlag?.requiresSecondClassTicket).toBe(true)

		const verified = await resolveVerifiedPrice(4.7, offers, false, false, async () => offers)
		// 4.70 RMV first-class supplement + 11.50 adult base fare (never 6.85 child fare).
		expect(verified).toEqual({ complete: 16.2, quotedPrice: 4.7 })
	})
})
