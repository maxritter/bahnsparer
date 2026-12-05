import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createVendoFareApi } from '../../src/lib/db-vendo-fares.js'
import { regionalTicketOptions, regionalTicketValidityLabel } from '../../src/lib/regional-ticket-recommendations.js'
import { fareQuoteItinerary, defaultFareOptions } from '../../src/lib/types.js'

import { REGIONAL_TICKET_STATES, REGIONAL_TICKET_PRODUCTS } from '../../src/lib/regional-ticket-catalog.js'

const recorded = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../fixtures/regional/bayern-recon.json'), 'utf8')
const journey = async () => {
	const raw = JSON.parse(recorded)
	const api = createVendoFareApi({ transport: async request => ({ status: 200,
		body: request.url.endsWith('/fahrplan') ? JSON.stringify({ verbindungen: [raw] }) : recorded,
	}) })
	const options = defaultFareOptions()
	const [connection] = await api.journeysAt('from', 'to', '2026-10-07T10:00:00', options)
	const offers = await api.fareLadder('ctx', connection.departure, options)
	return { connection, options, offers }
}

describe('regional ticket recommendations', () => {
	it('offers the complete Bayern day ticket for its exact quoted regional journey', async () => {
		const request = await journey()
		const result = regionalTicketOptions([{ ...request, direction: 'outbound' }])
		expect(result.kind).toBe('ready')
		expect(result.offers).toEqual(expect.arrayContaining([
			expect.objectContaining({ price: 34, product: expect.objectContaining({ name: 'Bayern-Ticket' }), directions: ['outbound'] }),
		]))
	})
	it.each(['missing evidence', 'wrong movement', 'partial price', 'upgrade', 'unavailable', 'wrong currency', 'wrong party', 'nonfinite price', 'unknown coverage', 'unknown class'])('does not recommend %s', async fault => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		if (fault === 'missing evidence') quote.regionalEvidence = undefined
		if (fault === 'wrong movement') quote.regionalEvidence!.itinerary!.legs[0].toExtId = 'elsewhere'
		if (fault === 'partial price') quote.partial = true
		if (fault === 'upgrade') quote.requiresSecondClassTicket = true
		if (fault === 'unavailable') quote.regionalEvidence!.explicitlyUnavailable = true
		if (fault === 'wrong currency') quote.regionalEvidence!.currency = 'USD'
		if (fault === 'wrong party') quote.regionalEvidence!.partyKey = 'another party'
		if (fault === 'nonfinite price') quote.price = Number.NaN
		if (fault === 'unknown coverage') Object.assign(quote.regionalEvidence!, { coverageKnown: false })
		if (fault === 'unknown class') Object.assign(quote.regionalEvidence!, { classKnown: false })
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
	})

	it('counts a confirmed day ticket only once across both exact directions', async () => {
		const outbound = await journey()
		const quote = outbound.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		const inbound = structuredClone(outbound.connection)
		inbound.departure = '2026-10-07T18:00:00+02:00'
		inbound.arrival = '2026-10-07T19:00:00+02:00'
		inbound.legs = inbound.legs.map(leg => ({ ...leg, fromExtId: leg.toExtId, toExtId: leg.fromExtId,
			departure: inbound.departure, arrival: inbound.arrival }))
		const returnQuote = structuredClone(quote)
		returnQuote.regionalEvidence!.itinerary = fareQuoteItinerary(inbound)
		const result = regionalTicketOptions([
			{ ...outbound, offers: [quote], direction: 'outbound' },
			{ connection: inbound, options: outbound.options, offers: [returnQuote], direction: 'inbound' },
		])
		expect(result.offers).toHaveLength(1)
		expect(result.offers[0]).toMatchObject({ price: 34, directions: ['outbound', 'inbound'] })
		expect(regionalTicketValidityLabel(result.offers[0])).toBe('07.10. 09:00 \u2013 08.10. 03:00')
		inbound.arrival = '2026-10-08T03:01:00+02:00'
		inbound.legs[0].arrival = inbound.arrival
		returnQuote.regionalEvidence!.itinerary = fareQuoteItinerary(inbound)
		const late = regionalTicketOptions([{ connection: inbound, options: outbound.options, offers: [returnQuote], direction: 'inbound' }])
		expect(late.offers).toHaveLength(0)
	})

	it('keeps the quoted group price and rejects unknown extra paid travellers', async () => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		request.options.travellers = Array.from({ length: 5 }, () => ({ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false }))
		quote.regionalEvidence!.partyKey = JSON.stringify(request.options.travellers)
		quote.price = 74
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers[0].price).toBe(74)
		request.options.travellers.push({ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false })
		quote.regionalEvidence!.partyKey = JSON.stringify(request.options.travellers)
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
	})

	it('covers every Bundesland with official products and no stored fare prices', () => {
		expect(REGIONAL_TICKET_STATES).toHaveLength(16)
		for (const [state] of REGIONAL_TICKET_STATES) {
			const products = REGIONAL_TICKET_PRODUCTS.filter(p => p.states.includes(state))
			expect(products.length).toBeGreaterThan(0)
			expect(products.every(p => p.infoUrl.startsWith('https://www.bahn.de/angebot/'))).toBe(true)
		}
		expect(REGIONAL_TICKET_PRODUCTS.filter(p => p.states.includes('HB')).map(p => p.name)).toContain('Niedersachsen-Ticket')
		expect(REGIONAL_TICKET_PRODUCTS.filter(p => p.states.includes('NW')).map(p => p.name)).toEqual(['24hTicket NRW Single', '24hTicket NRW 5 Personen'])
	})

	it.each([
		['Baden-W\u00fcrttemberg-Ticket', '2026-10-07T08:00:00+02:00', '2026-10-07T09:00:00+02:00', 'G\u00fcltig am 07.10.2026', true],
		['Niedersachsen-Ticket', '2026-10-07T08:00:00+02:00', '2026-10-07T09:00:00+02:00', 'G\u00fcltig am 07.10.2026', true],
		['Bayern-Ticket', '2026-10-07T08:00:00+02:00', '2026-10-07T09:00:00+02:00', 'Gilt am 07.10.2026 ab 9:00-3:00 Uhr des Folgetages', false],
		['Hessenticket', '2026-10-08T03:30:00+02:00', '2026-10-08T04:30:00+02:00', 'G\u00fcltig am 07.10.2026', true],
		['Brandenburg-Berlin-Ticket Nacht', '2026-10-08T05:00:00+02:00', '2026-10-08T06:00:00+02:00', 'G\u00fcltig am 07.10.2026', true],
		['Bayern-Ticket Nacht', '2026-10-08T05:00:00+02:00', '2026-10-08T06:30:00+02:00', 'G\u00fcltig am 07.10.2026', false],
		['24hTicket NRW Single', '2026-10-08T08:00:00+02:00', '2026-10-08T09:00:00+02:00', 'G\u00fcltig ab 7. Okt. 2026, 09:58', true],
		['24hTicket NRW Single', '2026-10-08T10:00:00+02:00', '2026-10-08T11:00:00+02:00', 'G\u00fcltig ab 7. Okt. 2026, 09:58', false],
		['Bayern-Ticket', '2026-10-07T11:00:00+02:00', '2026-10-07T12:00:00+02:00', 'Gilt am 07.99.2026 ab 9:00-3:00 Uhr des Folgetages', false],
	])('applies the actual %s window to %s', async (name, departure, arrival, condition, accepted) => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		quote.name = name
		quote.regionalEvidence!.conditions = [{ shortText: condition, longText: '', type: 'GUELTIGKEIT' }]
		request.connection.departure = departure
		request.connection.arrival = arrival
		request.connection.legs[0].departure = departure
		request.connection.legs[request.connection.legs.length - 1].arrival = arrival
		quote.regionalEvidence!.itinerary = fareQuoteItinerary(request.connection)
		const result = regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }])
		expect(result.offers.length > 0).toBe(accepted)
	})

	it.each(['ICE', 'NJ', 'bicycle', 'unproved supplement', 'unknown variant', 'hypothetical discount'])('does not confirm %s', async fault => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		if (fault === 'ICE') request.connection.legs[0].product = 'ICE'
		if (fault === 'NJ') { request.connection.legs[0].product = 'EC_IC'; request.connection.legs[0].category = 'NJ' }
		if (fault === 'bicycle') request.options.bikeCarriage = true
		if (fault === 'unproved supplement') quote.firstClass = true
		if (fault === 'unknown variant') quote.name = 'Bayern-Ticket unbekannte Erweiterung'
		if (fault === 'hypothetical discount') quote.bahncardSaving = 20
		quote.regionalEvidence!.itinerary = fareQuoteItinerary(request.connection)
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
	})

	it.each([['niedersachsen', 'Niedersachsen-Ticket', 29], ['nrw', '24hTicket NRW Single', 39.8], ['hessen', 'Hessenticket', 43.5]])('accepts the actual recorded %s offer', async (fixture, name, price) => {
		const body = readFileSync(join(dirname(fileURLToPath(import.meta.url)), `../fixtures/regional/${fixture}-recon.json`), 'utf8')
		const raw = JSON.parse(body)
		const fahrplan = fixture === 'hessen' ? readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../fixtures/regional/hessen-fahrplan.json'), 'utf8') : JSON.stringify({ verbindungen: [raw] })
		const api = createVendoFareApi({ transport: async request => ({ status: 200,
			body: request.url.endsWith('/fahrplan') ? fahrplan : body,
		}) })
		const options = defaultFareOptions()
		const [connection] = await api.journeysAt('from', 'to', '2026-10-07T10:00:00', options)
		const offers = await api.fareLadder('ctx', connection.departure, options)
		const result = regionalTicketOptions([{ connection, options, offers, direction: 'outbound' }])
		expect(result.offers).toEqual(expect.arrayContaining([expect.objectContaining({price, product: expect.objectContaining({name})})]))
	})

	it('accepts only the documented central IC segment for central tickets', async () => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		quote.name = 'Sachsen-Ticket'
		request.connection.legs[0] = { ...request.connection.legs[0], product: 'EC_IC', category: 'IC',
			from: 'Erfurt Hbf', to: 'Gera Hbf', fromExtId: '8010101', toExtId: '8010125' }
		quote.regionalEvidence!.itinerary = fareQuoteItinerary(request.connection)
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(1)
		quote.name = 'Bayern-Ticket'
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
	})

	it('uses a supported full first-class ticket, never a class supplement', async () => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && o.firstClass)!
		request.connection.firstClass = true
		request.options.firstClass = true
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers[0].firstClass).toBe(true)
		quote.requiresSecondClassTicket = true
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
	})

	it('does not assume NRW family relationships beyond the supported party size', async () => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		quote.name = '24hTicket NRW 5 Personen'
		request.options.travellers = [{type: 'ERWACHSENER', bahncard: null}, ...Array.from({length: 5}, () => ({type: 'KIND' as const, bahncard: null}))]
		quote.regionalEvidence!.partyKey = JSON.stringify(request.options.travellers)
		expect(regionalTicketOptions([{...request, offers: [quote], direction: 'outbound'}]).offers).toHaveLength(0)
	})

	it('keeps an increasing same-hour validity range on its stated day', async () => {
		const request = await journey()
		const quote = request.offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		quote.regionalEvidence!.conditions = [{ shortText: 'G\u00fcltig am 07.10.2026 von 09:00 bis 09:30', longText: '', type: 'GUELTIGKEIT' }]
		expect(regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }]).offers).toHaveLength(0)
		request.connection.departure = '2026-10-07T09:05:00+02:00'
		request.connection.arrival = '2026-10-07T09:20:00+02:00'
		request.connection.legs[0].departure = request.connection.departure
		request.connection.legs[0].arrival = request.connection.arrival
		quote.regionalEvidence!.itinerary = fareQuoteItinerary(request.connection)
		const result = regionalTicketOptions([{ ...request, offers: [quote], direction: 'outbound' }])
		expect(result.offers).toHaveLength(1)
		expect(regionalTicketValidityLabel(result.offers[0])).toBe('07.10. 09:00 \u2013 07.10. 09:30')
	})

	it('interprets unzoned DB timetable timestamps as Berlin time on a device abroad', async () => {
		const request = await journey()
		const quote = request.offers.find(o=>o.name==='Bayern-Ticket'&&!o.firstClass)!
		request.connection.departure = request.connection.departure.replace('+02:00','')
		request.connection.arrival = request.connection.arrival.replace('+02:00','')
		request.connection.legs.forEach(leg=> {leg.departure=leg.departure.replace('+02:00','');leg.arrival=leg.arrival.replace('+02:00','')})
		const previous=process.env.TZ
		process.env.TZ='America/New_York'
		try {expect(regionalTicketOptions([{...request,offers:[quote],direction:'outbound'}]).offers).toHaveLength(1)}
		finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous}
	})

})
