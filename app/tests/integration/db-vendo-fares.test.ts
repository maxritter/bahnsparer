import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createVendoFareApi } from '../../src/lib/db-vendo-fares.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import { makeFareOptions } from '../support/factories.js'
import type { Transport } from '../../src/lib/types.js'

const CONNECTION = {
	angebote: {
		preise: {
			istTeilpreis: false,
			gesamt: { klasse: 'KLASSE_2', ab: { waehrung: 'EUR', betrag: 54.99 } },
		},
	},
	verbindung: {
		kontext: '\u00b6HKI\u00b6connection',
		reiseDauer: 14_640,
		umstiegeAnzahl: 0,
		auslastungsInfos: [
			{ klasse: 'KLASSE_1', stufe: 1 },
			{ klasse: 'KLASSE_2', stufe: 2 },
		],
		serviceDays: [{ planungsZeitraumEnde: '2026-12-12', regular: 't\u00e4glich' }],
		verbindungsAbschnitte: [{
			typ: 'FAHRZEUG',
			abgangsDatum: '2026-09-05T08:11:00+02:00',
			ankunftsDatum: '2026-09-05T12:15:00+02:00',
			abgangsOrt: { name: 'K\u00f6ln Hbf', evaNr: '8000207', locationId: 'A=1@L=8000207@' },
			ankunftsOrt: { name: 'Hamburg Hbf', evaNr: '8002549', locationId: 'A=1@L=8002549@' },
			produktGattung: 'ICE',
			kurztext: 'ICE',
			mitteltext: 'ICE 616',
			zugNummer: '616',
			richtung: 'Hamburg-Altona',
			weiterfahrtAmGleichenBahnsteig: false,
			auslastungsInfos: [{ klasse: 'KLASSE_2', stufe: 2 }],
			attributNotizen: [
				{ key: 'BR', text: 'Bordrestaurant' },
				{ key: 'OP', text: 'DB Fernverkehr AG' },
			],
			halte: [{
				abgangsDatum: '2026-09-05T08:11:00+02:00',
				gleis: '4',
				ort: { name: 'K\u00f6ln Hbf', evaNr: '8000207', locationId: 'A=1@L=8000207@' },
			}, {
				ankunftsDatum: '2026-09-05T12:15:00+02:00',
				gleis: '8',
				ort: { name: 'Hamburg Hbf', evaNr: '8002549', locationId: 'A=1@L=8002549@' },
			}],
		}],
	},
}

