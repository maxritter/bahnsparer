// Announced-delay alerts for tracked journeys: the due-gating, the notify
// threshold with its worsening step, the cancellation path, the alternative
// lookup at an endangered transfer, and the board request against a measured
// fixture shape.

import { describe, expect, it, vi } from 'vitest'
import {
	checkJourneyDelays, delayNotificationId, dueForDelayCheck, resolveDelayNotification,
} from '../../src/lib/journey-delay.js'
import { claimNotificationId, mergeJourneyObservations } from '../../src/lib/journeys.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { Transport } from '../../src/lib/types.js'

const NOW = Date.parse('2026-08-20T08:00:00+02:00')

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 802',
	category: 'ICE',
	number: '802',
	from: 'Hamburg Hbf',
	to: 'Berlin Hbf',
	fromExtId: '8002549',
	toExtId: '8011160',
	departure: '2026-08-20T09:01:00+02:00',
	arrival: '2026-08-20T10:55:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (over: Partial<TrackedJourney> = {}, legs?: TrackedLeg[]): TrackedJourney => ({
	id: 'j1',
	createdAt: NOW,
	legs: legs ?? [leg()],
	farePaidEur: null,
	lastCheckedAt: null,
	...over,
})

/** Hamburg -> Muenchen via Berlin, 15 minutes to change trains. */
const twoLegs = (): TrackedLeg[] => [
	leg(),
	leg({
		line: 'ICE 503', number: '503',
		from: 'Berlin Hbf', to: 'München Hbf',
		fromExtId: '8011160', toExtId: '8000261',
		departure: '2026-08-20T11:10:00+02:00', arrival: '2026-08-20T15:02:00+02:00',
	}),
]

const boardTransport = (rows: unknown[]): Transport =>
	vi.fn(async () => ({
		status: 200,
		headers: {},
		body: JSON.stringify({ bahnhofstafelAbfahrtPositionen: rows }),
	})) as unknown as Transport

const noApi = {} as DbApi

const apiWith = (connections: unknown[]): { api: DbApi, journeysAt: ReturnType<typeof vi.fn> } => {
	const journeysAt = vi.fn(async () => connections)
	return {
		api: {
			locations: vi.fn(async (name: string) => (name.includes('Berlin')
				? [{ id: 'L-B', extId: '8011160', name: 'Berlin Hbf' }]
				: [{ id: 'L-M', extId: '8000261', name: 'M\u00fcnchen Hbf' }])),
			journeysAt,
		} as unknown as DbApi,
		journeysAt,
	}
}

const ALTERNATIVE = {
	departure: '2026-08-20T11:28:00+02:00',
	arrival: '2026-08-20T14:58:00+02:00',
	durationMs: 0,
	changes: 0,
	price: null,
	refreshToken: 'alt',
	legs: [{
		line: 'ICE 605', product: 'ICE', from: 'Berlin Hbf', to: 'München Hbf',
		departure: '2026-08-20T11:28:00+02:00', arrival: '2026-08-20T14:58:00+02:00',
		fromPlatform: null, toPlatform: null, direction: null,
		amenities: [], occupancy: null, cancelled: false,
	}],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
}

