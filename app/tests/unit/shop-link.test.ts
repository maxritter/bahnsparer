import { describe, expect, it } from 'vitest'
import {
	berlinWallClock, connectionShopLink, dayShopLink, parseShopLink, roundTripShopLink,
	seatReservationShopLink,
} from '../../src/lib/shop-link.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { FareOptions, Station } from '../../src/lib/types.js'

// Every expectation below was read off bahn.de by running the search in a
// browser and inspecting the resulting URL. They are not derived from the
// implementation, which is the only thing that makes them worth having.

const MUNICH: Station = {
	id: 'A=1@O=München Hbf@X=11558339@Y=48140229@U=80@L=8000261@',
	extId: '8000261',
	name: 'München Hbf',
}

const BERLIN: Station = {
	id: 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@',
	extId: '8011160',
	name: 'Berlin Hbf',
}

const options = (over: Partial<FareOptions> = {}): FareOptions => ({
	...defaultFareOptions(),
	...over,
})

const withCard = (bahncard: FareOptions['travellers'][number]['bahncard'], over: Partial<FareOptions> = {}) =>
	options({ travellers: [{ type: 'ERWACHSENER', bahncard }], ...over })

/** Reads one parameter out of the link's fragment. */
const param = (link: string, key: string): string | null => {
	const fragment = link.slice(link.indexOf('#') + 1)
	for (const pair of fragment.split('&')) {
		const eq = pair.indexOf('=')
		if (pair.slice(0, eq) === key) return decodeURIComponent(pair.slice(eq + 1))
	}
	return null
}

describe('berlinWallClock', () => {
	// bahn.de reads `hd` as local German time. Handing it a UTC instant lands
	// the traveller an hour or two off the connection they tapped.
	it('converts a summer instant to Berlin wall-clock, not UTC', () => {
		expect(berlinWallClock('2026-08-25T07:19:00.000Z')).toBe('2026-08-25T09:19:00')
	})

	it('converts a winter instant with the +1h offset', () => {
		expect(berlinWallClock('2026-01-15T07:19:00.000Z')).toBe('2026-01-15T08:19:00')
	})

	it('keeps the wall-clock time when the input already carries an offset', () => {
		expect(berlinWallClock('2026-08-25T09:19:00+02:00')).toBe('2026-08-25T09:19:00')
	})

	it('keeps offsetless DB timetable timestamps unchanged in any device timezone', () => {
		const previousTz = process.env.TZ
		try {
			for (const tz of ['UTC', 'America/New_York', 'Europe/Berlin']) {
				process.env.TZ = tz
				expect(berlinWallClock('2026-08-06T08:36:00')).toBe('2026-08-06T08:36:00')
			}
		} finally {
			if (previousTz === undefined) delete process.env.TZ
			else process.env.TZ = previousTz
		}
	})
})

describe('connectionShopLink', () => {
	it('carries the exact departure minute so DB opens on that connection', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(param(link, 'hd')).toBe('2026-08-25T09:19:00')
	})

	// bp=true is the best-price overview, which reorders by price and buries
	// the chosen train. Chronological is what puts it first.
	it('asks for the chronological list rather than the best-price overview', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(param(link, 'bp')).toBe('false')
	})

	it('sends both station ids and names', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(param(link, 'soid')).toBe(MUNICH.id)
		expect(param(link, 'zoid')).toBe(BERLIN.id)
		expect(param(link, 'so')).toBe('München Hbf')
		expect(param(link, 'zo')).toBe('Berlin Hbf')
	})

	it('defaults to second class with no discount', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(param(link, 'kl')).toBe('2')
		expect(param(link, 'r')).toBe('13:16:KLASSENLOS:1')
	})

	// A BahnCard the grid priced with, but the link drops, shows the traveller a
	// higher price on bahn.de than the app just promised.
	it('encodes BahnCard 25 in second class', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', withCard('BC25_2'))
		expect(param(link, 'r')).toBe('13:17:KLASSE_2:1')
	})

	it('encodes BahnCard 50 in second class', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', withCard('BC50_2'))
		expect(param(link, 'r')).toBe('13:23:KLASSE_2:1')
	})

	it('moves the discount to first class when first class is selected', () => {
		const link = connectionShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', withCard('BC25_1', { firstClass: true }),
		)
		expect(param(link, 'kl')).toBe('1')
		expect(param(link, 'r')).toBe('13:17:KLASSE_1:1')
	})

	it('encodes the 15-26 age group as traveller 9', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options({ travellers: [{ type: 'JUGENDLICHER', bahncard: null }] }))
		expect(param(link, 'r')).toBe('9:16:KLASSENLOS:1')
	})

	it('percent-encodes the location id, whose @ and = would otherwise split the fragment', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(link).toContain('soid=A%3D1%40O%3DM')
		expect(link).not.toContain('soid=A=1@O=')
	})
})

