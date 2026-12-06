import { describe, expect, it, vi } from 'vitest'
import {
	canConfirmDeutschlandTicketCoverage,
	canRetainDeutschlandTicketCoverage,
	leavesGermany,
	DEUTSCHLANDTICKET_MONTHLY_PRICE,
	deutschlandTicketCanCover,
	deutschlandTicketOfferForConnection,
	deutschlandTicketPurchaseForConnection,
	samePhysicalConnection,
	staysInGermany,
} from '../../src/lib/dticket.js'
import { defaultFareOptions, type Connection } from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'
import { makeDbApi } from '../support/factories.js'

const selected = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-08-25T05:27:00Z',
	arrival: '2026-08-25T06:01:00Z',
	durationMs: 34 * 60_000,
	changes: 0,
	price: 20.99,
	legs: [{
		line: 'IC 1184', product: 'EC_IC', from: 'Herrenberg', to: 'Stuttgart Hbf',
		// Real ids, read from int.bahn.de on 2026-09-08. Both the seven-digit
		// station id and the international code carry the UIC country, which is
		// what keeps a Deutschlandticket inside Germany.
		fromExtId: '8002785', toExtId: '8000096',
		fromUic: '008029394', toUic: '008029034',
		departure: '2026-08-25T05:27:00Z', arrival: '2026-08-25T06:01:00Z',
		fromPlatform: null, toPlatform: null, direction: null, amenities: [], occupancy: null,
		cancelled: false,
	}],
	stopovers: [], occupancy: null, notices: [], hasPartialPrice: false, cancelled: false,
	...over,
} as Connection)

const regionalAlias = (over: Partial<Connection> = {}): Connection => selected({
	price: null,
	legs: [{
		...selected().legs[0],
		line: 'RE 51184',
		product: 'REGIONAL',
	}],
	...over,
})

const api = (journeysAt: DbApi['journeysAt']): DbApi => ({ ...makeDbApi(), journeysAt })

