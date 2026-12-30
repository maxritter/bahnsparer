import { describe, expect, it, vi } from 'vitest'
import { createVendoFareApi } from '../../src/lib/db-vendo-fares.js'
import { legOf } from '../../src/lib/db-vendo-fares-leg.js'
import { defaultFareOptions, type Connection, type Transport } from '../../src/lib/types.js'

const DIRECT_FLIX_SECTION = {
	typ: 'FAHRZEUG',
	abgangsDatum: '2027-01-14T07:29:00+01:00',
	ankunftsDatum: '2027-01-14T13:40:00+01:00',
	abgangsOrt: { name: 'Berlin Hbf', evaNr: '8098160', locationId: 'A=1@L=8098160@' },
	ankunftsOrt: { name: 'K\u00f6ln Hbf', evaNr: '8000207', locationId: 'A=1@L=8000207@' },
	produktGattung: 'IR',
	kurztext: 'FLX',
	mitteltext: 'FLX 1320',
	zugNummer: '1320',
	richtung: 'Aachen Hbf',
	attributNotizen: [
		{ key: 'OP', text: 'FlixTrain' },
		{ key: 'RP', text: 'Reservierungspflicht' },
	],
	halte: [
		{ abgangsDatum: '2027-01-14T07:29:00+01:00', gleis: '1', ort: { name: 'Berlin Hbf', evaNr: '8098160', locationId: 'A=1@L=8098160@' } },
		{ ankunftsDatum: '2027-01-14T13:40:00+01:00', gleis: '4', ort: { name: 'K\u00f6ln Hbf', evaNr: '8000207', locationId: 'A=1@L=8000207@' } },
	],
}

const directFlixRecon = (overrides: Record<string, unknown> = {}, wrapperOverrides: Record<string, unknown> = {}) => ({
	verbindung: {
		kontext: '\u00b6HKI\u00b6flx1320',
		reiseDauer: 22_260,
		umstiegeAnzahl: 0,
		verbindungsAbschnitte: [DIRECT_FLIX_SECTION],
	},
	angebote: {
		preise: {
			istTeilpreis: false,
			gesamt: { klasse: 'KLASSE_2', ab: { waehrung: 'EUR', betrag: 16.38 } },
		},
		angebotsCluster: [{
			angebotsSubCluster: [{
				angebotsPositionen: [{
					einfacheFahrt: {
						standard: {
							reisePosition: {
								reisePosition: {
									name: 'Standard-Ticket',
									preis: { waehrung: 'EUR', betrag: 16.38 },
									konditionen: [
										{ bezeichnung: 'Zuggebundene Reise', textKurz: 'Zugbindung', typ: 'NICHT_INKLUSIVE', details: 'Nur f\u00fcr die gew\u00e4hlte Verbindung.' },
										{ bezeichnung: 'Kostenfreie Sitzplatzreservierung', textKurz: 'Sitzplatz inklusive', typ: 'INKLUSIVE', details: 'Kostenfreie Sitzplatzreservierung enthalten.' },
										{ bezeichnung: 'Vertragliche Informationen', textKurz: 'Verkauf im Auftrag der FlixTrain GmbH', typ: 'NICHT_INKLUSIVE', details: 'Vermittelt im Auftrag der FlixTrain GmbH.' },
									],
									nutzungsInformationen: [{ klasse: 'KLASSE_2' }],
									anonymBuchbar: true,
									zulaessigeZahlungsarten: ['KREDITKARTE', 'PAYPAL'],
									typ: 'REISEANGEBOT',
									ausgebendeBahnCode: 'FLIXTRAIN',
									nurMitAGBuchbar: false,
									preisunterdrueckung: false,
									...overrides,
								},
								teilpreisInformationen: [],
								lupKategorien: { modulKennung: 'OSF', angebotsArt: 'FXF', tarifTyp: 'O', klasse: 'KLASSE_2' },
								...wrapperOverrides,
							},
						},
					},
				}],
			}],
		}],
	},
})