describe('seatReservationShopLink', () => {
	it('opens DB seat-only booking on the selected departure', () => {
		const link = seatReservationShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options(), { direct: true },
		)
		expect(param(link, 'ar')).toBe('true')
		expect(param(link, 'hd')).toBe('2026-08-25T09:19:00')
		expect(param(link, 'bp')).toBe('false')
		expect(param(link, 'd')).toBe('true')
	})
})

describe('dayShopLink', () => {
	it('opens the best-price overview for the whole day', () => {
		const link = dayShopLink(MUNICH, BERLIN, '2026-08-25', options())
		expect(param(link, 'hd')).toBe('2026-08-25T00:00:00')
		expect(param(link, 'bp')).toBe('true')
	})

	// Treating the day as an instant and shifting it by the Berlin offset would
	// land on 01:00, or on the previous day west of Berlin.
	it('does not shift the day by the timezone offset', () => {
		expect(param(dayShopLink(MUNICH, BERLIN, '2026-01-15', options()), 'hd')).toBe('2026-01-15T00:00:00')
	})
})

describe('the switches bahn.de needs to price the same journey', () => {
	it('passes the Deutschlandticket through as dltv, so the shown price is the linked price', () => {
		// Without the ownership flag the day detail can say 89,99 EUR and the
		// booking page say 108,92 EUR for the same journey, which reads as the app
		// lying. Measured 2026-08-20: bahn.de swapped the two D-Ticket parameters -
		// `dltv=true` now shows the D-Ticket chip and prices the uncovered
		// remainder, while `dlt=true` preselects the "Nur D-Ticket-Verbindungen"
		// filter and HIDES every uncovered train, including the one the link is for.
		const plain = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		const owned = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options(), {
			ownsDeutschlandTicket: true,
		})
		expect(param(plain, 'dltv')).toBe('false')
		expect(param(owned, 'dltv')).toBe('true')
		// Ownership must never switch the filter on: that is what hid a chosen ICE
		// behind "nur D-Ticket Verbindungen anzeigen" on bahn.de (tester report,
		// 2026-08-20, Stuttgart Flughafen/Messe -> Muenchen Hbf, ICE 519).
		expect(param(owned, 'dlt')).toBe('false')
	})

	it('sends the D-Ticket-only search option as dlt, which is the bahn.de filter', () => {
		const restricted = connectionShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options({ deutschlandTicketOnly: true }),
		)
		expect(param(restricted, 'dlt')).toBe('true')
	})

	it('flags a direct connection from the connection, not from the search option', () => {
		const direct = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options(), { direct: true })
		const withChange = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options())
		expect(param(direct, 'd')).toBe('true')
		// A one-change connection must never be filtered out of its own link.
		expect(param(withChange, 'd')).toBe('false')
	})

	it('sends the selected transport categories as bahn.de index codes', () => {
		const longDistance = connectionShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00',
			options({ products: ['ICE', 'EC_IC', 'IR'] }),
		)
		expect(param(longDistance, 'vm')).toBe('00,01,02')
		expect(param(connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options()), 'vm'))
			.toBe('00,01,02,03,04,05,06,07,08,09')
	})

	it('encodes a via stop as bahn.de encodes it', () => {
		const link = connectionShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00',
			options({ via: [{ id: 'A=1@O=Leipzig Hbf@', name: 'Leipzig Hbf', dwellMinutes: 60 }] }),
		)
		expect(JSON.parse(param(link, 'hz') as string)).toEqual([['A=1@O=Leipzig Hbf@', 'Leipzig Hbf', 60]])
		expect(param(connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options()), 'hz')).toBe('[]')
	})

	it('lists two travellers as two groups', () => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options({
			travellers: [
				{ type: 'ERWACHSENER', bahncard: 'BC25_2' },
				{ type: 'ERWACHSENER', bahncard: 'BC25_2' },
				{ type: 'KIND', bahncard: null },
			],
		}))
		expect(param(link, 'r')).toBe('13:17:KLASSE_2:2,11:16:KLASSENLOS:1')
	})
})