describe('the exact Deutschlandticket price', () => {
	it('recognises the same physical train under its IC and RE labels', () => {
		expect(samePhysicalConnection(selected(), regionalAlias())).toBe(true)
	})

	it('prices a fully covered selected IC at zero even though DB returns a null fare', async () => {
		const journeysAt = vi.fn(async () => [regionalAlias()])
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected(),
			options,
		})
		expect(offer?.price).toBe(0)
		expect(offer?.covered).toBe(true)
		expect(journeysAt).toHaveBeenCalledWith(
			'Herrenberg', 'Stuttgart', selected().departure,
			expect.objectContaining({ deutschlandTicketOnly: true }),
		)
	})

	it('prices a pure ICE directly because it cannot be covered end to end', async () => {
		const ice = selected({
			price: 89.99,
			legs: [{ ...selected().legs[0], line: 'ICE 1501', product: 'ICE' }],
		})
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [ice])
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}

		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Berlin',
			to: 'Muenchen',
			selected: ice,
			options,
		})

		expect(offer?.price).toBe(89.99)
		expect(offer?.covered).toBe(false)
		expect(journeysAt).toHaveBeenCalledTimes(1)
		expect(journeysAt.mock.calls[0]?.[4]).toEqual({ deutschlandTicketOwned: true })
	})

	it('prices the ICE remainder directly when the D-Ticket covers the final regional leg', async () => {
		// Stefan Rudolph, Android 1.20.0: Nuernberg -> Dortmund, ICE to
		// Kassel-Wilhelmshoehe and RE11 onward. The mobile DB API returned 73.99
		// EUR normally and a 40.99 EUR Teilstreckenpreis with the D-Ticket on
		// 2026-09-12. A mixed journey cannot be covered end to end, so a separate
		// restricted-journey probe is both redundant and a failure point before
		// the exact remainder request.
		const ice = {
			...selected().legs[0], line: 'ICE 886', product: 'ICE',
			from: 'Nürnberg Hbf', to: 'Kassel-Wilhelmshöhe',
			fromExtId: '8000284', toExtId: '8003200',
			fromUic: '008000284', toUic: '008003200',
			departure: '2026-09-19T07:32:00+02:00', arrival: '2026-09-19T10:33:00+02:00',
		}
		const regional = {
			...ice, line: 'RE11', product: 'REGIONAL',
			from: 'Kassel-Wilhelmshöhe', to: 'Dortmund Hbf',
			fromExtId: '8003200', toExtId: '8000080',
			fromUic: '008003200', toUic: '008000080',
			departure: '2026-09-19T10:39:00+02:00', arrival: '2026-09-19T12:19:00+02:00',
		}
		const mixed = selected({
			departure: ice.departure,
			arrival: regional.arrival,
			durationMs: 4 * 60 * 60_000 + 47 * 60_000,
			changes: 1,
			price: 73.99,
			legs: [ice, regional],
		})
		const journeysAt = vi.fn(async (_from, _to, _when, options, extras) => {
			if (options.deutschlandTicketOnly) throw new Error('redundant coverage request failed')
			return extras?.deutschlandTicketOwned
				? [{ ...mixed, price: 40.99, hasPartialPrice: true }]
				: [mixed]
		})
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}

		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Nürnberg Hbf',
			to: 'Dortmund Hbf',
			selected: mixed,
			options,
		})

		expect(offer).toMatchObject({ price: 40.99, reference: 73.99, saving: 33, partial: false })
		expect(journeysAt).toHaveBeenCalledTimes(1)
		expect(journeysAt).toHaveBeenCalledWith(
			'Nürnberg Hbf', 'Dortmund Hbf', mixed.departure,
			expect.objectContaining({ deutschlandTicketOnly: false }),
			{ deutschlandTicketOwned: true },
		)
	})

	it('checks D-Ticket coverage in second class and retains first class for the remainder', async () => {
		const firstClass = selected({ firstClass: true, price: 49.99 })
		const journeysAt = vi.fn(async (_from, _to, _when, options) =>
			options.deutschlandTicketOnly ? [] : [{ ...firstClass, price: 34.99 }])
		const options = {
			...defaultFareOptions(),
			firstClass: true,
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}

		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: firstClass,
			options,
		})

		expect(offer?.price).toBe(34.99)
		expect(journeysAt.mock.calls[0]?.[3]).toEqual(expect.objectContaining({
			deutschlandTicketOnly: true,
			firstClass: false,
		}))
		expect(journeysAt.mock.calls[1]?.[3]).toEqual(expect.objectContaining({
			deutschlandTicketOnly: false,
			firstClass: true,
		}))
	})

	it('does not call a first-class ticket fully covered when only its second-class base is', async () => {
		const firstClass = selected({ firstClass: true, price: 49.99 })
		const journeysAt = vi.fn(async (_from, _to, _when, options) =>
			options.deutschlandTicketOnly
				? [regionalAlias()]
				: [{ ...firstClass, price: 12.9, hasPartialPrice: true }])
		const options = {
			...defaultFareOptions(),
			firstClass: true,
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}

		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: firstClass,
			options,
		})

		expect(offer?.price).toBe(12.9)
		expect(offer?.covered).toBe(false)
		expect(journeysAt).toHaveBeenCalledTimes(2)
	})

	it('sums holders and non-holders and includes the monthly purchase cost', async () => {
		const journeysAt = vi.fn(async (_from, _to, _when, options) => {
			if (options.deutschlandTicketOnly) return [regionalAlias()]
			return [selected({ price: 25 })]
		})
		const options = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true },
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
			],
		}
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected({ price: 25 }),
			options,
		}, { includePurchase: true })
		expect(offer?.price).toBe(25)
		expect(offer?.purchase).toEqual({
			ticketsNeeded: 1,
			purchaseCost: DEUTSCHLANDTICKET_MONTHLY_PRICE,
			fareAfterPurchase: 0,
			total: DEUTSCHLANDTICKET_MONTHLY_PRICE,
			saving: 25 - DEUTSCHLANDTICKET_MONTHLY_PRICE,
			tripsToPayOff: 3,
		})
	})

	/*
	 * Entwurf 1a (2026-09-29): a party without any D-Ticket asks, by tapping,
	 * whether a monthly ticket beats this fare - and after how many such trips.
	 */
	describe('purchase check for a party without a ticket', () => {
		const coveredRegional = () => vi.fn(async (_from, _to, _when, options) =>
			options.deutschlandTicketOnly ? [regionalAlias()] : [])

		it('names the trip count that pays the ticket off', async () => {
			const purchase = await deutschlandTicketPurchaseForConnection({
				api: api(coveredRegional()),
				from: 'Trier',
				to: 'Koblenz',
				selected: selected({ price: 29.9 }),
				options: defaultFareOptions(),
			})
			expect(purchase).toEqual({
				ticketsNeeded: 1,
				purchaseCost: 63,
				fareAfterPurchase: 0,
				total: 63,
				saving: -33.1,
				tripsToPayOff: 3,
			})
		})

		it('says one trip when this fare alone costs more than the ticket', async () => {
			const purchase = await deutschlandTicketPurchaseForConnection({
				api: api(coveredRegional()),
				from: 'Aachen',
				to: 'Hannover',
				selected: selected({ price: 71.4 }),
				options: defaultFareOptions(),
			})
			expect(purchase?.saving).toBe(8.4)
			expect(purchase?.tripsToPayOff).toBe(1)
		})

		it('counts a ticket per traveller who can hold one', async () => {
			const options = {
				...defaultFareOptions(),
				travellers: [
					{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
					{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
					{ type: 'HUND' as const, bahncard: null, deutschlandTicket: false },
				],
			}
			// The dog still needs its own ticket; DB prices it separately.
			const journeysAt = vi.fn(async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [regionalAlias()] : [selected({ price: 6 })])
			const purchase = await deutschlandTicketPurchaseForConnection({
				api: api(journeysAt),
				from: 'Trier',
				to: 'Koblenz',
				selected: selected({ price: 59.8 }),
				options,
			})
			expect(purchase?.ticketsNeeded).toBe(2)
			expect(purchase?.purchaseCost).toBe(126)
			expect(purchase?.fareAfterPurchase).toBe(6)
			expect(purchase?.tripsToPayOff).toBe(3)
		})

		it('has no pay-off count when the ticket covers nothing of the trip', async () => {
			const journeysAt = vi.fn(async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [] : [selected({ price: 49.9 })])
			const purchase = await deutschlandTicketPurchaseForConnection({
				api: api(journeysAt),
				from: 'Berlin',
				to: 'Hamburg',
				selected: selected({ price: 49.9 }),
				options: defaultFareOptions(),
			})
			expect(purchase?.fareAfterPurchase).toBe(49.9)
			expect(purchase?.tripsToPayOff).toBeNull()
		})

		it('asks nothing for an incomplete fare', async () => {
			const journeysAt = coveredRegional()
			const purchase = await deutschlandTicketPurchaseForConnection({
				api: api(journeysAt),
				from: 'Trier',
				to: 'Koblenz',
				selected: selected({ price: 12, hasPartialPrice: true }),
				options: defaultFareOptions(),
			})
			expect(purchase).toBeNull()
			expect(journeysAt).not.toHaveBeenCalled()
		})
	})

	/*
	 * A traveller who left every D-Ticket box unticked (report, 2026-08-27)
	 * still saw "D-Ticket kaufen: ... Lohnt sich fuer diese Fahrt allein
	 * nicht" as the first offer. The purchase hint completes a party that
	 * already holds a ticket; it never introduces one to a party that asked
	 * for none, and it spends no request finding out.
	 */
	it('prices no D-Ticket purchase for a party in which nobody holds one', async () => {
		const journeysAt = vi.fn(async (_from, _to, _when, options) =>
			options.deutschlandTicketOnly ? [regionalAlias()] : [])
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected({ price: 80 }),
			options: defaultFareOptions(),
		}, { includePurchase: true })
		expect(offer?.price).toBe(80)
		expect(offer?.purchase).toBeNull()
		expect(journeysAt).not.toHaveBeenCalled()
	})

	it('offers no purchase when the only travellers without a ticket cannot hold one', async () => {
		const journeysAt = vi.fn(async (_from, _to, _when, options) => {
			if (options.deutschlandTicketOnly) return [regionalAlias()]
			return [selected({ price: 6 })]
		})
		const options = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true },
				{ type: 'HUND' as const, bahncard: null, deutschlandTicket: false },
			],
		}
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected({ price: 26 }),
			options,
		}, { includePurchase: true })
		expect(offer?.price).toBe(6)
		expect(offer?.purchase).toBeNull()
	})

	it('keeps the regular group fare when a covered list row itself shows zero', async () => {
		const journeysAt = vi.fn(async () => [regionalAlias()])
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected({
				price: 0,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: 20.99,
			}),
			options,
		})
		expect(offer?.reference).toBe(20.99)
		expect(offer?.saving).toBe(20.99)
	})

	it('does not invent a group total when DB cannot price the non-holder subgroup', async () => {
		const journeysAt = vi.fn(async (_from, _to, _when, options) =>
			options.deutschlandTicketOnly ? [regionalAlias()] : [])
		const options = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true },
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
			],
		}
		expect(await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Herrenberg',
			to: 'Stuttgart',
			selected: selected(),
			options,
		})).toBeNull()
	})
})

