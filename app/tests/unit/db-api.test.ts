import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDbApi, toShortLid } from '../../src/lib/db-api.js'
import { fareLadderOf, parseOffer } from '../../src/lib/db-api-offers.js'
import { createVendoFareApi } from '../../src/lib/db-vendo-fares.js'
import { defaultFareOptions, type Transport } from '../../src/lib/types.js'

describe('toShortLid', () => {
	// int.bahn.de appends the "@p=<ts>@i=<id>@" pair; both markers come off.
	it('strips the int.bahn.de @p=/@i= suffix', () => {
		expect(toShortLid('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@p=1786389767@i=U008065969@'))
			.toBe('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@')
	})

	// Regression: the Vendo nearby endpoint appends "@i=" WITHOUT a preceding "@p=".
	// The old anchored @p=..@i=..@$ regex left the "@i=" in place, producing an id
	// int.bahn.de's fare API does not accept (measured 2026-08-12).
	it('strips a standalone @i= that has no preceding @p=', () => {
		expect(toShortLid('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@i=U008065969@'))
			.toBe('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@')
	})

	it('leaves an already-clean id unchanged', () => {
		const clean = 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@'
		expect(toShortLid(clean)).toBe(clean)
	})

	// The two id shapes for the same station must collapse to the same value, or a
	// geo-picked station would not match one searched by name.
	it('collapses the Vendo and int.bahn.de shapes to the same id', () => {
		const base = 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@'
		const vendo = 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@i=U008065969@'
		const intb = 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@p=1786389767@i=U008065969@'
		expect(toShortLid(vendo)).toBe(base)
		expect(toShortLid(intb)).toBe(base)
	})
})

describe('DB Navigator share import', () => {
	it('resolves the shared id and returns the exact connection from recon', async () => {
		const requests: Parameters<Transport>[0][] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request)
			if (request.method === 'GET') {
				return {
					status: 200,
					body: JSON.stringify({
						startOrt: 'Gifhorn',
						zielOrt: 'Hannover Hbf',
						hinfahrtDatum: '2026-07-17T13:31:00',
						hinfahrtRecon: 'shared-recon-token',
					}),
				}
			}
			return {
				status: 200,
				body: JSON.stringify({ verbindungen: [{
					ctxRecon: 'resolved-recon-token',
					umstiegsAnzahl: 0,
					verbindungsDauerInSeconds: 2400,
					verbindungsAbschnitte: [{
						startHalt: { name: 'Gifhorn', abfahrt: { sollzeit: '2026-07-17T13:31:00' } },
						zielHalt: { name: 'Hannover Hbf', ankunft: { sollzeit: '2026-07-17T14:11:00' } },
						verkehrsmittel: { produktGattung: 'RE', kategorie: 'RE', name: 'RE 83518', nummer: '83518' },
						halte: [],
					}],
				}] }),
			}
		})
		const api = createDbApi({ transport, retries: 0 })
		const id = '918899f1-7080-416f-895a-f336adf7295f'

		const result = await api.journeyFromShare(
			`Reise teilen: https://www.bahn.de/buchung/start?vbid=${id}`,
			defaultFareOptions(),
		)

		expect(result?.departure).toBe('2026-07-17T13:31:00')
		expect(result?.arrival).toBe('2026-07-17T14:11:00')
		expect(result?.refreshToken).toBe('resolved-recon-token')
		expect(requests[0].url).toBe(`https://int.bahn.de/web/api/angebote/verbindung/${id}`)
		expect(JSON.parse(requests[1].body ?? '{}')).toMatchObject({
			ctxRecon: 'shared-recon-token',
			anfrageZeitpunkt: '2026-07-17T13:31:00',
		})
	})
})

