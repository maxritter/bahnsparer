import { describe, expect, it } from 'vitest'
import { fareRequestBody } from '../../src/lib/db-api.js'
import { requestBody as vendoRequestBody } from '../../src/lib/db-vendo-fares-request.js'
import {
	ALL_PRODUCTS, defaultFareOptions,
	type BahnCard, type FareOptions, type Traveller, type TravellerType,
} from '../../src/lib/types.js'

/**
 * Every search option is a field on DB's request. A search option that does
 * not reach the request is a filter the traveller set and the app ignored -
 * the shape of bug a user reported for the Deutschlandticket on 2026-08-27,
 * so each option is checked here against the measured key it becomes.
 */
const body = (over: Partial<FareOptions> = {}, extras?: { deutschlandTicketOwned?: boolean }) =>
	JSON.parse(fareRequestBody('A=1@O=Koeln@', 'A=1@O=Hamburg@', '2026-09-01T08:00:00', {
		...defaultFareOptions(), ...over,
	}, extras)) as Record<string, unknown>

const traveller = (over: Partial<Traveller> = {}): Traveller =>
	({ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false, ...over })

describe('what a default search asks DB', () => {
	it('sends the measured request shape for one adult, second class, all trains', () => {
		expect(body()).toEqual({
			abfahrtsHalt: 'A=1@O=Koeln@',
			anfrageZeitpunkt: '2026-09-01T08:00:00',
			ankunftsHalt: 'A=1@O=Hamburg@',
			ankunftSuche: 'ABFAHRT',
			klasse: 'KLASSE_2',
			produktgattungen: ALL_PRODUCTS,
			reisende: [{
				typ: 'ERWACHSENER',
				ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }],
				alter: [],
				anzahl: 1,
			}],
			schnelleVerbindungen: true,
			autonomeReservierungOnly: false,
			bikeCarriage: false,
			reservierungsKontingenteVorhanden: false,
			nurDeutschlandTicketVerbindungen: false,
			deutschlandTicketVorhanden: false,
		})
	})

	it('sends no key at all for a constraint that is not set', () => {
		const request = body()
		expect('maxUmstiege' in request).toBe(false)
		expect('minUmstiegszeit' in request).toBe(false)
		expect('zwischenhalte' in request).toBe(false)
	})
})

describe('each search option and the request field it becomes', () => {
	it.each<[string, Partial<FareOptions>, string, unknown]>([
		['first class', { firstClass: true }, 'klasse', 'KLASSE_1'],
		['ICE only', { products: ['ICE'] }, 'produktgattungen', ['ICE']],
		['regional only', { products: ['REGIONAL', 'SBAHN'] }, 'produktgattungen', ['REGIONAL', 'SBAHN']],
		['an empty selection, which DB would answer with nothing', { products: [] }, 'produktgattungen', ['ICE']],
		['a bicycle', { bikeCarriage: true }, 'bikeCarriage', true],
		['Deutschlandticket connections only', { deutschlandTicketOnly: true }, 'nurDeutschlandTicketVerbindungen', true],
		['direct trains only', { maxTransfers: 0 }, 'maxUmstiege', 0],
		['at most two changes', { maxTransfers: 2 }, 'maxUmstiege', 2],
		['thirty minutes to change', { minTransferMinutes: 30 }, 'minUmstiegszeit', 30],
		['searching by arrival', { arriveBy: true }, 'ankunftSuche', 'ANKUNFT'],
		['a via stop passed through', { via: [{ id: 'A=1@O=Leipzig@', name: 'Leipzig', dwellMinutes: null }] },
			'zwischenhalte', [{ id: 'A=1@O=Leipzig@' }]],
		['a via stop with a stay', { via: [{ id: 'A=1@O=Leipzig@', name: 'Leipzig', dwellMinutes: 60 }] },
			'zwischenhalte', [{ id: 'A=1@O=Leipzig@', aufenthaltsdauer: 60 }]],
		['two via stops in order', {
			via: [
				{ id: 'A=1@O=Leipzig@', name: 'Leipzig', dwellMinutes: null },
				{ id: 'A=1@O=Erfurt@', name: 'Erfurt', dwellMinutes: 30 },
			],
		}, 'zwischenhalte', [{ id: 'A=1@O=Leipzig@' }, { id: 'A=1@O=Erfurt@', aufenthaltsdauer: 30 }]],
	])('%s', (_name, over, key, expected) => {
		expect(body(over)[key]).toEqual(expected)
	})

	it('changes only the field the option owns', () => {
		const reference = body()
		const changed = body({ firstClass: true, bikeCarriage: true, arriveBy: true })
		expect(changed).toEqual({
			...reference, klasse: 'KLASSE_1', bikeCarriage: true, ankunftSuche: 'ANKUNFT',
		})
	})
})