describe('what is due for a delay check', () => {
	it('never checks a DB booking that has been fully cancelled', async () => {
		const cancelled = journey({ source: {
			kind: 'db-account', externalRef: 'cancelled-order', fingerprint: 'cancelled-ride', bookingCancelled: true,
		} })
		const transport = boardTransport([])
		expect(dueForDelayCheck([cancelled], NOW)).toEqual([])
		const result = await checkJourneyDelays(transport, noApi, [cancelled], NOW)
		expect(transport).not.toHaveBeenCalled()
		expect(result.alerts).toEqual([])
	})

	it('checks a booked journey only inside the announcement window', () => {
		const near = journey()
		const far = journey({ id: 'far' }, [leg({
			departure: '2026-08-20T12:00:00+02:00', arrival: '2026-08-20T13:00:00+02:00',
		})])
		expect(dueForDelayCheck([near, far], NOW).map(one => one.id)).toEqual(['j1'])
	})

	it('uses the adopted departure for the announcement window', () => {
		const rerouted = journey({
			bookedLegs: [leg({ departure: '2026-08-20T07:30:00+02:00' })], routeUpdatedAt: NOW,
			legs: [leg({ departure: '2026-08-20T12:00:00+02:00', arrival: '2026-08-20T14:00:00+02:00' })],
		})
		expect(dueForDelayCheck([rerouted], NOW)).toEqual([])
	})

	it('does not re-ask within ten minutes, and never after the ride', () => {
		const fresh = journey({ delayCheckedAt: NOW - 5 * 60_000 })
		const done = journey({ id: 'done' }, [leg({
			departure: '2026-08-19T09:01:00+02:00', arrival: '2026-08-19T10:55:00+02:00',
			actualArrival: '2026-08-19T10:57:00+02:00',
		})])
		expect(dueForDelayCheck([fresh, done], NOW)).toEqual([])
	})
})