/**
 * Measured against bahn.de on 2026-08-06: adding `rd`, `rza` and `rz` to the
 * link this module already built turned it into DB's own round-trip flow -
 * Hinfahrt, Rueckfahrt, then one Gesamtpreis over both tickets. Without them
 * the traveller has to hold two links open and hope the second fare survives.
 */
describe('roundTripShopLink', () => {
	it('carries the return date alongside the outbound one', () => {
		const link = roundTripShopLink({ origin: BERLIN, destination: MUNICH }, '2026-09-10', '2026-09-14', options())
		expect(param(link, 'hd')).toBe('2026-09-10T00:00:00')
		expect(param(link, 'rd')).toBe('2026-09-14T00:00:00')
		expect(param(link, 'rza')).toBe('D')
	})

	it('still opens the best-price overview, so both legs show a Sparpreis', () => {
		expect(param(roundTripShopLink({ origin: BERLIN, destination: MUNICH }, '2026-09-10', '2026-09-14', options()), 'bp')).toBe('true')
	})

	it('reverses the via stops for the return leg', () => {
		// A via is stated in travel order, so replaying the outbound list would
		// route the return through Leipzig last - which nobody means by "ueber
		// Leipzig".
		const via = options({
			via: [
				{ id: 'A=1@O=Leipzig Hbf@', name: 'Leipzig Hbf', dwellMinutes: 0 },
				{ id: 'A=1@O=Erfurt Hbf@', name: 'Erfurt Hbf', dwellMinutes: 30 },
			],
		})
		const link = roundTripShopLink({ origin: BERLIN, destination: MUNICH }, '2026-09-10', '2026-09-14', via)
		expect(param(link, 'hz')).toBe('[["A=1@O=Leipzig Hbf@","Leipzig Hbf",0],["A=1@O=Erfurt Hbf@","Erfurt Hbf",30]]')
		expect(param(link, 'rz')).toBe('[["A=1@O=Erfurt Hbf@","Erfurt Hbf",30],["A=1@O=Leipzig Hbf@","Leipzig Hbf",0]]')
	})

	// The outbound half of a round trip books a specific train; the return date
	// rides along so DB's second step opens on the right day.
	it('rides along with a single connection when one is chosen', () => {
		const link = connectionShopLink(BERLIN, MUNICH, '2026-09-10T06:36:00Z', options(), { returnDay: '2026-09-14' })
		expect(param(link, 'hd')).toBe('2026-09-10T08:36:00')
		expect(param(link, 'rd')).toBe('2026-09-14T00:00:00')
	})

	it('leaves a one-way link exactly as it was', () => {
		expect(param(dayShopLink(BERLIN, MUNICH, '2026-09-10', options()), 'rd')).toBeNull()
		expect(param(connectionShopLink(BERLIN, MUNICH, '2026-09-10T06:36:00Z', options()), 'rd')).toBeNull()
	})
})

