import { describe, expect, it } from 'vitest'
import {
	CAPTURE_GRACE_MS, arrivalDelayMinutes, claimNotificationFor, dueForCapture, effectiveJourneyPrice,
	journeyCompensation,
	journeyStatus, mergeJourneyObservations, needsCapture, readableJourneys, resolveClaimNotification,
	replaceExistingTicketConnection, takeRescueConnection, trackJourney, trackedJourneyLegs,
	travelDayCompanionJourney,
	type TrackedJourney, type TrackedLeg,
} from '../../src/lib/journeys.js'
import type { Connection } from '../../src/lib/types.js'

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
	id: 'j1',
	createdAt: Date.parse('2026-08-10T10:00:00+02:00'),
	legs: [leg()],
	farePaidEur: null,
	lastCheckedAt: null,
	...over,
})

const at = (iso: string): number => Date.parse(iso)

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	durationMs: 4 * 60 * 60 * 1000,
	changes: 0,
	price: 49.99,
	legs: [{
		...leg(),
		product: 'ICE',
		fromUic: null,
		toUic: null,
		fromPlatform: '7',
		toPlatform: '12',
		fromPlatformActual: null,
		toPlatformActual: null,
		departureRealtime: null,
		arrivalRealtime: null,
		samePlatformAfter: false,
		direction: 'M\u00fcnchen Hbf',
		amenities: [],
		occupancy: null,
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
	...over,
})

describe('recording a selected connection', () => {
	it('keeps its complete search price as an editable fare', () => {
		const tracked = trackJourney(connection(), at('2026-08-01T10:00:00+02:00'))

		expect(tracked.farePaidEur).toBe(49.99)
		expect(tracked.fareSource).toBe('search')
	})

	it('does not turn a partial connection price into the fare for the whole journey', () => {
		const tracked = trackJourney(
			connection({ price: 19.99, hasPartialPrice: true }),
			at('2026-08-01T10:00:00+02:00'),
		)

		expect(tracked.farePaidEur).toBeNull()
		expect(tracked.fareSource).toBeUndefined()
	})

	it('records a manually entered Flex ticket without reusing the connection fare', () => {
		const tracked = trackJourney(
			connection({ price: 19.99 }),
			at('2026-08-01T10:00:00+02:00'),
			undefined,
			{
				farePaidEur: 89.9,
				existingTicket: {
					kind: 'flex', source: 'manual', validity: 'self-confirmed', boughtWithDb: true,
				},
			},
		)

		expect(tracked.farePaidEur).toBe(89.9)
		expect(tracked.fareSource).toBe('manual')
		expect(tracked.existingTicket).toEqual({
			kind: 'flex', source: 'manual', validity: 'self-confirmed', boughtWithDb: true,
		})
	})
})

