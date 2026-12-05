import { describe, expect, it } from 'vitest'
import { captureJourney, captureLeg, matchRow } from '../../src/lib/journey-capture.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { arrivalDelayMinutes, claimNotificationFor, journeyStatus, needsCapture } from '../../src/lib/journeys.js'
import type { Transport } from '../../src/lib/types.js'

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 691',
	category: 'ICE',
	number: '691',
	from: 'Berlin Hbf',
	to: 'München Hbf',
	fromExtId: '8098160',
	toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'j1', createdAt: 0, legs: [leg()], farePaidEur: null, lastCheckedAt: null, ...over,
})

/** A transport that answers one board payload, and records what it was asked. */
const boardTransport = (rows: unknown[], status = 200): Transport & { calls: unknown[] } => {
	const calls: unknown[] = []
	const transport = (async (request: unknown) => {
		calls.push(request)
		return {
			status,
			body: JSON.stringify({ bahnhofstafelAnkunftPositionen: rows.map(row => ({ ankunftsDatum: leg().arrival, ...(row as object) })) }),
			headers: {},
		}
	}) as unknown as Transport & { calls: unknown[] }
	transport.calls = calls
	return transport
}

describe('finding our train on the board', () => {
	it('matches on the train number, not the line text', () => {
		// `mitteltext` is "ICE 691" on one board and "ICE  691" on another, and the
		// leg's own `line` comes from the fare API - a different service entirely.
		// The number is the only field both sides agree on.
		const rows = [
			{ ankunftsDatum: leg().arrival, zugnummer: '1005', mitteltext: 'ICE 1005' },
			{ ankunftsDatum: leg().arrival, zugnummer: '691', mitteltext: 'ICE  691' },
		]
		expect(matchRow(rows, leg(), 'arrival')?.zugnummer).toBe('691')
	})

	it('ignores leading zeros on either side', () => {
		expect(matchRow([{ zugnummer: '0691', ankunftsDatum: leg().arrival }], leg({ number: '691' }), 'arrival')?.zugnummer).toBe('0691')
	})

	it('finds nothing for a leg with no train number', () => {
		expect(matchRow([{ zugnummer: '691', ankunftsDatum: leg().arrival }], leg({ number: null }), 'arrival')).toBeNull()
	})
})

describe('capturing one leg', () => {
	it('matches the booked arrival and destination when a train appears at nearby stops', async () => {
		const transport = boardTransport([
			{ zugnummer: '691', ankunftsDatum: '2026-08-12T11:52:00+02:00',
				ezAnkunftsDatum: '2026-08-12T12:01:00+02:00', abfrageOrt: { evaNr: '8000001' } },
			{ zugnummer: '691', ankunftsDatum: leg().arrival,
				ezAnkunftsDatum: '2026-08-12T12:09:00+02:00', abfrageOrt: { evaNr: '8000261' } },
		])
		expect((await captureLeg(transport, leg())).actualArrival).toBe('2026-08-12T12:09:00+02:00')
	})

	it.each(['invalid', '2026-08-12T13:13:00+02:00'])('does not capture the invalid or future value %s', async arrival => {
		const transport = boardTransport([{ zugnummer: '691', ankunftsDatum: leg().arrival, ezAnkunftsDatum: arrival }])
		expect((await captureLeg(transport, leg(), Date.parse('2026-08-12T12:30:00+02:00'))).actualArrival).toBeNull()
	})

	it('reads the real arrival from ezAnkunftsDatum', async () => {
		const transport = boardTransport([
			{ zugnummer: '691', ankunftsDatum: '2026-08-12T12:00:00+02:00',
				ezAnkunftsDatum: '2026-08-12T13:13:00+02:00' },
		])
		expect(await captureLeg(transport, leg())).toEqual({
			actualArrival: '2026-08-12T13:13:00+02:00', cancelled: false,
		})
	})

	it('asks the ARRIVAL station around the scheduled arrival', async () => {
		// Not the departure station and not "now": DB returns a window around the
		// time asked for, which is what lets a train already an hour late still be
		// found on the board.
		const transport = boardTransport([])
		await captureLeg(transport, leg())
		const request = transport.calls[0] as { url: string, body: string }
		expect(request.url).toMatch(/bahnhofstafel\/ankunft$/)
		expect(JSON.parse(request.body)).toMatchObject({
			ursprungsBahnhofId: '8000261', datum: '2026-08-12', anfrageZeit: '12:00',
		})
	})

	it('reports no arrival rather than a punctual one when the board has no realtime', async () => {
		// This is the state a past day returns: HTTP 200, plain timetable, no
		// `ezAnkunftsDatum`. Reading it as "arrived on time" is the exact lie the
		// whole `nicht-erfasst` state exists to prevent.
		const transport = boardTransport([{ zugnummer: '691', ankunftsDatum: '2026-08-12T12:00:00+02:00' }])
		expect(await captureLeg(transport, leg())).toEqual({ actualArrival: null, cancelled: false })
	})

	it('reads a cancellation off the realtime notes', async () => {
		const transport = boardTransport([
			{ zugnummer: '691', echtzeitNotizen: [{ prio: 'HOCH', text: 'Zug fällt aus' }] },
		])
		expect(await captureLeg(transport, leg())).toEqual({ actualArrival: null, cancelled: true })
	})

	it.each([
		'Der Zug faellt heute aus.',
		'Der Zug entfaellt.',
		'Der Zug wurde gecancelt.',
	])('recognises the board cancellation %s', async text => {
		const transport = boardTransport([
			{ zugnummer: '691', echtzeitNotizen: [{ prio: 'HOCH', text }] },
		])

		expect(await captureLeg(transport, leg())).toEqual({ actualArrival: null, cancelled: true })
	})

	it('throws on a transport failure rather than reporting no delay', async () => {
		await expect(captureLeg(boardTransport([], 503), leg())).rejects.toThrow(/503/)
	})
})