describe('Deutschlandticket coverage evidence', () => {
	it('accepts a regional alias for the same physical IC', () => {
		expect(canConfirmDeutschlandTicketCoverage(regionalAlias(), selected())).toBe(true)
	})

	it('rejects ICE even when the restricted endpoint returns a regional-looking alias', () => {
		const ice = selected({
			legs: [{ ...selected().legs[0], line: 'ICE 1501', product: 'ICE' }],
		})
		expect(canConfirmDeutschlandTicketCoverage(regionalAlias(), ice)).toBe(false)
	})

	it('rejects mixed journeys containing one ICE leg', () => {
		const secondLeg = {
			...selected().legs[0],
			line: 'ICE 1003', product: 'ICE', from: 'Stuttgart Hbf', to: 'Muenchen Hbf',
			departure: '2026-08-25T06:10:00Z', arrival: '2026-08-25T08:01:00Z',
		}
		const mixed = selected({
			arrival: secondLeg.arrival,
			changes: 1,
			legs: [selected().legs[0], secondLeg],
		})
		const restricted = selected({
			arrival: secondLeg.arrival,
			changes: 1,
			legs: mixed.legs.map(part => ({ ...part, product: 'REGIONAL' })),
		})
		expect(canConfirmDeutschlandTicketCoverage(restricted, mixed)).toBe(false)
	})

	it('rejects an unknown product in the restricted response', () => {
		const unknown = regionalAlias({
			legs: regionalAlias().legs.map(part => ({ ...part, product: 'UNKNOWN' })),
		})
		expect(canConfirmDeutschlandTicketCoverage(unknown, null)).toBe(false)
	})

	/*
	 * Play review, 1.15.0: "Wenn man angibt, dass man ein D-Ticket hat, wird die
	 * Verbindung von Berlin nach Prag fuer 0 EUR angezeigt. Wenn ich auf Buchen
	 * klicke und zur DB geleitet werde, ist nichts mehr 0 EUR."
	 *
	 * The products alone said yes: a Dresden - Praha run is REGIONAL on both
	 * sides of the border. Only the stations say where the journey goes, and DB
	 * carries the UIC country on each of them (Praha hl.n. is 5400014 / 005457076).
	 */
	const crossBorder = (): Connection => {
		const home = {
			...selected().legs[0],
			line: 'RE 20', product: 'REGIONAL',
			from: 'Dresden Hbf', to: 'Bad Schandau',
			fromExtId: '8010085', toExtId: '8010022',
			fromUic: '008010085', toUic: '008010022',
			departure: '2026-08-25T05:27:00Z', arrival: '2026-08-25T06:01:00Z',
		}
		const abroad = {
			...home,
			line: 'Os 6000', from: 'Bad Schandau', to: 'Praha hl.n.',
			fromExtId: '8010022', toExtId: '5400014',
			fromUic: '008010022', toUic: '005457076',
			departure: '2026-08-25T06:10:00Z', arrival: '2026-08-25T08:01:00Z',
		}
		return selected({
			price: null, arrival: abroad.arrival, changes: 1, legs: [home, abroad],
		})
	}

	it('refuses a regional journey that crosses the border, whatever DB labelled it', () => {
		expect(staysInGermany(crossBorder())).toBe(false)
		expect(canConfirmDeutschlandTicketCoverage(crossBorder(), null)).toBe(false)
		expect(canRetainDeutschlandTicketCoverage(crossBorder())).toBe(false)
	})

	it('prices a cross-border remainder without a doomed full-coverage request', async () => {
		const chosen = crossBorder()
		const journeysAt = vi.fn(async (_from, _to, _when, options, extras) => {
			if (options.deutschlandTicketOnly) throw new Error('redundant coverage request failed')
			return extras?.deutschlandTicketOwned
				? [{ ...chosen, price: 12.4, hasPartialPrice: true }]
				: [chosen]
		})
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}

		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Dresden Hbf',
			to: 'Praha hl.n.',
			selected: chosen,
			options,
		})

		expect(offer?.price).toBe(12.4)
		expect(journeysAt).toHaveBeenCalledTimes(1)
		expect(journeysAt.mock.calls[0]?.[4]).toEqual({ deutschlandTicketOwned: true })
	})

	it('names a journey as leaving Germany only when it starts here and goes abroad', () => {
		expect(leavesGermany(crossBorder())).toBe(true)
		const home = { ...crossBorder().legs[0] }
		expect(leavesGermany(selected({ price: null, arrival: home.arrival, changes: 0, legs: [home] }))).toBe(false)
		// Praha -> Dresden starts abroad: no German part the ticket could cover.
		const inbound = crossBorder().legs.slice().reverse().map(leg => ({
			...leg, from: leg.to, to: leg.from, fromExtId: leg.toExtId, toExtId: leg.fromExtId, fromUic: leg.toUic, toUic: leg.fromUic,
		}))
		expect(leavesGermany(selected({ price: null, changes: 1, legs: inbound }))).toBe(false)
	})

	it('confirms the same journey once it ends on the German side', () => {
		const home = { ...crossBorder().legs[0] }
		const german = selected({ price: null, arrival: home.arrival, changes: 0, legs: [home] })
		expect(staysInGermany(german)).toBe(true)
		expect(canConfirmDeutschlandTicketCoverage(german, null)).toBe(true)
	})

	/*
	 * A tram or bus stop is exactly what a Deutschlandticket journey is made of,
	 * and those stops do not all carry a seven-digit station id. An unreadable
	 * INTERMEDIATE stop is therefore not evidence of leaving Germany; the two
	 * ends the traveller actually searched for still have to be German.
	 */
	it('keeps a German journey covered when an intermediate stop names no country', () => {
		const first = {
			...selected().legs[0], product: 'REGIONAL', line: 'RB 1',
			to: 'Marktplatz', toExtId: null, toUic: null,
		}
		const second = {
			...selected().legs[0], product: 'TRAM', line: 'STR 4',
			from: 'Marktplatz', fromExtId: null, fromUic: null,
			departure: '2026-08-25T06:10:00Z', arrival: '2026-08-25T06:30:00Z',
		}
		const journey = selected({
			price: null, arrival: second.arrival, changes: 1, legs: [first, second],
		})
		expect(staysInGermany(journey)).toBe(true)
		expect(canConfirmDeutschlandTicketCoverage(journey, null)).toBe(true)
	})

	it('refuses a journey whose own ends DB did not identify', () => {
		const anonymous = selected({
			price: null,
			legs: [{ ...selected().legs[0], product: 'REGIONAL', fromExtId: null, fromUic: null }],
		})
		expect(staysInGermany(anonymous)).toBe(false)
		expect(canConfirmDeutschlandTicketCoverage(anonymous, null)).toBe(false)
	})

	it('will not retain an impossible covered ICE while the probe reloads', () => {
		const ice = selected({
			deutschlandTicketCovered: true,
			legs: [{ ...selected().legs[0], line: 'ICE 1501', product: 'ICE' }],
		})
		expect(canRetainDeutschlandTicketCoverage(ice)).toBe(false)
		expect(canRetainDeutschlandTicketCoverage(selected({
			deutschlandTicketCovered: true,
		}))).toBe(true)
	})
})