const MIXED_SECTIONS = [
	{
		typ: 'FAHRZEUG',
		abgangsDatum: '2027-01-14T08:07:00+01:00',
		ankunftsDatum: '2027-01-14T13:03:00+01:00',
		abgangsOrt: { name: 'Potsdam Hbf', evaNr: '8012666', locationId: 'A=1@L=8012666@' },
		ankunftsOrt: { name: 'D\u00fcsseldorf Hbf', evaNr: '8000085', locationId: 'A=1@L=8000085@' },
		produktGattung: 'ICE',
		kurztext: 'ICE',
		mitteltext: 'ICE 652',
		zugNummer: '652',
		attributNotizen: [{ key: 'OP', text: 'DB Fernverkehr AG' }],
		halte: [],
	},
	{
		typ: 'FUSSWEG',
		abgangsDatum: '2027-01-14T13:03:00+01:00',
		ankunftsDatum: '2027-01-14T13:15:00+01:00',
		abgangsOrt: { name: 'D\u00fcsseldorf Hbf', evaNr: '8000085', locationId: 'A=1@L=8000085@' },
		ankunftsOrt: { name: 'D\u00fcsseldorf Hbf', evaNr: '8000085', locationId: 'A=1@L=8000085@' },
		halte: [],
	},
	{
		typ: 'FAHRZEUG',
		abgangsDatum: '2027-01-14T13:15:00+01:00',
		ankunftsDatum: '2027-01-14T13:40:00+01:00',
		abgangsOrt: { name: 'D\u00fcsseldorf Hbf', evaNr: '8000085', locationId: 'A=1@L=8000085@' },
		ankunftsOrt: { name: 'K\u00f6ln Hbf', evaNr: '8000207', locationId: 'A=1@L=8000207@' },
		produktGattung: 'IR',
		kurztext: 'FLX',
		mitteltext: 'FLX 1320',
		zugNummer: '1320',
		attributNotizen: [{ key: 'OP', text: 'FlixTrain' }],
		halte: [],
	},
]

const mixedChainRecon = ({
	dbClass = 'KLASSE_2', dbPrice = 29.99, flixPrice = 3.38, totalPrice = 33.37, includeSecond = true,
} = {}) => ({
	verbindung: {
		kontext: '\u00b6HKI\u00b6mixed',
		reiseDauer: 19_980,
		umstiegeAnzahl: 1,
		verbindungsAbschnitte: MIXED_SECTIONS,
	},
	angebote: {
		preise: {
			istTeilpreis: false,
			gesamt: { klasse: dbClass, ab: { waehrung: 'EUR', betrag: totalPrice } },
		},
		angebotsCluster: [{
			angebotsSubCluster: [{
				angebotsPositionen: [
					{
						reisekettenAngebot: {
							reisekettenInformationen: {
								anonymBuchbar: true,
								name: 'Nicht flexibel',
								preis: { waehrung: 'EUR', betrag: totalPrice },
								konditionen: [{ textKurz: 'Stornierung ausgeschlossen', typ: 'NICHT_INKLUSIVE' }],
							},
							hinfahrt: {
								reisekette: [
									{
										standard: {
											reisekettenReisePosition: {
												name: 'Super Sparpreis',
												preis: { waehrung: 'EUR', betrag: dbPrice },
												raeumlicheGueltigkeiten: [{ abgangsOrt: 'Potsdam Hbf', ankunftsOrt: 'D\u00fcsseldorf Hbf' }],
												nutzungsInformationen: [{ zugart: 'ICE', klasse: dbClass }],
												konditionen: [{ textKurz: 'Zugbindung', typ: 'NICHT_INKLUSIVE' }],
												typ: 'REISEANGEBOT',
												nurMitAgBuchbar: false,
											},
										},
									},
									{
										standard: {
											reisekettenReisePosition: {
												name: 'Standard-Ticket',
												preis: { waehrung: 'EUR', betrag: flixPrice },
												ausgebendeBahnCode: 'FLIXTRAIN',
												raeumlicheGueltigkeiten: [{ abgangsOrt: 'D\u00fcsseldorf Hbf', ankunftsOrt: 'K\u00f6ln Hbf' }],
												nutzungsInformationen: [{ klasse: 'KLASSE_2' }],
												konditionen: [
													{ textKurz: 'Sitzplatz inklusive', typ: 'INKLUSIVE' },
													{ textKurz: 'Verkauf im Auftrag der FlixTrain GmbH', typ: 'NICHT_INKLUSIVE' },
												],
												typ: 'REISEANGEBOT',
												nurMitAgBuchbar: false,
											},
										},
									},
								],
							},
						},
					},
					...(includeSecond ? [{
						reisekettenAngebot: {
							reisekettenInformationen: {
								anonymBuchbar: true,
								zulaessigeZahlungsarten: ['KREDITKARTE', 'PAYPAL'],
								name: 'Teilweise flexibel',
								preis: { waehrung: 'EUR', betrag: 40.37 },
								konditionen: [{ textKurz: 'Eingeschr\u00e4nkt stornierbar', typ: 'NICHT_INKLUSIVE' }],
							},
							hinfahrt: {
								reisekette: [
									{
										standard: {
											reisekettenReisePosition: {
												name: 'Sparpreis',
												preis: { waehrung: 'EUR', betrag: 36.99 },
												raeumlicheGueltigkeiten: [{ abgangsOrt: 'Potsdam Hbf', ankunftsOrt: 'D\u00fcsseldorf Hbf' }],
												nutzungsInformationen: [{ zugart: 'ICE', klasse: dbClass }],
												konditionen: [{ textKurz: 'Zugbindung', typ: 'NICHT_INKLUSIVE' }],
												typ: 'REISEANGEBOT',
											},
										},
									},
									{
										standard: {
											reisekettenReisePosition: {
												name: 'Standard-Ticket',
												preis: { waehrung: 'EUR', betrag: 3.38 },
												ausgebendeBahnCode: 'FLIXTRAIN',
												raeumlicheGueltigkeiten: [{ abgangsOrt: 'D\u00fcsseldorf Hbf', ankunftsOrt: 'K\u00f6ln Hbf' }],
												nutzungsInformationen: [{ klasse: 'KLASSE_2' }],
												konditionen: [{ textKurz: 'Sitzplatz inklusive', typ: 'INKLUSIVE' }],
												typ: 'REISEANGEBOT',
											},
										},
									},
								],
							},
						},
					}] : []),
				],
			}],
		}],
	},
})