describe('DB seat-reservation reference quote', () => {
	it('reads the exact bookable reservation fee instead of the zero-euro inventory record', async () => {
		const requests: Parameters<Transport>[0][] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request)
			return {
				status: 200,
				body: JSON.stringify({ verbindungen: [{
					hasTeilpreis: false,
					verbindungsAbschnitte: [{
						startHalt: { extId: '8098160', abfahrt: { sollzeit: '2026-09-02T08:29:00' } },
						zielHalt: { extId: '8000261', ankunft: { sollzeit: '2026-09-02T13:08:00' } },
						verkehrsmittel: { kategorie: 'ICE', nummer: '505' },
					}],
					reiseAngebote: [{
						name: 'Sitzplatzreservierung',
						klasse: 'KLASSE_2',
						preis: { betrag: 5.5, waehrung: 'EUR' },
						hinfahrt: { sitzplatzAngebote: [{
							reservierungVerfuegbar: true,
							verbindungAusreserviert: false,
							angebot: {
								angebotsTyp: 'RESERVIERUNGSENTGELT',
								buchbarkeit: 'BUCHBAR',
								angebotAbgelaufen: false,
								preis: { betrag: 5.5, waehrung: 'EUR' },
							},
							abschnitte: [{
								angebot: {
									angebotsTyp: 'RESERVIERUNGSANGEBOT',
									preis: { betrag: 0, waehrung: 'EUR' },
								},
							}],
						}] },
					}],
				}] }),
			}
		})
		const client = createDbApi({ transport, retries: 0 })
		const options = defaultFareOptions()
		options.travellers.push({ type: 'ERWACHSENER', bahncard: null })
		const connection = {
			departure: '2026-09-02T08:29:00',
			arrival: '2026-09-02T13:08:00',
			refreshToken: 'reservation-recon',
			legs: [{
				category: 'ICE', number: '505', fromExtId: '8098160', toExtId: '8000261',
				departure: '2026-09-02T08:29:00', arrival: '2026-09-02T13:08:00',
			}],
		} as Parameters<NonNullable<typeof client.reservationPrice>>[0]

		await expect(client.reservationPrice?.(connection, options)).resolves.toBe(5.5)
		const body = JSON.parse(requests[0].body ?? '{}') as Record<string, unknown>
		expect(body).toMatchObject({
			ctxRecon: 'reservation-recon',
			anfrageZeitpunkt: '2026-09-02T08:29:00',
			reservierungsKontingenteVorhanden: true,
			autonomeReservierungOnly: true,
		})
		expect(body.reisende).toEqual([expect.objectContaining({ typ: 'ERWACHSENER', anzahl: 1 })])
	})

	it('reads DB\'s one fee for the whole journey when a regional feeder precedes the ICE', async () => {
		// DB sells one reservation per direction whatever the number of trains,
		// and prices it on the recon of the whole journey. Requiring exactly one
		// section threw that fee away on every Mindelheim-style connection.
		const transport: Transport = vi.fn(async () => ({
			status: 200,
			body: JSON.stringify({ verbindungen: [{
				hasTeilpreis: false,
				verbindungsAbschnitte: [{
					startHalt: { extId: '8098160', abfahrt: { sollzeit: '2026-09-02T06:36:00' } },
					zielHalt: { extId: '8000115', ankunft: { sollzeit: '2026-09-02T08:00:00' } },
					verkehrsmittel: { produktGattung: 'REGIONAL', kategorie: 'RE', nummer: '57' },
				}, {
					startHalt: { extId: '8000115', abfahrt: { sollzeit: '2026-09-02T08:07:00' } },
					zielHalt: { extId: '8000261', ankunft: { sollzeit: '2026-09-02T10:45:00' } },
					verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', nummer: '88' },
				}],
				reiseAngebote: [{
					name: 'Sitzplatzreservierung',
					klasse: 'KLASSE_2',
					preis: { betrag: 5.5, waehrung: 'EUR' },
					hinfahrt: { sitzplatzAngebote: [{
						reservierungVerfuegbar: true,
						verbindungAusreserviert: false,
						angebot: {
							angebotsTyp: 'RESERVIERUNGSENTGELT',
							buchbarkeit: 'BUCHBAR',
							angebotAbgelaufen: false,
							preis: { betrag: 5.5, waehrung: 'EUR' },
						},
					}] },
				}],
			}] }),
		}))
		const client = createDbApi({ transport, retries: 0 })
		const connection = {
			departure: '2026-09-02T06:36:00',
			arrival: '2026-09-02T10:45:00',
			refreshToken: 'reservation-recon',
			legs: [{
				product: 'REGIONAL', category: 'RE', number: '57', fromExtId: '8098160', toExtId: '8000115',
				departure: '2026-09-02T06:36:00', arrival: '2026-09-02T08:00:00',
			}, {
				product: 'WALK', category: null, number: null, fromExtId: '8000115', toExtId: '8000115',
				departure: '2026-09-02T08:00:00', arrival: '2026-09-02T08:04:00',
			}, {
				product: 'ICE', category: 'ICE', number: '88', fromExtId: '8000115', toExtId: '8000261',
				departure: '2026-09-02T08:07:00', arrival: '2026-09-02T10:45:00',
			}],
		} as Parameters<NonNullable<typeof client.reservationPrice>>[0]

		await expect(client.reservationPrice?.(connection, defaultFareOptions())).resolves.toBe(5.5)
		// A journey whose trains differ is somebody else's reservation.
		const other = { ...connection, legs: [connection.legs[0], connection.legs[1], { ...connection.legs[2], number: '89' }] }
		await expect(client.reservationPrice?.(other, defaultFareOptions())).resolves.toBeNull()
	})

	it('fails closed for a mismatched or conflicting reservation offer', async () => {
		const transport: Transport = vi.fn(async () => ({
			status: 200,
			body: JSON.stringify({ verbindungen: [{
				hasTeilpreis: false,
				verbindungsAbschnitte: [{
					startHalt: { extId: '8098160', abfahrt: { sollzeit: '2026-09-02T08:29:00' } },
					zielHalt: { extId: '8000261', ankunft: { sollzeit: '2026-09-02T13:08:00' } },
					verkehrsmittel: { kategorie: 'ICE', nummer: '999' },
				}],
				reiseAngebote: [{
					klasse: 'KLASSE_2',
					preis: { betrag: 5.5, waehrung: 'EUR' },
					hinfahrt: { sitzplatzAngebote: [{
						reservierungVerfuegbar: true,
						verbindungAusreserviert: false,
						angebot: {
							angebotsTyp: 'RESERVIERUNGSENTGELT',
							buchbarkeit: 'BUCHBAR',
							angebotAbgelaufen: false,
							preis: { betrag: 6.5, waehrung: 'EUR' },
						},
					}] },
				}],
			}] }),
		}))
		const client = createDbApi({ transport, retries: 0 })
		const connection = {
			departure: '2026-09-02T08:29:00',
			arrival: '2026-09-02T13:08:00',
			refreshToken: 'reservation-recon',
			legs: [{
				category: 'ICE', number: '505', fromExtId: '8098160', toExtId: '8000261',
				departure: '2026-09-02T08:29:00', arrival: '2026-09-02T13:08:00',
			}],
		} as Parameters<NonNullable<typeof client.reservationPrice>>[0]

		await expect(client.reservationPrice?.(connection, defaultFareOptions())).resolves.toBeNull()
	})
})

