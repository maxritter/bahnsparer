import { describe, expect, it, vi } from 'vitest'
import { loadFlixBooking } from '../../src/lib/flix-journey-booking.js'
import { createFlixProvider } from '../../src/lib/operator-flix.js'
import { defaultFareOptions, fareQuoteItinerary, type FareOffer } from '../../src/lib/types.js'
import { makeConnection, makeDbApi, makeLeg, makeOperatorTrip } from '../support/factories.js'

const station = (name: string, extId: string) => ({ name, id: 'A=1@L=' + extId + '@', extId, lat: 50, lon: 9 })
const origin = station('Berlin Hbf', '8011160')
const transfer = station('Heidelberg Hbf', '8000156')
const destination = station('Stuttgart Hbf', '8000096')
const flx = makeLeg({
	from: origin.name, fromExtId: origin.extId, to: transfer.name, toExtId: transfer.extId,
	departure: '2026-12-14T13:52:00+01:00', arrival: '2026-12-14T18:57:00+01:00',
	product: 'IR', line: 'FLX 1237', number: '1237', category: 'DRF', operator: 'FlixTrain',
})
const ice = makeLeg({
	from: transfer.name, fromExtId: transfer.extId, to: destination.name, toExtId: destination.extId,
	departure: '2026-12-14T19:13:00+01:00', arrival: '2026-12-14T19:52:00+01:00',
	product: 'ICE', line: 'ICE 1097', number: '1097',
})
const connection = makeConnection({ legs: [flx, ice], changes: 1, departure: flx.departure, arrival: ice.arrival, price: null, refreshToken: 'full' })
const onward = makeConnection({ legs: [ice], departure: ice.departure, arrival: ice.arrival, refreshToken: 'ice', changes: 0, price: 17.99 })
const trip = { ...makeOperatorTrip({
	providerId: 'flix', operator: 'FlixTrain', departure: flx.departure, arrival: flx.arrival, departureStation: origin.name,
	arrivalStation: transfer.name, departureStopId: 'b', arrivalStopId: 'h', changes: 0, price: 43.38,
}), flixTrain: { trainNumber: '1237' } }
const options = defaultFareOptions()
const fee: FareOffer = {
	name: 'Super Sparpreis', price: 17.99, partial: false, firstClass: false, requiresSecondClassTicket: false,
	bahncardSaving: null, isBahnCardOffer: false, conditions: ['Zugbindung'], regionalEvidence: { itinerary: fareQuoteItinerary(onward),
		currency: 'EUR', partyKey: JSON.stringify(options.travellers), coverageKnown: true, classKnown: true, explicitlyUnavailable: false, conditions: [] },
}
const pool = { run: <T>(fn: () => Promise<T>) => fn(), spacing: () => 0 }
const setup = () => {
	const api = makeDbApi({ locations: vi.fn(async () => [transfer]), journeysAt: vi.fn(async () => [onward]), fareLadder: vi.fn(async () => [fee]) })
	const provider = createFlixProvider(vi.fn())
	provider.serves = () => ({ providerId: 'flix' })
	provider.day = vi.fn(async () => [trip])
	provider.bookingLink = () => ({ href: 'https://shop.flixbus.de/search', precision: 'route-day' })
	return { api, provider, connection, origin, destination, options, pool }
}

const regional = { ...ice, product: 'REGIONAL', line: 'RE 9', category: 'RE', number: '9' }
const onwardRegional = { ...onward, legs: [regional], firstClass: false }
const ticketHolder = { ...options.travellers[0], deutschlandTicket: true }
const regionalSetup = (allCovered = false) => {
	const input = setup()
	input.connection = { ...connection, legs: [flx, regional] }
	input.options = { ...options, travellers: allCovered ? [ticketHolder] : [ticketHolder, options.travellers[0]] }
	input.api.journeysAt.mockResolvedValue([onwardRegional])
	input.api.fareLadder.mockResolvedValue([{ ...fee, regionalEvidence: {
		...fee.regionalEvidence!, itinerary: fareQuoteItinerary(onwardRegional),
	} }])
	vi.mocked(input.provider.day).mockResolvedValue([{ ...trip, price: allCovered ? 43.38 : 86.76 }])
	return input
}