describe('the Deutschlandticket on the request', () => {
	it('is a per-call decision, never inferred from the ticked boxes', () => {
		// The calendar and the day list price everybody in full; only the
		// summary asks DB for the remainder a holder pays. A ticked box alone must
		// therefore leave both flags off.
		const holder = body({ travellers: [traveller({ deutschlandTicket: true })] })
		expect(holder.deutschlandTicketVorhanden).toBe(false)
		expect(holder.nurDeutschlandTicketVerbindungen).toBe(false)
	})

	it('prices the remainder only when the caller says the traveller owns one', () => {
		expect(body({}, { deutschlandTicketOwned: true }).deutschlandTicketVorhanden).toBe(true)
		expect(body({}, { deutschlandTicketOwned: false }).deutschlandTicketVorhanden).toBe(false)
	})
})

describe('the travel party on the request', () => {
	it.each<TravellerType>(['ERWACHSENER', 'SENIOR', 'JUGENDLICHER', 'KIND', 'KLEINKIND', 'HUND'])(
		'sends %s as its own DB type', type => {
			const [group] = body({ travellers: [traveller({ type })] }).reisende as Array<{ typ: string, anzahl: number }>
			expect(group).toMatchObject({ typ: type === 'KIND' ? 'FAMILIENKIND' : type, anzahl: 1 })
		},
	)

	it.each<[BahnCard, string, string]>([
		['BC25_2', 'BAHNCARD25', 'KLASSE_2'],
		['BC25_1', 'BAHNCARD25', 'KLASSE_1'],
		['BC50_2', 'BAHNCARD50', 'KLASSE_2'],
		['BC50_1', 'BAHNCARD50', 'KLASSE_1'],
		['BCB25_2', 'BAHNCARDBUSINESS25', 'KLASSE_2'],
		['BCB25_1', 'BAHNCARDBUSINESS25', 'KLASSE_1'],
		['BCB50_2', 'BAHNCARDBUSINESS50', 'KLASSE_2'],
		['BCB50_1', 'BAHNCARDBUSINESS50', 'KLASSE_1'],
		['VC_AT', 'A-VORTEILSCARD', 'KLASSENLOS'],
		['KTO_AT', 'KLIMATICKET_OE', 'KLASSE_2'],
		['HT_CH', 'CH-HALBTAXABO_OHNE_RAILPLUS', 'KLASSENLOS'],
		['GA_CH_2', 'CH-GENERAL-ABONNEMENT', 'KLASSE_2'],
		['GA_CH_1', 'CH-GENERAL-ABONNEMENT', 'KLASSE_1'],
		['NS40_NL', 'NL-40_OHNE_RAILPLUS', 'KLASSENLOS'],
		['NS100_NL', 'NL-100', 'KLASSENLOS'],
	])('sends %s as the DB discount %s in %s (Web and Vendo)', (bahncard, art, klasse) => {
		const [group] = body({ travellers: [traveller({ bahncard })] }).reisende as Array<{
			ermaessigungen: Array<{ art: string, klasse: string }>
		}>
		expect(group.ermaessigungen).toEqual([{ art, klasse }])

		const vendo = JSON.parse(vendoRequestBody(
			'A=1@O=Koeln@', 'A=1@O=Hamburg@', '2026-09-01T08:00:00',
			{ ...defaultFareOptions(), travellers: [traveller({ bahncard })] },
		)) as { reisendenProfil: { reisende: Array<{ ermaessigungen: string[] }> } }
		expect(vendo.reisendenProfil.reisende[0].ermaessigungen).toEqual([`${art} ${klasse}`])
	})

	it('keeps the card class apart from the journey class', () => {
		const [group] = body({
			firstClass: true, travellers: [traveller({ bahncard: 'BC50_2' })],
		}).reisende as Array<{ ermaessigungen: Array<{ klasse: string }> }>
		expect(group.ermaessigungen[0].klasse).toBe('KLASSE_2')
	})

	it('counts identical travellers as one group and keeps different ones apart, in order', () => {
		const reisende = body({
			travellers: [
				traveller(),
				traveller({ bahncard: 'BC25_2' }),
				traveller(),
				traveller({ type: 'KIND' }),
				traveller({ type: 'HUND' }),
			],
		}).reisende as Array<{ typ: string, anzahl: number, ermaessigungen: Array<{ art: string }> }>
		expect(reisende.map(group => [group.typ, group.ermaessigungen[0].art, group.anzahl])).toEqual([
			['ERWACHSENER', 'KEINE_ERMAESSIGUNG', 2],
			['ERWACHSENER', 'BAHNCARD25', 1],
			['FAMILIENKIND', 'KEINE_ERMAESSIGUNG', 1],
			['HUND', 'KEINE_ERMAESSIGUNG', 1],
		])
	})

	it('does not let the D-Ticket box split or merge a group', () => {
		const reisende = body({
			travellers: [traveller({ deutschlandTicket: true }), traveller()],
		}).reisende as Array<{ anzahl: number }>
		expect(reisende).toHaveLength(1)
		expect(reisende[0].anzahl).toBe(2)
	})
})