describe('an existing flexible ticket', () => {
	it('replaces the planned train without preserving the old schedule as a disruption baseline', () => {
		const current = journey({
			existingTicket: { kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true },
			farePaidEur: 89.9,
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		const replacement = connection({
			departure: '2026-08-12T09:00:00+02:00',
			arrival: '2026-08-12T13:00:00+02:00',
			legs: [{ ...connection().legs[0], departure: '2026-08-12T09:00:00+02:00', arrival: '2026-08-12T13:00:00+02:00' }],
		})

		const updated = replaceExistingTicketConnection(current, replacement, 900)
		expect(updated?.legs[0].departure).toBe('2026-08-12T09:00:00+02:00')
		expect(updated?.bookedLegs).toBeUndefined()
		expect(updated?.farePaidEur).toBe(89.9)
		expect(updated?.existingTicket?.source).toBe('db-account')
		expect(updated?.routeUpdatedAt).toBe(900)
		expect(updated?.routeChangeKind).toBe('ticket-choice')
	})

	it('calculates an effective price only from an actually received reimbursement', () => {
		expect(effectiveJourneyPrice(journey({ farePaidEur: 89.9 }))).toBeNull()
		expect(effectiveJourneyPrice(journey({
			farePaidEur: 89.9,
			compensationReceivedEur: 44.95,
			compensationUpdatedAt: 100,
		}))).toBe(44.95)
	})
})

describe('where a journey is in its life', () => {
	it('is gebucht before it leaves', () => {
		expect(journeyStatus(journey(), at('2026-08-12T07:00:00+02:00'))).toBe('gebucht')
	})

	it('is laeuft between departure and the end of the capture window', () => {
		expect(journeyStatus(journey(), at('2026-08-12T10:00:00+02:00'))).toBe('laeuft')
		// Still laeuft an hour past the scheduled arrival: a capture may yet land,
		// and calling it "not recorded" while the train is still running is the
		// same error as calling it punctual.
		expect(journeyStatus(journey(), at('2026-08-12T13:00:00+02:00'))).toBe('laeuft')
	})

	it('is gefahren once the arrival has actually been observed', () => {
		const observed = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		expect(journeyStatus(observed, at('2026-08-12T13:20:00+02:00'))).toBe('gefahren')
	})

	it('keeps a prematurely stored future arrival in the running capture window', () => {
		const premature = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		expect(journeyStatus(premature, at('2026-08-12T12:30:00+02:00'))).toBe('laeuft')
		expect(needsCapture(premature, at('2026-08-12T12:30:00+02:00'))).toBe(true)
	})

	it('drops a future persisted arrival before it can merge back from storage', () => {
		const premature = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		expect(readableJourneys([premature], at('2026-08-12T12:30:00+02:00'))[0].legs[0].actualArrival).toBeNull()
		expect(premature.legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
		expect(readableJourneys([premature], at('2026-08-12T13:20:00+02:00'))[0].legs[0].actualArrival).toBe(premature.legs[0].actualArrival)
	})

	it('is gefahren for a cancelled train, which is an outcome and not a gap', () => {
		const cancelled = journey({ legs: [leg({ cancelled: true })] })
		expect(journeyStatus(cancelled, at('2026-08-12T13:00:00+02:00'))).toBe('gefahren')
	})

	it('is nicht-erfasst once the window closes with nothing observed', () => {
		// The app was never open and no background run landed inside the window.
		// DB serves realtime for the current day only, so this can never become
		// known - and saying so is the whole point of the state.
		const after = at('2026-08-12T12:00:00+02:00') + CAPTURE_GRACE_MS + 60_000
		expect(journeyStatus(journey(), after)).toBe('nicht-erfasst')
	})
})

describe('what the journey actually cost in time', () => {
	it('reports null when the arrival was never observed, NOT zero', () => {
		// The defect this guards: rendering an unobserved arrival as "0 min" tells
		// the traveller their train was punctual when nobody looked, and withholds
		// a claim they may be owed.
		expect(arrivalDelayMinutes(journey())).toBeNull()
	})

	it('measures the delay against the scheduled arrival', () => {
		const late = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		expect(arrivalDelayMinutes(late)).toBe(73)
	})

	it('reports an early arrival as zero rather than as a negative', () => {
		const early = journey({ legs: [leg({ actualArrival: '2026-08-12T11:57:00+02:00' })] })
		expect(arrivalDelayMinutes(early)).toBe(0)
	})

	it('measures the LAST leg, not the first', () => {
		const twoLegs = journey({
			legs: [
				leg({ to: 'Nürnberg Hbf', arrival: '2026-08-12T10:00:00+02:00',
					actualArrival: '2026-08-12T10:40:00+02:00' }),
				leg({ from: 'Nürnberg Hbf', departure: '2026-08-12T10:20:00+02:00',
					actualArrival: '2026-08-12T12:05:00+02:00' }),
			],
		})
		expect(arrivalDelayMinutes(twoLegs)).toBe(5)
	})

	it('keeps the booked arrival as the compensation baseline after taking an alternative', () => {
		const booked = journey({
			legs: [
				leg({ to: 'Hannover Hbf', toExtId: '8000152', arrival: '2026-08-12T10:00:00+02:00' }),
				leg({ line: 'ICE 645', number: '645', from: 'Hannover Hbf', fromExtId: '8000152',
					departure: '2026-08-12T10:15:00+02:00' }),
			],
		})
		const replacement = connection({
			departure: '2026-08-12T10:30:00+02:00',
			arrival: '2026-08-12T13:00:00+02:00',
			legs: [{
				...connection().legs[0], line: 'ICE 579', number: '579',
				from: 'Hannover Hbf', fromExtId: '8000152', to: 'M\u00fcnchen Hbf',
				departure: '2026-08-12T10:30:00+02:00', arrival: '2026-08-12T13:00:00+02:00',
			}],
		})

		const rerouted = takeRescueConnection(booked, 0, replacement, 500)
		expect(rerouted).not.toBeNull()
		if (!rerouted) return
		rerouted.legs[1].actualArrival = '2026-08-12T13:10:00+02:00'

		expect(rerouted.bookedLegs?.map(one => one.line)).toEqual(['ICE 691', 'ICE 645'])
		expect(rerouted.legs.map(one => one.line)).toEqual(['ICE 691', 'ICE 579'])
		expect(arrivalDelayMinutes(rerouted)).toBe(70)
		expect(journeyCompensation({ ...rerouted, farePaidEur: 80 })?.rate).toBe(0.25)
	})
})

describe('taking an alternative connection', () => {
	const original = journey({
		lastCheckedAt: 400,
		legs: [
			leg({ to: 'Hannover Hbf', toExtId: '8000152', arrival: '2026-08-12T10:00:00+02:00',
				actualArrival: '2026-08-12T10:20:00+02:00' }),
			leg({ line: 'ICE 645', number: '645', from: 'Hannover Hbf', fromExtId: '8000152',
				departure: '2026-08-12T10:15:00+02:00' }),
		],
	})
	const replacement = connection({
		departure: '2026-08-12T10:30:00+02:00',
		arrival: '2026-08-12T13:00:00+02:00',
		legs: [{
			...connection().legs[0], line: 'ICE 579', number: '579',
			from: 'Hannover Hbf', fromExtId: '8000152', to: 'M\u00fcnchen Hbf',
			departure: '2026-08-12T10:30:00+02:00', arrival: '2026-08-12T13:00:00+02:00',
		}],
	})

	it('keeps the travelled prefix, replaces the suffix and resets capture timing', () => {
		const updated = takeRescueConnection(original, 0, replacement, 900)
		expect(updated).not.toBeNull()
		expect(updated?.legs[0].actualArrival).toBe('2026-08-12T10:20:00+02:00')
		expect(updated?.legs[1]).toMatchObject({ line: 'ICE 579', actualArrival: null, cancelled: false })
		expect(updated?.lastCheckedAt).toBeNull()
		expect(updated?.routeUpdatedAt).toBe(900)
		expect(updated?.routeChangeKind).toBe('disruption-rescue')
	})

	it('replaces a single cancelled train from its origin when there is no travelled prefix', () => {
		const cancelled = journey({ legs: [leg({ cancelled: true })] })
		const updated = takeRescueConnection(cancelled, -1, replacement, 900)

		expect(updated?.legs.map(one => one.line)).toEqual(['ICE 579'])
		expect(updated?.bookedLegs?.map(one => one.line)).toEqual(['ICE 691'])
	})

	it('keeps the first booked route through repeated reroutes', () => {
		const once = takeRescueConnection(original, 0, replacement, 900)
		const twice = once ? takeRescueConnection(once, 0, connection({
			...replacement,
			legs: [{ ...replacement.legs[0], line: 'ICE 881', number: '881' }],
		}), 1_000) : null

		expect(twice?.bookedLegs?.map(one => one.line)).toEqual(['ICE 691', 'ICE 645'])
		expect(twice?.legs.map(one => one.line)).toEqual(['ICE 691', 'ICE 881'])
	})

	it('does not let an old runner route donate observations by array index', () => {
		const updated = takeRescueConnection(original, 0, replacement, 900)
		expect(updated).not.toBeNull()
		if (!updated) return
		const oldRunner = {
			...original,
			legs: [original.legs[0], { ...original.legs[1], actualArrival: '2026-08-12T12:40:00+02:00', cancelled: true }],
		}
		const [merged] = mergeJourneyObservations([updated], [oldRunner])

		expect(merged.legs.map(one => one.line)).toEqual(['ICE 691', 'ICE 579'])
		expect(merged.legs[1].actualArrival).toBeNull()
		expect(merged.legs[1].cancelled).toBe(false)
	})
})

describe('the local arrival notification', () => {
	it('names the possible compensation once a captured arrival crosses 60 minutes with a known fare', () => {
		const before = journey({ farePaidEur: 38 })
		const after = journey({ farePaidEur: 38, legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })] })
		const notice = claimNotificationFor(before, after)

		// 25 % of 38,00 EUR: the amount the card will show, in the title.
		expect(notice?.title).toBe('M\u00f6gliche Entsch\u00e4digung: 9,50 \u20ac')
		expect(notice?.body).toBe('1 h 15 min Versp\u00e4tung erfasst. Die Fakten f\u00fcr den DB-Antrag liegen bereit.')
		expect(resolveClaimNotification(notice?.id ?? 0, [after])).toBe('j1')
		expect(claimNotificationFor(after, after)).toBeNull()
	})

	it('asks to check the rights instead of naming an amount while the fare is unknown', () => {
		const before = journey()
		const after = journey({ legs: [leg({ actualArrival: '2026-08-12T13:00:00+02:00' })] })
		const notice = claimNotificationFor(before, after)

		expect(notice?.title).toBe('Fahrgastrechte pr\u00fcfen: Berlin Hbf \u2192 M\u00fcnchen Hbf')
		// Hours once the delay passes one (tester request, 2026-08-20): the
		// statutory 60-minute threshold case reads "1 h", not "60 Min".
		expect(notice?.body).toContain('1 h Versp\u00e4tung erfasst')
	})

	it('reports a captured delay under an hour as a fact without a claim', () => {
		const notice = claimNotificationFor(
			journey(),
			journey({ legs: [leg({ actualArrival: '2026-08-12T12:53:00+02:00' })] }),
		)

		expect(notice?.title).toBe('Ankunft erfasst: +53 min')
		expect(notice?.body).toBe('Unter 60 min \u2013 kein Anspruch nach Fahrgastrechten. Deine Bilanz ist aktualisiert.')
	})

	it('stays silent under five minutes and for unknown arrivals', () => {
		expect(claimNotificationFor(journey(), journey())).toBeNull()
		expect(claimNotificationFor(
			journey(),
			journey({ legs: [leg({ actualArrival: '2026-08-12T12:04:00+02:00' })] }),
		)).toBeNull()
	})
})