/*
 * The "nur ICE" report, Duesseldorf, 2026-08-19.
 *
 * A screenshot showed direct ICEs at 0,00 EUR under "Mit D-Ticket auf dieser
 * Verbindung abgedeckt". Measured against int.bahn.de on 2026-08-20, Muenchen
 * Hbf -> Duesseldorf Hbf, `produktgattungen: ['ICE']`, `maxUmstiege: 0`,
 * `nurDeutschlandTicketVerbindungen: true`: DB ignores the restriction and
 * answers ICE 618 00:01-06:32, ICE 820 05:44-10:40 and eighteen more, every
 * `abPreis` null.
 */
describe('a Deutschlandticket-restricted response DB did not restrict', () => {
	const restrictedIce = (line: string): Connection => selected({
		price: null,
		legs: [{ ...selected().legs[0], line, product: 'ICE' }],
	})

	it('confirms none of the ICEs DB returned, with or without an ordinary match', () => {
		for (const line of ['ICE 618', 'ICE 820']) {
			expect(canConfirmDeutschlandTicketCoverage(restrictedIce(line), null)).toBe(false)
			expect(canConfirmDeutschlandTicketCoverage(restrictedIce(line), restrictedIce(line))).toBe(false)
		}
	})

	it('keeps no such row alive across a reload either', () => {
		expect(canRetainDeutschlandTicketCoverage(restrictedIce('ICE 618'))).toBe(false)
	})

	it('knows an ICE-only selection can never be covered, and an ALL selection can', () => {
		expect(deutschlandTicketCanCover(['ICE'])).toBe(false)
		expect(deutschlandTicketCanCover(['ICE', 'EC_IC', 'IR'])).toBe(false)
		expect(deutschlandTicketCanCover(['ICE', 'REGIONAL'])).toBe(true)
		expect(deutschlandTicketCanCover(['SBAHN'])).toBe(true)
		expect(deutschlandTicketCanCover(defaultFareOptions().products)).toBe(true)
		// `fareRequestBody` resolves an empty selection to ICE, so this does too.
		expect(deutschlandTicketCanCover([])).toBe(false)
	})

	it('spends no request on a restricted query whose every answer it would reject', async () => {
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [])
		const options = {
			...defaultFareOptions(),
			products: ['ICE' as const],
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }],
		}
		await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Muenchen Hbf',
			to: 'Duesseldorf Hbf',
			selected: selected(),
			options,
		})
		for (const call of journeysAt.mock.calls) {
			expect(call[3].deutschlandTicketOnly).toBe(false)
		}
	})
})