describe('selected mixed ticket purchase', () => {
	it('prices both matching movements separately and retains the 16-minute transfer', async () => {
		const quote = await loadFlixBooking(setup())
		expect(quote.independent?.price).toBe(61.37)
		expect(quote.independent?.changeMinutes).toBe(16)
		expect(quote.independent?.db?.href).toContain('www.bahn.de')
	})

	it('checks the exact restricted train for holders, then prices only the uncovered adult on DB', async () => {
		const input = regionalSetup()
		const quote = await loadFlixBooking(input)
		expect(quote.independent).toMatchObject({
			price: 104.75, flix: { price: 86.76 }, db: { price: 17.99, coveredHolders: 1 },
		})
		expect(input.provider.day).toHaveBeenCalledWith(
			expect.anything(), '2026-12-14', expect.objectContaining({ travellers: input.options.travellers }),
		)
		expect(input.api.journeysAt.mock.calls.map(call => call[3])).toEqual([
			expect.objectContaining({ deutschlandTicketOnly: true, travellers: [ticketHolder] }),
			expect.objectContaining({ deutschlandTicketOnly: false, travellers: options.travellers }),
		])
		expect(input.api.fareLadder).toHaveBeenCalledExactlyOnceWith(
			'ice', ice.departure, expect.objectContaining({ travellers: options.travellers }),
		)
		expect(quote.independent?.db?.href).toContain('dltv=false')
	})

	it('shows a proved included DB leg with no purchase link or additional DB fare requests', async () => {
		const input = regionalSetup(true)
		const quote = await loadFlixBooking(input)
		expect(quote.independent).toMatchObject({
			price: 43.38, changeMinutes: 16,
			db: { price: 0, name: 'Deutschlandticket', coveredHolders: 1, href: null },
		})
		expect(input.api.journeysAt).toHaveBeenCalledTimes(1)
		expect(input.api.fareLadder).not.toHaveBeenCalled()
	})

	it.each([
		['wrong stop', [{ ...onwardRegional, legs: [{ ...regional, fromExtId: '8009999' }] }]],
		['wrong date', [{ ...onwardRegional, departure: '2026-12-15T19:13:00+01:00' }]],
		['wrong train', [{ ...onwardRegional, legs: [{ ...regional, number: '177' }] }]],
		['wrong class', [{ ...onwardRegional, firstClass: true }]],
		['contradictory class', [onwardRegional, { ...onwardRegional, firstClass: true }]],
		['partial', [{ ...onwardRegional, hasPartialPrice: true }]],
	])('does not subtract holders after restricted DB evidence with %s', async (_label, restricted) => {
		const input = regionalSetup(true)
		input.api.journeysAt.mockResolvedValueOnce(restricted)
		input.api.fareLadder.mockResolvedValueOnce([{ ...fee, regionalEvidence: {
			...fee.regionalEvidence!, itinerary: fareQuoteItinerary(onwardRegional),
			partyKey: JSON.stringify(input.options.travellers),
		} }])
		const quote = await loadFlixBooking(input)
		expect(quote.independent?.db).toMatchObject({ price: 17.99, href: expect.any(String) })
		expect(quote.independent?.db?.coveredHolders).toBeUndefined()
		expect(input.api.journeysAt).toHaveBeenCalledTimes(2)
	})

	it('does not probe an ineligible ICE segment for restricted coverage', async () => {
		const input = setup()
		input.options = { ...options, travellers: [ticketHolder] }
		input.api.fareLadder.mockResolvedValue([{ ...fee, regionalEvidence: {
			...fee.regionalEvidence!, partyKey: JSON.stringify(input.options.travellers),
		} }])
		await expect(loadFlixBooking(input)).resolves.toMatchObject({
			independent: { price: 61.37, db: { price: 17.99 } },
		})
		expect(input.api.journeysAt).toHaveBeenCalledExactlyOnceWith(
			transfer.id, destination.id, '2026-12-14T19:13:00', expect.objectContaining({ deutschlandTicketOnly: false }),
		)
	})
	it.each(['missing Flix', 'missing ICE', 'wrong train', 'unavailable fare', 'wrong party'])('withholds the two-ticket action for %s', async mode => {
		const input = setup()
		if (mode === 'missing Flix') input.provider.day = async () => []
		if (mode === 'missing ICE') input.api.journeysAt.mockResolvedValue([])
		if (mode === 'wrong train') input.api.journeysAt.mockResolvedValue([{ ...onward, legs: [{ ...ice, number: '177' }] }])
		if (mode === 'unavailable fare') input.api.fareLadder.mockResolvedValue([{ ...fee, regionalEvidence: { ...fee.regionalEvidence!, explicitlyUnavailable: true } }])
		if (mode === 'wrong party') input.options = { ...options, travellers: [...options.travellers, { type: 'HUND', bahncard: null }] }
		expect((await loadFlixBooking(input)).independent).toBeNull()
	})

	it('prices a family party (adult + child) across FlixTrain and DB', async () => {
		const input = setup()
		input.options = {
			...options,
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KIND', bahncard: null },
			],
		}
		input.api.fareLadder.mockResolvedValue([{
			...fee,
			regionalEvidence: { ...fee.regionalEvidence!, partyKey: JSON.stringify(input.options.travellers) },
		}])
		vi.mocked(input.provider.day).mockResolvedValue([{ ...trip, price: 85.37 }])
		const quote = await loadFlixBooking(input)
		expect(quote.independent).toMatchObject({
			price: 103.36,
			flix: { price: 85.37 },
			db: { price: 17.99 },
		})
	})
})