describe('DB Navigator fare fallback', () => {
	it('keeps the itinerary but refuses a Flix timetable price on both mobile endpoints', async () => {
		const flix = structuredClone(CONNECTION)
		flix.verbindung.verbindungsAbschnitte[0].mitteltext = 'FLX 616'
		const transport = vi.fn<Transport>(async request => ({
			status: 200,
			body: JSON.stringify(request.url.endsWith('tagesbestpreis') ? {
				tagesbestPreisIntervalle: [{
					angebotsPreis: { waehrung: 'EUR', betrag: 54.99 },
					istBestpreis: true,
					verbindungen: [flix],
				}],
			} : { verbindungen: [flix] }),
		}))
		const api = createVendoFareApi({ transport })
		const day = await api.bestPriceForDay('a', 'b', '2026-09-05', defaultFareOptions())
		expect(day.intervals[0]).toMatchObject({ price: null, isBest: false })
		const [journey] = await api.journeysAt('a', 'b', '2026-09-05T08:00:00', defaultFareOptions())
		expect(journey).toMatchObject({ price: null, fareQuotedPrice: 54.99, legs: [{ line: 'FLX 616' }] })
		expect(transport).toHaveBeenCalledTimes(2)
	})

	it('keeps the requested first class on a Vendo class mix without making it eligible', async () => {
		const flix = structuredClone(CONNECTION)
		flix.verbindung.verbindungsAbschnitte[0].mitteltext = 'FLX 616'
		flix.angebote.preise.gesamt.klasse = 'KLASSENMIX'
		const api = createVendoFareApi({ transport: async () => ({
			status: 200,
			body: JSON.stringify({ verbindungen: [flix] }),
		}) })
		const [journey] = await api.journeysAt('a', 'b', '2026-09-05T08:00:00', {
			...defaultFareOptions(), firstClass: true,
		})
		expect(journey).toMatchObject({ firstClass: true, price: null, fareQuotedPrice: 54.99 })
	})

	it('rejects explicit mixed class in a restricted Vendo timetable without hiding ordinary results', async () => {
		const mixed = structuredClone(CONNECTION)
		Object.assign(mixed.verbindung.verbindungsAbschnitte[0], {
			mitteltext: 'RE 9', kurztext: 'RE', zugNummer: '9', produktGattung: 'REGIONAL',
		})
		mixed.angebote.preise.gesamt.klasse = 'KLASSENMIX'
		const api = createVendoFareApi({ transport: async () => ({
			status: 200,
			body: JSON.stringify({ verbindungen: [mixed] }),
		}) })
		const at = '2026-09-05T08:00:00'
		const options = defaultFareOptions()
		await expect(api.journeysAt('a', 'b', at, options)).resolves.toHaveLength(1)
		await expect(api.journeysAt('a', 'b', at, { ...options, deutschlandTicketOnly: true })).resolves.toEqual([])
	})

	it('does not turn a nested Vendo carrier-chain child into a whole fare', async () => {
		const transport = vi.fn<Transport>(async () => ({ status: 200, body: JSON.stringify({
			angebote: { angebotsCluster: [{
				klammerTyp: 'REISEKETTE',
				angebote: [{
					reisePosition: { name: 'DB Super Sparpreis', preis: { betrag: 17.99, waehrung: 'EUR' } },
					lupKategorien: { klasse: 'KLASSE_2' },
				}],
			}] },
		}) }))
		const api = createVendoFareApi({ transport })
		await expect(api.fareLadder('ctx', '2026-09-05T08:11:00', defaultFareOptions())).resolves.toEqual([])
	})

	it('reads the recorded BahnCard discount beneath streichpreis and labels only discounted fares', async () => {
		const body = readFileSync('tests/fixtures/recon-bahncard-discount.json', 'utf8')
		const transport = vi.fn<Transport>(async () => ({ status: 200, body }))
		const offers = await createVendoFareApi({ transport }).fareLadder('recorded', '2026-10-23T14:38:00', {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC25_2' }, { type: 'KIND', bahncard: null }],
		})
		expect(offers.find(offer => offer.name === 'Super Sparpreis' && !offer.firstClass)).toMatchObject({
			price: 50.24, bahncardSaving: 16.75, bahncardRequirement: 'BahnCard 25',
		})
		expect(offers.find(offer => offer.name === 'Super Sparpreis' && offer.firstClass)).toMatchObject({
			price: 98.99, bahncardSaving: null,
		})
		expect(offers.filter(offer => offer.firstClass).every(offer => offer.bahncardRequirement === undefined)).toBe(true)
		expect(offers).toHaveLength(6)
	})

	it('uses the mobile station endpoint and keeps a stable fare location id', async () => {
		const transport = vi.fn<Transport>(async () => ({
			status: 200,
			body: JSON.stringify([{
				name: 'Z\u00fcrich HB',
				evaNr: '8503000',
				locationId: 'A=1@O=Z\u00fcrich HB@L=8503000@p=1@i=volatile@',
				coordinates: { latitude: 47.37818, longitude: 8.54019 },
			}]),
		}))
		const [station] = await createVendoFareApi({ transport }).locations('Z\u00fcrich')

		expect(new URL(transport.mock.calls[0][0].url).pathname).toBe('/mob/location/search')
		expect(transport.mock.calls[0][0].headers?.['Content-Type']).toBe(
			'application/x.db.vendo.mob.location.v3+json',
		)
		expect(station).toMatchObject({
			id: 'A=1@O=Z\u00fcrich HB@L=8503000@',
			extId: '8503000',
			name: 'Z\u00fcrich HB',
			lat: 47.37818,
			lon: 8.54019,
		})
	})

	it('maps the full search options and parses complete mobile day fares', async () => {
		const transport = vi.fn<Transport>(async () => ({
			status: 200,
			body: JSON.stringify({
				tagesbestPreisIntervalle: [{
					intervallAb: '2026-09-05T07:00:00+02:00',
					intervallBis: '2026-09-05T10:00:00+02:00',
					angebotsPreis: { waehrung: 'EUR', betrag: 54.99 },
					istBestpreis: true,
					istTeilpreis: false,
					verbindungen: [CONNECTION],
				}],
			}),
		}))
		const options = makeFareOptions({
			arriveBy: true,
			bikeCarriage: true,
			maxTransfers: 1,
			minTransferMinutes: 20,
			products: ['ICE', 'REGIONAL'],
			travellers: [{ type: 'KIND', age: 12, bahncard: 'BC25_2' }],
			via: [{ id: 'A=1@L=8000152@', name: 'Hannover Hbf', dwellMinutes: 30 }],
		})
		const result = await createVendoFareApi({ transport }).bestPriceForDay(
			'A=1@L=8000207@', 'A=1@L=8002549@', '2026-09-05', options,
		)
		const request = JSON.parse(transport.mock.calls[0][0].body as string)

		expect(request.reiseHin.wunsch).toMatchObject({
			verkehrsmittel: ['HOCHGESCHWINDIGKEITSZUEGE', 'NAHVERKEHRSONSTIGEZUEGE'],
			zeitWunsch: { reiseDatum: '2026-09-05T00:00:00', zeitPunktArt: 'ANKUNFT' },
			fahrradmitnahme: true,
			minUmstiegsdauer: 20,
			maxUmstiege: 1,
			viaLocations: [{ locationId: 'A=1@L=8000152@', minUmstiegsdauer: 30 }],
		})
		expect(request.reisendenProfil.reisende).toEqual([{
			reisendenTyp: 'FAMILIENKIND',
			ermaessigungen: ['BAHNCARD25 KLASSE_2'],
			alter: 12,
		}])
		expect(result.lastBookableDay).toBe('2026-12-12')
		expect(result.intervals[0]).toMatchObject({ price: 54.99, isBest: true, partial: false })
		expect(result.intervals[0].connections[0]).toMatchObject({
			price: 54.99,
			changes: 0,
			hasPartialPrice: false,
			refreshToken: '\u00b6HKI\u00b6connection',
			occupancy: { first: 1, second: 2 },
		})
		expect(result.intervals[0].connections[0].legs[0]).toMatchObject({
			line: 'ICE 616',
			product: 'ICE',
			operator: 'DB Fernverkehr AG',
			amenities: ['Bordrestaurant'],
		})
	})

	it('requests and parses the mobile Teilstreckenpreis for a D-Ticket holder', async () => {
		const partial = structuredClone(CONNECTION)
		partial.angebote.preise.istTeilpreis = true
		partial.angebote.preise.gesamt.ab.betrag = 40.99
		const transport = vi.fn<Transport>(async () => ({
			status: 201,
			body: JSON.stringify({ verbindungen: [partial] }),
		}))

		const [result] = await createVendoFareApi({ transport }).journeysAt(
			'A=1@L=8000284@',
			'A=1@L=8000080@',
			'2026-09-19T07:32:00+02:00',
			defaultFareOptions(),
			{ deutschlandTicketOwned: true },
		)
		const request = JSON.parse(transport.mock.calls[0][0].body as string)

		expect(request.fahrverguenstigungen).toEqual({
			deutschlandTicketVorhanden: true,
			nurDeutschlandTicketVerbindungen: false,
		})
		expect(result).toMatchObject({ price: 40.99, hasPartialPrice: true })
	})


	it('preserves scheduled movement, currency and full conditions from mobile recon', async () => {
		const transport: Transport = vi.fn(async () => ({ status: 200, body: JSON.stringify({
			verbindung: CONNECTION.verbindung,
			angebote: { angebotsCluster: [{
				reisePosition: { name: 'Bayern-Ticket', preis: { betrag: 34, waehrung: 'EUR' },
					konditionen: [{ textKurz: 'Geltungsdauer', details: 'Gilt am 07.10.2026 ab 9:00-3:00 Uhr des Folgetages', typ: 'GUELTIGKEIT' }],
					angebotAbgelaufen: true },
				lupKategorien: { klasse: 'KLASSE_2' },
			}] },
		}) }))
		const [offer] = await createVendoFareApi({ transport }).fareLadder('ctx', '2026-09-05T08:11:00', defaultFareOptions())
		expect(offer.regionalEvidence).toMatchObject({
			itinerary: { legs: [{ fromExtId: '8000207', toExtId: '8002549', number: '616' }] },
			currency: 'EUR', explicitlyUnavailable: true,
			conditions: [{ shortText: 'Geltungsdauer', longText: 'Gilt am 07.10.2026 ab 9:00-3:00 Uhr des Folgetages', type: 'GUELTIGKEIT' }],
		})
	})

	it('reads exact fare products and upgrade conditions from mobile recon', async () => {
		const transport = vi.fn<Transport>(async () => ({
			status: 200,
			body: JSON.stringify({
				angebote: {
					angebotsCluster: [{
						angebotsSubCluster: [{
							angebotsPositionen: [{
								einfacheFahrt: {
									standard: {
										reisePosition: {
											reisePosition: {
												name: 'NRWupgrade1.KlasseFahrt',
												preis: { waehrung: 'EUR', betrag: 12.9 },
												konditionen: [{
													textKurz: 'G\u00fcltig nur mit einem Deutschland-Ticket',
												}],
											},
											teilpreisInformationen: [],
											lupKategorien: { klasse: 'KLASSE_1' },
										},
									},
								},
							}],
						}],
					}],
				},
			}),
		}))
		const [offer] = await createVendoFareApi({ transport }).fareLadder(
			'\u00b6HKI\u00b6connection', '2026-09-05T08:11:00', { ...defaultFareOptions(), firstClass: true },
		)

		expect(offer).toMatchObject({
			name: 'NRWupgrade1.KlasseFahrt',
			firstClass: true,
			price: 12.9,
			partial: false,
			requiresSecondClassTicket: true,
			acceptsDeutschlandTicketAsBase: true,
			isBahnCardOffer: false,
		})
	})

	it('clears cookies once via onBlocked and retries when Vendo returns 452 OPS_BLOCKED', async () => {
		let calls = 0
		let cleared = 0
		const transport = vi.fn<Transport>(async () => {
			calls++
			return calls === 1
				? { status: 452, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
				: { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
		})
		const api = createVendoFareApi({
			transport,
			retries: 0,
			onBlocked: async () => { cleared++; return true },
		})

		await expect(api.bestPriceForDay('a', 'b', '2026-09-05', defaultFareOptions()))
			.resolves.toMatchObject({ isoDay: '2026-09-05', intervals: [] })
		expect(cleared).toBe(1)
		expect(calls).toBe(2)
	})

	it('surfaces BlockedError without looping when Vendo remains blocked after onBlocked', async () => {
		let cleared = 0
		const transport = vi.fn<Transport>(async () => ({
			status: 452,
			body: '{"status":"ERROR","code":"OPS_BLOCKED"}',
		}))
		const api = createVendoFareApi({
			transport,
			retries: 0,
			onBlocked: async () => { cleared++; return true },
		})

		await expect(api.bestPriceForDay('a', 'b', '2026-09-05', defaultFareOptions()))
			.rejects.toMatchObject({ name: 'BlockedError' })
		expect(cleared).toBe(1)
		expect(transport).toHaveBeenCalledTimes(2)
	})
})