const apiFor = (body: unknown) => {
	const transport = vi.fn<Transport>(async () => ({ status: 200, body: JSON.stringify(body) }))
	return { api: createVendoFareApi({ transport }), transport }
}

describe('Vendo DB x FlixTrain fallback parity', () => {
	it('parses a direct FlixTrain Vendo recon into both fareLadder and flixTicketQuote', async () => {
		const { api } = apiFor(directFlixRecon())
		const options = defaultFareOptions()
		const at = '2027-01-14T07:29:00+01:00'

		const quote = await api.flixTicketQuote?.('ctx', at, options)
		expect(quote).toEqual({
			price: 16.38,
			partial: false,
			mixedClass: false,
			bookable: true,
			parts: [{
				issuer: 'FlixTrain',
				name: 'Standard-Ticket',
				price: 16.38,
				firstClass: false,
				from: 'Berlin Hbf',
				to: 'K\u00f6ln Hbf',
				conditions: [
					'Zugbindung',
					'Sitzplatz inklusive',
					'Verkauf im Auftrag der FlixTrain GmbH',
				],
			}],
		})

		const offers = await api.fareLadder('ctx', at, options)
		expect(offers).toHaveLength(1)
		expect(offers[0]).toMatchObject({
			name: 'Standard-Ticket',
			price: 16.38,
			firstClass: false,
			partial: false,
			isBahnCardOffer: false,
			conditions: [
				'Zugbindung',
				'Sitzplatz inklusive',
				'Verkauf im Auftrag der FlixTrain GmbH',
			],
			regionalEvidence: {
				currency: 'EUR',
				coverageKnown: true,
				classKnown: true,
				explicitlyUnavailable: false,
			},
		})
	})

	it('matches a Web-fetched expected FlixTrain connection across timezone and DRF/FLX category differences', async () => {
		const { api } = apiFor(directFlixRecon())
		const expectedFromWeb: Connection = {
			departure: '2027-01-14T07:29:00',
			arrival: '2027-01-14T13:40:00',
			durationMs: 22_260_000,
			changes: 0,
			price: null,
			fareQuotedPrice: 16.38,
			legs: [{
				line: 'FLX 1320',
				product: 'IR',
				category: 'DRF',
				number: '1320',
				from: 'Berlin Hbf',
				to: 'K\u00f6ln Hbf',
				fromExtId: '8098160',
				toExtId: '8000207',
				fromUic: null,
				toUic: null,
				departure: '2027-01-14T07:29:00',
				arrival: '2027-01-14T13:40:00',
				fromPlatform: '1',
				toPlatform: '4',
				fromPlatformActual: null,
				toPlatformActual: null,
				departureRealtime: null,
				arrivalRealtime: null,
				samePlatformAfter: false,
				direction: 'Aachen Hbf',
				amenities: [],
				operator: 'FlixTrain',
				occupancy: null,
				cancelled: false,
			}],
			stopovers: [],
			occupancy: null,
			departureRealtime: null,
			arrivalRealtime: null,
			disruption: null,
			notices: [],
			hasPartialPrice: false,
			cancelled: false,
			runsOn: null,
		}

		await expect(api.flixTicketQuote?.('ctx', '2027-01-14T07:29:00', defaultFareOptions(), expectedFromWeb))
			.resolves.toMatchObject({ price: 16.38, bookable: true })

		const wrongStop: Connection = {
			...expectedFromWeb,
			legs: [{ ...expectedFromWeb.legs[0], toExtId: '8009999' }],
		}
		await expect(api.flixTicketQuote?.('ctx', '2027-01-14T07:29:00', defaultFareOptions(), wrongStop))
			.resolves.toBeNull()
	})

	it('parses a mixed DB + FlixTrain reisekettenAngebot into flixTicketQuote and fareLadder at exact price parity', async () => {
		const { api } = apiFor(mixedChainRecon())
		const options = defaultFareOptions()
		const at = '2027-01-14T08:07:00+01:00'

		const quote = await api.flixTicketQuote?.('ctx', at, options)
		expect(quote).toEqual({
			price: 33.37,
			partial: false,
			mixedClass: false,
			bookable: true,
			parts: [
				{
					issuer: 'DB',
					name: 'Super Sparpreis',
					price: 29.99,
					firstClass: false,
					from: 'Potsdam Hbf',
					to: 'D\u00fcsseldorf Hbf',
					conditions: ['Zugbindung'],
				},
				{
					issuer: 'FlixTrain',
					name: 'Standard-Ticket',
					price: 3.38,
					firstClass: false,
					from: 'D\u00fcsseldorf Hbf',
					to: 'K\u00f6ln Hbf',
					conditions: ['Sitzplatz inklusive', 'Verkauf im Auftrag der FlixTrain GmbH'],
				},
			],
		})

		const offers = await api.fareLadder('ctx', at, options)
		expect(offers.map(offer => [offer.name, offer.price])).toEqual([
			['Nicht flexibel', 33.37],
			['Teilweise flexibel', 40.37],
		])
		expect(offers[0].conditions[0]).toBe('2 Fahrkarten: DB bis D\u00fcsseldorf Hbf, FlixTrain ab D\u00fcsseldorf Hbf')
	})

	it('flags a first-class DB + second-class FlixTrain chain as mixedClass and withholds it from fareLadder', async () => {
		const { api } = apiFor(mixedChainRecon({ dbClass: 'KLASSE_1', dbPrice: 39.99, flixPrice: 3.38, totalPrice: 43.37, includeSecond: false }))
		const options = { ...defaultFareOptions(), firstClass: true }
		const at = '2027-01-14T08:07:00+01:00'

		const quote = await api.flixTicketQuote?.('ctx', at, options)
		expect(quote).toMatchObject({
			price: 43.37,
			partial: false,
			mixedClass: true,
			bookable: false,
			parts: [
				{ issuer: 'DB', firstClass: true, price: 39.99 },
				{ issuer: 'FlixTrain', firstClass: false, price: 3.38 },
			],
		})
		await expect(api.fareLadder('ctx', at, options)).resolves.toEqual([])
	})

	it.each([
		['missing payment/booking signal', { anonymBuchbar: false, zulaessigeZahlungsarten: [] }, {}],
		['expired offer', { angebotAbgelaufen: true }, {}],
		['not bookable', { buchbarkeit: 'NICHT_BUCHBAR' }, {}],
		['price suppressed', { preisunterdrueckung: true }, {}],
		['partial ticket info', {}, { teilpreisInformationen: [{ hinweis: 'Teilstrecke' }] }],
	])('retains quote for inspection as non-bookable and withholds fareLadder for %s', async (_label, overrides, wrapper) => {
		const { api } = apiFor(directFlixRecon(overrides, wrapper))
		const at = '2027-01-14T07:29:00+01:00'
		const quote = await api.flixTicketQuote?.('ctx', at, defaultFareOptions())
		expect(quote).toMatchObject({ price: 16.38, bookable: false })
		await expect(api.fareLadder('ctx', at, defaultFareOptions())).resolves.toEqual([])
	})

	it('fails closed when chain totals disagree or issuers do not match physical legs', async () => {
		const badTotal = mixedChainRecon({ dbPrice: 29.99, flixPrice: 3.38, totalPrice: 30.00, includeSecond: false })
		const { api: badTotalApi } = apiFor(badTotal)
		await expect(badTotalApi.flixTicketQuote?.('ctx', '2027-01-14T08:07:00+01:00', defaultFareOptions()))
			.resolves.toMatchObject({ price: 30.00, bookable: false })
		await expect(badTotalApi.fareLadder('ctx', '2027-01-14T08:07:00+01:00', defaultFareOptions()))
			.resolves.toEqual([])

		const swapped = structuredClone(mixedChainRecon({ includeSecond: false }))
		const chain = swapped.angebote.angebotsCluster[0].angebotsSubCluster[0].angebotsPositionen[0].reisekettenAngebot.hinfahrt.reisekette
		chain[0].standard.reisekettenReisePosition.ausgebendeBahnCode = 'FLIXTRAIN'
		delete (chain[1].standard.reisekettenReisePosition as { ausgebendeBahnCode?: string }).ausgebendeBahnCode
		const { api: swappedApi } = apiFor(swapped)
		await expect(swappedApi.flixTicketQuote?.('ctx', '2027-01-14T08:07:00+01:00', defaultFareOptions()))
			.resolves.toMatchObject({ partial: true, bookable: false })
		await expect(swappedApi.fareLadder('ctx', '2027-01-14T08:07:00+01:00', defaultFareOptions()))
			.resolves.toEqual([])
	})

	it('returns null without a request when travellers is empty', async () => {
		const { api, transport } = apiFor(directFlixRecon())
		await expect(api.flixTicketQuote?.('ctx', '2027-01-14T07:29:00', { ...defaultFareOptions(), travellers: [] }))
			.resolves.toBeNull()
		expect(transport).not.toHaveBeenCalled()
	})
})