// Customer mail 2026-10-01: ICE 1532, Rostock -> Stralsund, 09 October.
// Both the Navigator screenshot and its restricted API response include it.
describe('the verified Rostock-Stralsund Nahverkehrsfreigabe', () => {
	const coastal = (over: Partial<Connection> = {}): Connection => selected({
		departure: '2026-10-09T17:01:00+02:00',
		arrival: '2026-10-09T17:56:00+02:00',
		price: 35.98,
		legs: [{
			...selected().legs[0], line: 'ICE 1532', product: 'ICE',
			from: 'Rostock Hbf', to: 'Stralsund Hbf',
			fromExtId: '8010304', toExtId: '8010338', fromUic: null, toUic: null,
			departure: '2026-10-09T17:01:00+02:00', arrival: '2026-10-09T17:56:00+02:00',
		}],
		...over,
	})

	it('confirms the exact ICE returned by the D-Ticket probe', () => {
		expect(canConfirmDeutschlandTicketCoverage(coastal(), coastal())).toBe(true)
		expect(canRetainDeutschlandTicketCoverage(coastal())).toBe(true)
	})

	it('also covers the reverse direction and intermediate corridor stations', () => {
		const reverse = coastal({ legs: [{
			...coastal().legs[0], fromExtId: '8010338', toExtId: '8012763',
		}] })
		expect(canConfirmDeutschlandTicketCoverage(reverse, reverse)).toBe(true)
	})

	it('rejects a through ICE beyond the released section even with the same train number', () => {
		const through = coastal({ legs: [{ ...coastal().legs[0], toExtId: '8010050', to: 'Ostseebad Binz' }] })
		expect(canConfirmDeutschlandTicketCoverage(through, through)).toBe(false)
		expect(canRetainDeutschlandTicketCoverage(through)).toBe(false)
	})

	it('rejects missing station identities and different movement times', () => {
		const unidentified = coastal({ legs: [{ ...coastal().legs[0], fromExtId: null }] })
		expect(canConfirmDeutschlandTicketCoverage(unidentified, unidentified)).toBe(false)
		expect(canConfirmDeutschlandTicketCoverage(coastal(), coastal({ arrival: '2026-10-09T18:56:00+02:00' }))).toBe(false)
	})

	it('never treats a first-class or partial restricted quote as a free fare', () => {
		expect(canConfirmDeutschlandTicketCoverage(coastal({ firstClass: true }), coastal())).toBe(false)
		expect(canConfirmDeutschlandTicketCoverage(coastal({ hasPartialPrice: true }), coastal())).toBe(false)
	})

	it('permits an ICE-only probe only for a verified corridor query', () => {
		expect(deutschlandTicketCanCover(['ICE'], 'A=1@L=8010304@', 'A=1@L=8010338@')).toBe(true)
		expect(deutschlandTicketCanCover(['ICE'], 'A=1@L=8010304@', 'A=1@L=8000261@')).toBe(false)
	})

	it('prices two holders at zero through the actual offer entry point', async () => {
		const journeysAt = vi.fn(async () => [coastal()])
		const options = { ...defaultFareOptions(), products: ['ICE' as const], travellers: [
			{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true },
			{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true },
		] }
		const offer = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'A=1@L=8010304@',
			to: 'A=1@L=8010338@',
			selected: coastal(),
			options,
		})
		expect(offer).toMatchObject({ price: 0, covered: true })
		expect(journeysAt).toHaveBeenCalledTimes(1)
	})

	it('keeps first class payable and does not subtract the non-holder fare', async () => {
		const journeysAt = vi.fn(async (_from, _to, _when, options) => options.deutschlandTicketOnly
			? [coastal()] : [coastal({ price: 17.99 })])
		const travellers = [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true }]
		const mixed = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Rostock',
			to: 'Stralsund',
			selected: coastal(),
			options: {
				...defaultFareOptions(), travellers: [...travellers, { ...travellers[0], deutschlandTicket: false }],
			},
		})
		expect(mixed).toMatchObject({ price: 17.99, covered: true })
		const first = await deutschlandTicketOfferForConnection({
			api: api(journeysAt),
			from: 'Rostock',
			to: 'Stralsund',
			selected: coastal({ firstClass: true }),
			options: {
				...defaultFareOptions(), firstClass: true, travellers,
			},
		})
		expect(first).toMatchObject({ price: 17.99, covered: false })
	})
})