describe('journeysAt paging', () => {
	const journey = (departure: string, arrival: string) => ({
		umstiegsAnzahl: 0,
		verbindungsDauerInSeconds: 3600,
		angebotsPreis: { betrag: 20 },
		verbindungsAbschnitte: [{
			startHalt: { name: 'Frankfurt(Main)Hbf', abfahrt: { sollzeit: departure } },
			zielHalt: { name: 'Koeln Hbf', ankunft: { sollzeit: arrival } },
			verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', name: 'ICE 1', nummer: '1' },
			halte: [],
		}],
	})
	// About an hour per page, overlapping by one row, the last page crossing midnight.
	const pages = [
		{ verbindungen: [journey('2026-09-29T21:07:00', '2026-09-29T22:10:00'), journey('2026-09-29T21:43:00', '2026-09-29T22:50:00')], verbindungReference: { later: 'p2' } },
		{ verbindungen: [journey('2026-09-29T21:43:00', '2026-09-29T22:50:00'), journey('2026-09-29T22:32:00', '2026-09-29T23:40:00')], verbindungReference: { later: 'p3' } },
		{ verbindungen: [journey('2026-09-29T23:22:00', '2026-09-30T00:30:00'), journey('2026-09-30T00:10:00', '2026-09-30T01:20:00')], verbindungReference: { later: 'p4' } },
		{ verbindungen: [journey('2026-09-30T05:34:00', '2026-09-30T06:40:00')], verbindungReference: { later: 'p5' } },
	]
	const transportFor = (requests: Array<Record<string, unknown>>): Transport => vi.fn(async request => {
		const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
		requests.push(body)
		return { status: 200, body: JSON.stringify(pages[requests.length - 1]) }
	})

	it('reads one page unless later pages are asked for', async () => {
		const requests: Array<Record<string, unknown>> = []
		const client = createDbApi({ transport: transportFor(requests), retries: 0 })
		const found = await client.journeysAt('from', 'to', '2026-09-29T21:00:00', defaultFareOptions())
		expect(requests).toHaveLength(1)
		expect(found.map(connection => connection.departure)).toEqual(['2026-09-29T21:07:00', '2026-09-29T21:43:00'])
	})

	it('follows later pages once each, without duplicates, and stops after the day ends', async () => {
		const requests: Array<Record<string, unknown>> = []
		const client = createDbApi({ transport: transportFor(requests), retries: 0 })
		const found = await client.journeysAt('from', 'to', '2026-09-29T21:00:00', defaultFareOptions(), { laterPages: 12 })
		expect(requests.map(body => body.pagingReference)).toEqual([undefined, 'p2', 'p3'])
		expect(found.map(connection => connection.departure)).toEqual([
			'2026-09-29T21:07:00', '2026-09-29T21:43:00', '2026-09-29T22:32:00',
			'2026-09-29T23:22:00', '2026-09-30T00:10:00',
		])
	})

	it('reports each page as it lands and keeps them when a later page fails', async () => {
		const requests: Array<Record<string, unknown>> = []
		const transport: Transport = vi.fn(async request => {
			requests.push(JSON.parse(request.body ?? '{}') as Record<string, unknown>)
			if (requests.length === 2) return { status: 200, body: JSON.stringify(pages[1]) }
			if (requests.length > 2) throw new Error('offline')
			return { status: 200, body: JSON.stringify(pages[0]) }
		})
		const client = createDbApi({ transport, retries: 0 })
		const seen: number[] = []
		const found = await client.journeysAt('from', 'to', '2026-09-29T21:00:00', defaultFareOptions(), {
			laterPages: 12, onPage: connections => seen.push(connections.length),
		})
		expect(seen).toEqual([2, 3])
		expect(found).toHaveLength(3)
	})

	it('still fails when the first page fails', async () => {
		const client = createDbApi({ transport: vi.fn(async () => { throw new Error('offline') }), retries: 0 })
		await expect(client.journeysAt('from', 'to', '2026-09-29T21:00:00', defaultFareOptions(), { laterPages: 12 }))
			.rejects.toThrow()
	})

	it('pages the Vendo host through reiseHin.wunsch.context', async () => {
		const page1 = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'vendo-fahrplan-page1.json'), 'utf8')
		const page2 = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'vendo-fahrplan-page2.json'), 'utf8')
		const bodies: Array<{ reiseHin: { wunsch: { context?: string } } }> = []
		const transport: Transport = vi.fn(async request => {
			bodies.push(JSON.parse(request.body ?? '{}'))
			return { status: 200, body: bodies.length === 1 ? page1 : page2 }
		})
		const vendo = createVendoFareApi({ transport, retries: 0 })
		const found = await vendo.journeysAt('from', 'to', '2026-09-29T12:00:00', defaultFareOptions(), { laterPages: 1 })
		expect(bodies.map(body => body.reiseHin.wunsch.context)).toEqual([
			undefined, (JSON.parse(page1) as { spaeterContext: string }).spaeterContext,
		])
		expect(found.map(connection => connection.departure.slice(11, 16))).toEqual(['12:11', '12:07', '13:08', '13:09'])
	})

	it('never spends more than the asked number of later pages', async () => {
		const requests: Array<Record<string, unknown>> = []
		const client = createDbApi({ transport: transportFor(requests), retries: 0 })
		await client.journeysAt('from', 'to', '2026-09-29T21:00:00', defaultFareOptions(), { laterPages: 1 })
		expect(requests).toHaveLength(2)
	})
})