describe('the delay check', () => {
	it('follows an adopted train rather than the original booked route', async () => {
		const currentLeg = leg({ line: 'ICE 999', number: '999', departure: '2026-08-20T09:20:00+02:00' })
		const rerouted = journey({ bookedLegs: [leg()], routeUpdatedAt: NOW, legs: [currentLeg] })
		const transport = boardTransport([{
			zugnummer: '999', abgangsDatum: currentLeg.departure, ezAbgangsDatum: '2026-08-20T09:40:00+02:00',
		}])
		const result = await checkJourneyDelays(transport, noApi, [rerouted], NOW)
		expect(result.alerts).toHaveLength(1)
		expect(result.alerts[0].title).toBe('ICE 999: +20 min')
		expect(result.journeys[0].bookedLegs).toEqual(rerouted.bookedLegs)
	})

	it('reads the departure board and reports an announced delay with the arrival estimate', async () => {
		const transport = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:13:00+02:00',
		}])
		const { journeys, alerts } = await checkJourneyDelays(transport, noApi, [journey()], NOW)

		expect(alerts).toHaveLength(1)
		// The N1 wording (2026-08 design): the train and its delay in the title,
		// DB's own shifted arrival in the body - never the model window.
		expect(alerts[0].title).toBe('ICE 802: +12 min')
		expect(alerts[0].body).toBe('Neue Ankunft Berlin Hbf 11:07.')
		expect(journeys[0].delayCheckedAt).toBe(NOW)
		expect(journeys[0].notifiedDelays).toEqual({ 'ICE 802:2026-08-20T09:01:00+02:00': 12 })
	})

	it('stays quiet under five minutes and until a known delay worsens by five more', async () => {
		const small = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:04:00+02:00',
		}])
		const quiet = await checkJourneyDelays(small, noApi, [journey()], NOW)
		expect(quiet.alerts).toEqual([])
		expect(quiet.journeys[0].delayCheckedAt).toBe(NOW)

		const known = journey({
			notifiedDelays: { 'ICE 802:2026-08-20T09:01:00+02:00': 12 },
		})
		const worse = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:15:00+02:00',
		}])
		const still = await checkJourneyDelays(worse, noApi, [known], NOW)
		expect(still.alerts).toEqual([])

		const jump = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:18:00+02:00',
		}])
		const again = await checkJourneyDelays(jump, noApi, [known], NOW)
		expect(again.alerts).toHaveLength(1)
		expect(again.alerts[0].title).toBe('ICE 802: +17 min')
	})

	it('names the tightening transfer and one reachable alternative', async () => {
		const transport = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:13:00+02:00',
		}])
		const { api, journeysAt } = apiWith([ALTERNATIVE])
		const { alerts } = await checkJourneyDelays(transport, api, [journey({}, twoLegs())], NOW)

		expect(alerts).toHaveLength(1)
		expect(alerts[0].title).toBe('ICE 802: +12 min')
		expect(alerts[0].body).toBe(
			'Neue Ankunft München Hbf 15:14. Dein Umstieg in Berlin Hbf wird knapp (3 min). '
			+ 'Nächste erreichbare Verbindung: ICE 605, Ankunft 14:58. Ob dein Ticket gilt, entscheidet die DB.',
		)
		expect(journeysAt).toHaveBeenCalledTimes(1)
	})

	it('reports a lost transfer as endangered, with the one reachable alternative', async () => {
		const transport = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:21:00+02:00',
		}])
		const { api } = apiWith([ALTERNATIVE])
		const { alerts } = await checkJourneyDelays(transport, api, [journey({}, twoLegs())], NOW)

		expect(alerts[0].title).toBe('Anschluss in Berlin Hbf gefährdet')
		expect(alerts[0].body).toBe(
			'ICE 503 ist nach aktuellem Stand nicht erreichbar. '
			+ 'Nächste erreichbare Verbindung: ICE 605, Ankunft 14:58. Ob dein Ticket gilt, entscheidet die DB.',
		)
	})

	it('says so when no reachable alternative was found for a lost transfer', async () => {
		const transport = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			ezAbgangsDatum: '2026-08-20T09:21:00+02:00',
		}])
		const { api } = apiWith([])
		const { alerts } = await checkJourneyDelays(transport, api, [journey({}, twoLegs())], NOW)

		expect(alerts[0].body).toBe(
			'ICE 503 ist nach aktuellem Stand nicht erreichbar. Öffne die Fahrt für erreichbare Alternativen.',
		)
	})

	it('reports a cancellation once', async () => {
		const transport = boardTransport([{
			zugnummer: '802',
			abgangsDatum: '2026-08-20T09:01:00+02:00',
			echtzeitNotizen: [{ text: 'Halt fällt aus' }],
		}])
		const first = await checkJourneyDelays(transport, noApi, [journey()], NOW)
		expect(first.alerts).toHaveLength(1)
		expect(first.alerts[0].title).toBe('ICE 802 fällt aus')
		expect(first.alerts[0].body).toBe(
			'Zwischen Hamburg Hbf und Berlin Hbf. Öffne die Fahrt für erreichbare Alternativen.',
		)

		const second = await checkJourneyDelays(transport, noApi, first.journeys.map(one => ({
			...one, delayCheckedAt: null,
		})), NOW)
		expect(second.alerts).toEqual([])
	})

	it('leaves the journey untouched when the board cannot be reached', async () => {
		const failing = vi.fn(async () => { throw new Error('offline') }) as unknown as Transport
		const { journeys, alerts } = await checkJourneyDelays(failing, noApi, [journey()], NOW)
		expect(alerts).toEqual([])
		expect(journeys[0].delayCheckedAt ?? null).toBeNull()
	})
})

describe('the notification id', () => {
	it('is stable, resolvable and never the claim id', () => {
		expect(delayNotificationId('j1')).toBe(delayNotificationId('j1'))
		expect(delayNotificationId('j1')).not.toBe(claimNotificationId('j1'))
		expect(resolveDelayNotification(delayNotificationId('j1'), [journey()])).toBe('j1')
		expect(resolveDelayNotification(123456, [journey()])).toBeNull()
	})
})

describe('the runner-owned delay state', () => {
	it('survives a UI save of the same route', () => {
		const runner = journey({
			delayCheckedAt: NOW - 60_000,
			notifiedDelays: { 'ICE 802:2026-08-20T09:01:00+02:00': 12 },
		})
		const [merged] = mergeJourneyObservations([journey()], [runner])
		expect(merged.delayCheckedAt).toBe(NOW - 60_000)
		expect(merged.notifiedDelays).toEqual({ 'ICE 802:2026-08-20T09:01:00+02:00': 12 })
	})
})