describe('the compensation a journey earns', () => {
	it('is null while the arrival is unobserved, even with a fare', () => {
		expect(journeyCompensation(journey({ farePaidEur: 89.9 }))).toBeNull()
	})

	it('is null while the fare is unknown, even with a measured delay', () => {
		// The app never learns the price - booking happens on bahn.de - so this is
		// genuinely unknown. "0,00 EUR" would read as "you are owed nothing".
		const late = journey({ legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })] })
		expect(journeyCompensation(late)).toBeNull()
	})

	it('applies the statutory 25 % from 60 minutes', () => {
		const late = journey({
			farePaidEur: 89.9,
			legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })],
		})
		expect(journeyCompensation(late)).toEqual({
			rate: 0.25, gross: 22.48, payout: 22.48, belowMinimum: false,
		})
	})

	it('pays nothing under an hour late', () => {
		const slightlyLate = journey({
			farePaidEur: 89.9,
			legs: [leg({ actualArrival: '2026-08-12T12:40:00+02:00' })],
		})
		expect(journeyCompensation(slightlyLate)?.payout).toBe(0)
	})
})

describe('when a capture is worth a request', () => {
	it('spends nothing before the journey departs', () => {
		// The request budget in bahnsparer-db-api.md is not suspended for this
		// feature: a tracked journey costs requests inside its travel window only.
		expect(needsCapture(journey(), at('2026-08-12T07:00:00+02:00'))).toBe(false)
	})

	it('spends nothing once the window has closed unobserved', () => {
		const after = at('2026-08-12T12:00:00+02:00') + CAPTURE_GRACE_MS + 60_000
		expect(needsCapture(journey(), after)).toBe(false)
	})

	it('captures while the journey is running', () => {
		expect(needsCapture(journey(), at('2026-08-12T10:00:00+02:00'))).toBe(true)
	})

	it('does not re-ask within ten minutes of the last attempt', () => {
		const justChecked = journey({ lastCheckedAt: at('2026-08-12T09:55:00+02:00') })
		expect(needsCapture(justChecked, at('2026-08-12T10:00:00+02:00'))).toBe(false)
		expect(needsCapture(justChecked, at('2026-08-12T10:06:00+02:00'))).toBe(true)
	})

	it('picks out only the journeys a run should look at', () => {
		const running = journey({ id: 'now' })
		const future = journey({
			id: 'later',
			legs: [leg({ departure: '2026-08-20T08:00:00+02:00', arrival: '2026-08-20T12:00:00+02:00' })],
		})
		expect(dueForCapture([running, future], at('2026-08-12T10:00:00+02:00')).map(one => one.id))
			.toEqual(['now'])
	})
})