describe('capturing a whole journey', () => {
	it('rechecks a future arrival left by an older version instead of freezing it', async () => {
		const premature = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		const transport = boardTransport([{ zugnummer: '691', ezAnkunftsDatum: '2026-08-12T13:30:00+02:00' }])
		const captured = await captureJourney(transport, premature, Date.parse('2026-08-12T12:30:00+02:00'))
		expect(transport.calls).toHaveLength(1)
		expect(captured.legs[0].actualArrival).toBeNull()
	})

	it('keeps the reported ICE 693 ride running until the updated arrival has passed', async () => {
		const ride = journey({ legs: [leg({
			line: 'ICE 693', number: '693', from: 'Leipzig Hbf', to: 'Stuttgart Hbf',
			departure: '2026-10-19T16:49:00+02:00', arrival: '2026-10-19T21:11:00+02:00',
		})] })
		const at = (time: string) => Date.parse(`2026-10-19T${time}:00+02:00`)
		const board = (time: string) => boardTransport([{
			zugnummer: '693', ankunftsDatum: ride.legs[0].arrival,
			ezAnkunftsDatum: `2026-10-19T${time}:00+02:00`,
		}])
		const first = await captureJourney(board('21:48'), ride, at('20:30'))
		expect(first.legs[0].actualArrival).toBeNull()
		expect(journeyStatus(first, at('20:30'))).toBe('laeuft')
		expect(claimNotificationFor(ride, first)).toBeNull()
		expect(needsCapture(first, at('21:50'))).toBe(true)
		const later = await captureJourney(board('22:06'), first, at('21:50'))
		expect(later.legs[0].actualArrival).toBeNull()
		expect(claimNotificationFor(first, later)).toBeNull()
		const arrived = await captureJourney(board('22:06'), later, at('22:10'))
		expect(journeyStatus(arrived, at('22:10'))).toBe('gefahren')
		expect(arrivalDelayMinutes(arrived)).toBe(55)
		expect(claimNotificationFor(later, arrived)?.title).toContain('+55 min')
	})

	it('leaves a leg untouched when its request fails', async () => {
		// A dropped connection is not an observation. Writing it as "not late"
		// would freeze a wrong answer into a claim the traveller never gets.
		const failing = (async () => { throw new Error('offline') }) as unknown as Transport
		const captured = await captureJourney(failing, journey(), 1000)
		expect(captured.legs[0].actualArrival).toBeNull()
		expect(captured.legs[0].cancelled).toBe(false)
		expect(captured.lastCheckedAt).toBe(1000)
	})

	it('does not re-ask a leg it has already observed', async () => {
		const transport = boardTransport([{ zugnummer: '691', ezAnkunftsDatum: '2026-08-12T13:13:00+02:00' }])
		const done = journey({ legs: [leg({ actualArrival: '2026-08-12T12:05:00+02:00' })] })
		const captured = await captureJourney(transport, done, Date.parse('2026-08-12T12:10:00+02:00'))
		expect(transport.calls).toHaveLength(0)
		expect(captured.legs[0].actualArrival).toBe('2026-08-12T12:05:00+02:00')
	})

	it('records the arrival it found', async () => {
		const transport = boardTransport([{ zugnummer: '691', ezAnkunftsDatum: '2026-08-12T13:13:00+02:00' }])
		const captured = await captureJourney(transport, journey(), Date.parse('2026-08-12T13:20:00+02:00'))
		expect(captured.legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
	})
})