describe('db-api-offers add-on filtering and upgrade detection', () => {
	it.each([
		'Fahrradkarte',
		'Fahrradkarte Nahverkehr',
		'Fahrradtageskarte',
		'Fahrradtageskarte NRW',
		'Fahrrad-Einzelfahrt',
		'Fahrrad-Kurzstreckenkarte Bayern',
		'bwFahrrad',
		'BaSTi (R)-Ticket',
		'Fahrradmitnahme',
		'Tageskarte Fahrrad',
		'Zusatzkarte',
		'VRR ZusatzTicket',
		'Hundekarte',
		'Hundeticket',
		'Einzelfahrkarte Hund',
		'Fahrrad',
		'Hund',
	])('rejects non-passenger add-on offer "%s"', name => {
		expect(parseOffer({ name, klasse: 'KLASSE_2', preis: { betrag: 3.5, waehrung: 'EUR' }, teilpreis: false }))
			.toBeNull()
	})

	it('keeps real passenger tickets and second-class Uebergang tariff-boundary tickets while filtering add-ons', () => {
		const offers = fareLadderOf([{
			reiseAngebote: [
				{ name: 'Fahrradkarte Nahverkehr', klasse: 'KLASSE_2', preis: { betrag: 3.5, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'VRS Zusatzkarte', klasse: 'KLASSE_2', preis: { betrag: 4.1, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'Hundeticket', klasse: 'KLASSE_2', preis: { betrag: 2.5, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'Einfache Fahrt \u00dcbergang', klasse: 'KLASSE_2', preis: { betrag: 14.2, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'Einzelfahrt mit Fahrradmitnahme', klasse: 'KLASSE_2', preis: { betrag: 19.5, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'Super Sparpreis', klasse: 'KLASSE_2', preis: { betrag: 17.99, waehrung: 'EUR' }, teilpreis: false },
				{ name: 'Zuschlag Erw./Kind', klasse: 'KLASSE_1', preis: { betrag: 4.7, waehrung: 'EUR' }, teilpreis: false },
				{
					name: '1.Klasse-\u00dcbergang Nahverkehr',
					klasse: 'KLASSE_1',
					preis: { betrag: 7.5, waehrung: 'EUR' },
					teilpreis: false,
					konditionsAnzeigen: [{ textKurz: 'Vorliegen eines 2.Klasse Tickets n\u00f6tig' }],
				},
			],
		}], defaultFareOptions())

		expect(offers.map(offer => ({
			name: offer.name,
			firstClass: offer.firstClass,
			price: offer.price,
			requiresSecondClassTicket: offer.requiresSecondClassTicket,
		}))).toEqual([
			{ name: 'Einfache Fahrt \u00dcbergang', firstClass: false, price: 14.2, requiresSecondClassTicket: false },
			{ name: 'Einzelfahrt mit Fahrradmitnahme', firstClass: false, price: 19.5, requiresSecondClassTicket: false },
			{ name: 'Super Sparpreis', firstClass: false, price: 17.99, requiresSecondClassTicket: false },
			{ name: 'Zuschlag Erw./Kind', firstClass: true, price: 4.7, requiresSecondClassTicket: true },
			{ name: '1.Klasse-\u00dcbergang Nahverkehr', firstClass: true, price: 7.5, requiresSecondClassTicket: true },
		])
	})
})