describe('live journey data', () => {
	it('rebuilds the booked train legs without inventing missing live values', () => {
		expect(trackedJourneyLegs(journey())[0]).toMatchObject({
			line: 'ICE 691', product: 'ICE', from: 'Berlin Hbf', to: 'München Hbf',
			fromPlatform: null, toPlatform: null, departureRealtime: null,
			arrivalRealtime: null, samePlatformAfter: false,
		})
	})
})

describe('the journey the Fahrten tab opens by itself on its travel day', () => {
	it('opens the running journey', () => {
		const running = journey()
		expect(travelDayCompanionJourney([running], at('2026-08-12T10:00:00+02:00'))).toBe(running)
	})

	it('opens a booked journey on the morning of its travel day, before departure', () => {
		const today = journey()
		expect(travelDayCompanionJourney([today], at('2026-08-12T06:00:00+02:00'))).toBe(today)
	})

	it('opens nothing for a journey on another day', () => {
		const future = journey()
		expect(travelDayCompanionJourney([future], at('2026-08-10T09:00:00+02:00'))).toBeNull()
		expect(travelDayCompanionJourney([future], at('2026-08-13T09:00:00+02:00'))).toBeNull()
	})

	it('prefers the running journey over a later booked one on the same day', () => {
		const running = journey({ id: 'run' })
		const evening = journey({
			id: 'later',
			legs: [leg({ departure: '2026-08-12T18:00:00+02:00', arrival: '2026-08-12T22:00:00+02:00' })],
		})
		expect(travelDayCompanionJourney([evening, running], at('2026-08-12T10:00:00+02:00'))?.id).toBe('run')
	})

	it('opens the earlier of two still-booked journeys of the day', () => {
		const morning = journey({ id: 'morning' })
		const evening = journey({
			id: 'evening',
			legs: [leg({ departure: '2026-08-12T18:00:00+02:00', arrival: '2026-08-12T22:00:00+02:00' })],
		})
		expect(travelDayCompanionJourney([evening, morning], at('2026-08-12T06:00:00+02:00'))?.id).toBe('morning')
	})

	it('reads the travel day in Europe/Berlin, not in the device timezone', () => {
		// 23:30 UTC on the 11th is already 01:30 on the 12th in Berlin - the
		// journey's travel day has begun even though UTC still says yesterday.
		const today = journey()
		expect(travelDayCompanionJourney([today], at('2026-08-11T23:30:00Z'))).toBe(today)
	})

	it('opens nothing once the arrival is recorded', () => {
		const done = journey({ legs: [leg({ actualArrival: '2026-08-12T12:05:00+02:00' })] })
		expect(travelDayCompanionJourney([done], at('2026-08-12T14:00:00+02:00'))).toBeNull()
	})
})

describe('merging journey observations', () => {
	it('keeps an arrival or cancellation observed by either side', () => {
		const local = journey({
			farePaidEur: 89.9,
			lastCheckedAt: 200,
			legs: [leg({ actualArrival: '2026-08-12T13:13:00+02:00' })],
		})
		const runner = journey({
			farePaidEur: null,
			lastCheckedAt: 300,
			legs: [leg({ cancelled: true })],
		})

		const [merged] = mergeJourneyObservations([local], [runner])

		expect(merged.farePaidEur).toBe(89.9)
		expect(merged.legs[0].actualArrival).toBe('2026-08-12T13:13:00+02:00')
		expect(merged.legs[0].cancelled).toBe(true)
		expect(merged.lastCheckedAt).toBe(300)
	})
})