describe('Vendo leg attributes parity (CK, WV, IT)', () => {
	it('maps Komfort Check-in (CK), WLAN (WV), and ICE Sprinter (IT) alongside existing attributes', () => {
		const leg = legOf({
			typ: 'FAHRZEUG',
			abgangsDatum: '2027-01-14T08:00:00+01:00',
			ankunftsDatum: '2027-01-14T11:55:00+01:00',
			abgangsOrt: { name: 'Berlin Hbf', evaNr: '8011160', locationId: 'A=1@L=8011160@' },
			ankunftsOrt: { name: 'M\u00fcnchen Hbf', evaNr: '8000261', locationId: 'A=1@L=8000261@' },
			produktGattung: 'ICE',
			kurztext: 'ICE',
			mitteltext: 'ICE 1005',
			zugNummer: '1005',
			attributNotizen: [
				{ key: 'CK', text: 'Komfort Check-in verf\u00fcgbar' },
				{ key: 'WV', text: 'WLAN verf\u00fcgbar' },
				{ key: 'IT', text: 'ICE Sprinter' },
				{ key: 'BR', text: 'Bordrestaurant' },
				{ key: 'FB', text: 'Fahrradmitnahme begrenzt m\u00f6glich' },
				{ key: 'FR', text: 'Fahrradmitnahme reservierungspflichtig' },
				{ key: 'OP', text: 'DB Fernverkehr AG' },
			],
			halte: [],
		})
		expect(leg.amenities).toEqual([
			'Komfort Check-in',
			'WLAN',
			'Sprinter',
			'Bordrestaurant',
			'Fahrrad',
		])
		expect(leg.operator).toBe('DB Fernverkehr AG')
	})
})