describe('parseShopLink', () => {
	it('reads a round trip back as one, so a pasted link keeps its return day', () => {
		const link = roundTripShopLink({ origin: BERLIN, destination: MUNICH }, '2026-09-10', '2026-09-14', options())
		expect(parseShopLink(link)?.returnDay).toBe('2026-09-14')
	})

	it('reports no return day for a one-way link', () => {
		expect(parseShopLink(dayShopLink(BERLIN, MUNICH, '2026-09-10', options()))?.returnDay).toBeNull()
	})

	it('reads back a link this module produced', () => {
		const original = options({
			firstClass: true,
			travellers: [{ type: 'SENIOR', bahncard: 'BC50_1' }, { type: 'KIND', bahncard: null }],
			products: ['ICE', 'EC_IC', 'IR'],
			bikeCarriage: true,
			maxTransfers: 0,
		})
		const parsed = parseShopLink(connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', original, {
			direct: true,
		}))
		expect(parsed).not.toBeNull()
		expect(parsed?.origin.name).toBe('München Hbf')
		expect(parsed?.origin.id).toBe(MUNICH.id)
		expect(parsed?.firstClass).toBe(true)
		expect(parsed?.travellers).toEqual([
			{ type: 'SENIOR', bahncard: 'BC50_1' },
			{ type: 'KIND', bahncard: null },
		])
		expect(parsed?.products).toEqual(['ICE', 'EC_IC', 'IR'])
		expect(parsed?.bikeCarriage).toBe(true)
		expect(parsed?.maxTransfers).toBe(0)
		expect(parsed?.departure).toBe('2026-08-25T09:19:00')
	})

	it('expands a traveller count into that many people', () => {
		const parsed = parseShopLink(
			'https://www.bahn.de/buchung/fahrplan/suche#soid=A%3D1%40O%3DA%40&zoid=A%3D1%40O%3DB%40&r=13%3A16%3AKLASSENLOS%3A3',
		)
		expect(parsed?.travellers).toHaveLength(3)
	})

	it('reads the D-Ticket filter back from dlt, matching what bahn.de preselects', () => {
		const restricted = connectionShopLink(
			MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options({ deutschlandTicketOnly: true }),
		)
		expect(parseShopLink(restricted)?.deutschlandTicketOnly).toBe(true)
		// The ownership flag is not the filter; reading it as one would import a
		// pasted D-Ticket-holder search as a restricted one.
		const owned = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', options(), {
			ownsDeutschlandTicket: true,
		})
		expect(parseShopLink(owned)?.deutschlandTicketOnly).toBe(false)
	})

	it('refuses a link with no location ids, which silently loses the date on bahn.de', () => {
		expect(parseShopLink('https://www.bahn.de/buchung/fahrplan/suche#so=Berlin&zo=M%C3%BCnchen')).toBeNull()
		expect(parseShopLink('https://example.com/#soid=a&zoid=b')).toBeNull()
		expect(parseShopLink('not a url')).toBeNull()
	})

	it.each<readonly [NonNullable<FareOptions['travellers'][number]['bahncard']>, string]>([
		['VC_AT', '13:20:KLASSENLOS:1'],
		['KTO_AT', '13:7:KLASSE_2:1'],
		['HT_CH', '13:21:KLASSENLOS:1'],
		['GA_CH_2', '13:1:KLASSE_2:1'],
		['GA_CH_1', '13:1:KLASSE_1:1'],
		['NS40_NL', '13:22:KLASSENLOS:1'],
		['NS100_NL', '13:34:KLASSENLOS:1'],
	])('encodes and round-trips international discount card %s as %s', (card, expected) => {
		const link = connectionShopLink(MUNICH, BERLIN, '2026-08-25T09:19:00+02:00', withCard(card))
		expect(param(link, 'r')).toBe(expected)
		expect(parseShopLink(link)?.travellers).toEqual([{ type: 'ERWACHSENER', bahncard: card }])
	})
})
