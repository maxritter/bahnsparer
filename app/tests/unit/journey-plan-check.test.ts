// The Background Runner's read of DB's plan for a journey departing within the
// next day: which changes notify (cancelled section, HOCH message, changed
// planned time), which stay silent (NIEDRIG notes, a train missing from the
// answer, a failed request), the request gating and the once-only dedupe.
//
// The DB answers go through the real `createDbApi` and its int.bahn.de parser;
// the raw sections follow the measured `fahrplan` shape in
// tests/fixtures/fahrplan-echtzeit.json (`startHalt`, `halte`, `gleis`,
// `priorisierteMeldungen` with `prioritaet`, `originCancelled`).

import { describe, expect, it } from 'vitest'
import { createDbApi } from '../../src/lib/db-api.js'
import { DELAY_LOOKAHEAD_MS } from '../../src/lib/journey-delay.js'
import {
	brokenTransfers, planNotificationId, resolvePlanNotification, type JourneyPlanChange,
} from '../../src/lib/journey-plan-change.js'
import { checkJourneyPlans, dueForPlanCheck, PLAN_RETRY_MS } from '../../src/lib/journey-plan-check.js'
import { mergeJourneyObservations, type TrackedJourney, type TrackedLeg } from '../../src/lib/journeys.js'
import { translateNotificationText } from '../../src/lib/notification-i18n.js'
import type { Transport, TransportRequest } from '../../src/lib/types.js'

const NOW = Date.parse('2026-12-06T17:40:00+01:00')

const STATIONS: Record<string, string> = {
	'Berlin Hbf': '8011160',
	'Nürnberg Hbf': '8000284',
	'München Hbf': '8000261',
}
const lid = (name: string): string => `A=1@O=${name}@L=${STATIONS[name]}@`

const ICE_703: TrackedLeg = {
	line: 'ICE 703', category: 'ICE', number: '703',
	from: 'Berlin Hbf', to: 'Nürnberg Hbf', fromExtId: '8011160', toExtId: '8000284',
	departure: '2026-12-07T09:32:00+01:00', arrival: '2026-12-07T12:38:00+01:00',
	fromPlatform: '13', actualArrival: null, cancelled: false,
}
const ICE_1601: TrackedLeg = {
	line: 'ICE 1601', category: 'ICE', number: '1601',
	from: 'Nürnberg Hbf', to: 'München Hbf', fromExtId: '8000284', toExtId: '8000261',
	departure: '2026-12-07T12:50:00+01:00', arrival: '2026-12-07T13:47:00+01:00',
	fromPlatform: '8', actualArrival: null, cancelled: false,
}

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'j1', createdAt: 0, legs: [ICE_703, ICE_1601], farePaidEur: 79.9, lastCheckedAt: null, ...over,
})

interface RawLegInput {
	line: string
	from: string
	to: string
	departure: string
	arrival: string
	platform?: string
	cancelled?: boolean
	sectionMessages?: Array<{ prioritaet: string, text: string }>
}

/** One int.bahn.de section in the measured shape; DB writes Berlin times without a zone. */
const rawSection = (leg: RawLegInput) => ({
	verkehrsmittel: { name: leg.line, produktGattung: 'ICE', kategorie: 'ICE', nummer: leg.line.split(' ')[1] },
	startHalt: { name: leg.from, extId: STATIONS[leg.from], abfahrt: { sollzeit: leg.departure }, gleis: leg.platform },
	zielHalt: { name: leg.to, extId: STATIONS[leg.to], ankunft: { sollzeit: leg.arrival } },
	halte: [
		{ id: lid(leg.from), name: leg.from, extId: STATIONS[leg.from], abfahrt: { sollzeit: leg.departure }, gleis: leg.platform },
		{ id: lid(leg.to), name: leg.to, extId: STATIONS[leg.to], ankunft: { sollzeit: leg.arrival } },
	],
	himMeldungen: [],
	priorisierteMeldungen: leg.sectionMessages ?? [],
	originCancelled: leg.cancelled === true,
})

const rawJourney = (leg: RawLegInput, himMeldungen: Array<{ prioritaet: string, text: string }> = []) => ({
	ctxRecon: `ctx-${leg.line}-${leg.departure}`,
	umstiegsAnzahl: 0,
	verbindungsAbschnitte: [rawSection(leg)],
	himMeldungen,
	priorisierteMeldungen: [],
	risNotizen: [],
	angebotsPreis: { betrag: 59.9 },
})

/** Every day's routine construction note: NIEDRIG, attached to every connection. */
const NIEDRIG = { prioritaet: 'NIEDRIG', text: 'RE 14, RE 19, RE 20 und S 1 – Bauarbeiten' }

const asPlanned = {
	berlin: (over: Partial<RawLegInput> = {}, messages: Array<{ prioritaet: string, text: string }> = [NIEDRIG]) => rawJourney({
		line: 'ICE 703', from: 'Berlin Hbf', to: 'Nürnberg Hbf',
		departure: '2026-12-07T09:32:00', arrival: '2026-12-07T12:38:00', platform: '13', ...over,
	}, messages),
	nuernberg: (over: Partial<RawLegInput> = {}, messages: Array<{ prioritaet: string, text: string }> = [NIEDRIG]) => rawJourney({
		line: 'ICE 1601', from: 'Nürnberg Hbf', to: 'München Hbf',
		departure: '2026-12-07T12:50:00', arrival: '2026-12-07T13:47:00', platform: '8', ...over,
	}, messages),
}

/** Another train on the same section, which must never be taken for the booked one. */
const OTHER_TRAIN = rawJourney({
	line: 'ICE 1005', from: 'Berlin Hbf', to: 'Nürnberg Hbf',
	departure: '2026-12-07T10:04:00', arrival: '2026-12-07T13:01:00', platform: '14',
})

/** 'fail': DB answers 503. 'blocked': the runner's fetch rejects, read as a block on both hosts. */
type Answers = Record<string, unknown[] | 'fail' | 'blocked'>

/** DB as the runner's fetch sees it: station lookups and one `fahrplan` answer per start station. */
const dbTransport = (answers: Answers) => {
	const searches: Array<{ from: string, at: string, maxUmstiege: unknown }> = []
	const transport: Transport = async (request: TransportRequest) => {
		if (request.url.includes('/reiseloesung/orte')) {
			const query = decodeURIComponent(/suchbegriff=([^&]*)/.exec(request.url)?.[1] ?? '')
			const name = Object.keys(STATIONS).find(one => one === query || STATIONS[one] === query) ?? query
			return { status: 200, headers: {}, body: JSON.stringify([{ id: lid(name), extId: STATIONS[name], name }]) }
		}
		if (request.url.includes('/angebote/fahrplan')) {
			const body = JSON.parse(request.body ?? '{}') as { abfahrtsHalt: string, anfrageZeitpunkt: string, maxUmstiege?: unknown }
			const from = Object.keys(STATIONS).find(name => body.abfahrtsHalt === lid(name)) ?? ''
			searches.push({ from, at: body.anfrageZeitpunkt, maxUmstiege: body.maxUmstiege })
			const answer = answers[from]
			if (answer === 'fail') {
				return { status: 503, headers: {}, body: '' }
			}
			if (answer === 'blocked' || answer === undefined) {
				throw new Error('KOTLIN FETCH ERROR')
			}
			return { status: 200, headers: {}, body: JSON.stringify({ verbindungen: answer }) }
		}
		// The Vendo fallback host, reached after a hidden block, fails too.
		throw new Error('KOTLIN FETCH ERROR')
	}
	return { transport, searches }
}

const run = async (answers: Answers, journeys: TrackedJourney[] = [journey()], nowMs = NOW) => {
	const { transport, searches } = dbTransport(answers)
	const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })
	const result = await checkJourneyPlans(api, journeys, nowMs)
	return { ...result, searches }
}

describe('what is due for a plan check', () => {
	it('reads only a booked journey departing within the next day and before the delay window', () => {
		const tomorrow = journey()
		const inTwoDays = journey({ id: 'later', legs: [{ ...ICE_703, departure: '2026-12-08T09:32:00+01:00', arrival: '2026-12-08T12:38:00+01:00' }] })
		expect(dueForPlanCheck([tomorrow, inTwoDays], NOW).map(one => one.id)).toEqual(['j1'])
		const nearlyThere = Date.parse(ICE_703.departure) - DELAY_LOOKAHEAD_MS + 60_000
		expect(dueForPlanCheck([tomorrow], nearlyThere)).toEqual([])
	})

	it('spends no request without a journey departing within the next day', async () => {
		const twoDaysBefore = Date.parse('2026-12-05T09:00:00+01:00')
		const { alerts, searches, journeys } = await run({}, [journey()], twoDaysBefore)
		expect(searches).toEqual([])
		expect(alerts).toEqual([])
		expect(journeys[0].planCheck).toBeUndefined()
	})

	it('never reads a cancelled DB booking', async () => {
		const cancelled = journey({ source: { kind: 'db-account', externalRef: 'o', fingerprint: 'f', bookingCancelled: true } })
		const { searches } = await run({}, [cancelled])
		expect(searches).toEqual([])
	})

	it('asks for each train directly, from half an hour before its booked departure', async () => {
		const { searches } = await run({ 'Berlin Hbf': [asPlanned.berlin()], 'Nürnberg Hbf': [asPlanned.nuernberg()] })
		expect(searches).toEqual([
			{ from: 'Berlin Hbf', at: '2026-12-07T09:02:00', maxUmstiege: 0 },
			{ from: 'Nürnberg Hbf', at: '2026-12-07T12:20:00', maxUmstiege: 0 },
		])
	})
})

describe('what notifies', () => {
	it('announces a cancelled section once', async () => {
		const { alerts, journeys } = await run({
			'Berlin Hbf': [OTHER_TRAIN, asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		})
		expect(alerts).toEqual([{
			id: planNotificationId('j1'),
			title: 'Morgen: ICE 1601 fällt aus',
			body: 'Laut DB zwischen Nürnberg Hbf und München Hbf. Öffne die Fahrt für eine Alternative.',
		}])
		expect(journeys[0].planCheck?.changes).toEqual([expect.objectContaining({
			kind: 'cancelled', line: 'ICE 1601', station: 'Nürnberg Hbf', to: 'München Hbf',
		})])
		expect(journeys[0].planCheck?.checkedAt).toBe(NOW)
	})

	it('announces a HOCH message verbatim, and ignores the NIEDRIG note beside it', async () => {
		const { alerts, journeys } = await run({
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({}, [
				NIEDRIG, { prioritaet: 'HOCH', text: 'Ersatzverkehr mit Bussen zwischen Ingolstadt Hbf und München Hbf' },
			])],
		})
		expect(alerts).toHaveLength(1)
		expect(alerts[0].title).toBe('Morgen: DB-Meldung zu ICE 1601')
		expect(alerts[0].body).toBe('„Ersatzverkehr mit Bussen zwischen Ingolstadt Hbf und München Hbf“. Öffne die Fahrt für Details.')
		expect(journeys[0].planCheck?.changes.map(change => change.kind)).toEqual(['message'])
	})

	it('reads a HOCH message from the section as well', async () => {
		const { alerts } = await run({
			'Berlin Hbf': [asPlanned.berlin({ sectionMessages: [{ prioritaet: 'HOCH', text: 'Zug fährt ohne Bordrestaurant.' }] })],
			'Nürnberg Hbf': [asPlanned.nuernberg()],
		})
		expect(alerts.map(alert => alert.title)).toEqual(['Morgen: DB-Meldung zu ICE 703'])
	})

	it('announces a changed planned departure, found although the train left the requested hour', async () => {
		const { alerts } = await run({
			'Berlin Hbf': [asPlanned.berlin({ departure: '2026-12-07T09:20:00' })],
			'Nürnberg Hbf': [asPlanned.nuernberg()],
		})
		expect(alerts).toEqual([{
			id: planNotificationId('j1'),
			title: 'Morgen: ICE 703 ab 09:20 statt 09:32',
			body: 'In Berlin Hbf, laut DB-Fahrplan.',
		}])
	})

	it('names the most severe change and counts the rest', async () => {
		const { alerts } = await run({
			'Berlin Hbf': [asPlanned.berlin({ departure: '2026-12-07T09:20:00' })],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		})
		expect(alerts).toHaveLength(1)
		expect(alerts[0].title).toBe('Morgen: ICE 1601 fällt aus')
		expect(alerts[0].body.endsWith('Dazu 1 weitere Änderung.')).toBe(true)
	})

	it('says Heute for a journey later the same day', async () => {
		const morning = Date.parse('2026-12-07T06:00:00+01:00')
		const { alerts } = await run({
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		}, [journey()], morning)
		expect(alerts[0].title).toBe('Heute: ICE 1601 fällt aus')
	})
})

describe('what stays silent', () => {
	it('a plan with only NIEDRIG notes: no notification, no change, read', async () => {
		const { alerts, journeys } = await run({ 'Berlin Hbf': [asPlanned.berlin()], 'Nürnberg Hbf': [asPlanned.nuernberg()] })
		expect(alerts).toEqual([])
		expect(journeys[0].planCheck).toMatchObject({ changes: [], checkedAt: NOW })
	})

	it('a changed platform reaches the card, never a notification', async () => {
		const { alerts, journeys } = await run({
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ platform: '5' })],
		})
		expect(alerts).toEqual([])
		expect(journeys[0].planCheck?.changes).toEqual([expect.objectContaining({
			kind: 'platform', station: 'Nürnberg Hbf', previous: '8', current: '5', line: 'ICE 1601',
		})])
	})

	it('a train missing from the answer is not a cancellation', async () => {
		const { alerts, journeys } = await run({
			'Berlin Hbf': [OTHER_TRAIN],
			'Nürnberg Hbf': [asPlanned.nuernberg()],
		})
		expect(alerts).toEqual([])
		expect(journeys[0].planCheck?.changes).toEqual([])
	})

	it('a failed request shows nothing and is retried hours later, not on every wake', async () => {
		const first = await run({ 'Berlin Hbf': 'fail', 'Nürnberg Hbf': 'fail' })
		expect(first.alerts).toEqual([])
		expect(first.journeys[0].planCheck).toMatchObject({ checkedAt: null, changes: [], attemptedAt: NOW })
		expect(dueForPlanCheck(first.journeys, NOW + 15 * 60_000)).toEqual([])
		expect(dueForPlanCheck(first.journeys, NOW + PLAN_RETRY_MS).map(one => one.id)).toEqual(['j1'])
	})

	it('a block on both DB hosts shows nothing', async () => {
		const { alerts, journeys } = await run({ 'Berlin Hbf': 'blocked', 'Nürnberg Hbf': 'blocked' })
		expect(alerts).toEqual([])
		expect(journeys[0].planCheck).toMatchObject({ checkedAt: null, changes: [] })
	})
})

describe('one notification per change', () => {
	it('a read journey is not asked again', async () => {
		const answers: Answers = {
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		}
		const first = await run(answers)
		expect(first.alerts).toHaveLength(1)
		const second = await run(answers, first.journeys, NOW + 15 * 60_000)
		expect(second.searches).toEqual([])
		expect(second.alerts).toEqual([])
	})

	it('a retry after a partly failed read does not repeat what was announced', async () => {
		const first = await run({ 'Berlin Hbf': 'fail', 'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })] })
		expect(first.alerts.map(alert => alert.title)).toEqual(['Morgen: ICE 1601 fällt aus'])
		expect(first.journeys[0].planCheck?.checkedAt).toBeNull()
		const later = NOW + PLAN_RETRY_MS
		const second = await run({
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		}, first.journeys, later)
		expect(second.searches).toHaveLength(2)
		expect(second.alerts).toEqual([])
		expect(second.journeys[0].planCheck?.checkedAt).toBe(later)
	})

	it('a route change makes the stored read stale', async () => {
		const first = await run({ 'Berlin Hbf': [asPlanned.berlin()], 'Nürnberg Hbf': [asPlanned.nuernberg()] })
		const rerouted = { ...first.journeys[0], legs: [ICE_703, { ...ICE_1601, line: 'ICE 1603', departure: '2026-12-07T13:50:00+01:00', arrival: '2026-12-07T14:47:00+01:00' }] }
		expect(dueForPlanCheck([rerouted], NOW + 60_000).map(one => one.id)).toEqual(['j1'])
	})

	it('the runner-owned read survives the WebView saving its own copy', async () => {
		const { journeys } = await run({
			'Berlin Hbf': [asPlanned.berlin()],
			'Nürnberg Hbf': [asPlanned.nuernberg({ cancelled: true })],
		})
		const [merged] = mergeJourneyObservations([journey({ farePaidEur: 89.9 })], journeys)
		expect(merged.farePaidEur).toBe(89.9)
		expect(merged.planCheck?.changes.map(change => change.kind)).toEqual(['cancelled'])
	})

	it('a tapped plan notification resolves to its journey', () => {
		expect(resolvePlanNotification(planNotificationId('j2'), [journey(), journey({ id: 'j2' })])).toBe('j2')
	})
})

describe('the notification in English', () => {
	it.each([
		['Morgen: ICE 1601 fällt aus', 'Tomorrow: ICE 1601 is cancelled'],
		['Laut DB zwischen Nürnberg Hbf und München Hbf. Öffne die Fahrt für eine Alternative.',
			'Between Nürnberg Hbf and München Hbf, according to DB. Open the journey to check an alternative.'],
		['Morgen: DB-Meldung zu ICE 1601', 'Tomorrow: DB notice for ICE 1601'],
		['„Ersatzverkehr“. Öffne die Fahrt für Details.', '“Ersatzverkehr”. Open the journey for details.'],
		['Heute: ICE 703 ab 09:20 statt 09:32', 'Today: ICE 703 departs at 09:20 instead of 09:32'],
		['Morgen: ICE 703 an 12:45 statt 12:38', 'Tomorrow: ICE 703 arrives at 12:45 instead of 12:38'],
		['In Berlin Hbf, laut DB-Fahrplan. Dazu 2 weitere Änderungen.', 'At Berlin Hbf, according to the DB timetable. Plus 2 more changes.'],
		['In Berlin Hbf, laut DB-Fahrplan. Dazu 1 weitere Änderung.', 'At Berlin Hbf, according to the DB timetable. Plus 1 more change.'],
	])('%s', (german, english) => {
		expect(translateNotificationText('en', german)).toBe(english)
	})
})

describe('a transfer that DB\'s new times break', () => {
	const moved = (over: Partial<JourneyPlanChange>): JourneyPlanChange => ({
		kind: 'arrival-time', line: 'ICE 703', legKey: `ICE 703:${ICE_703.departure}`, station: 'Nürnberg Hbf',
		previous: ICE_703.arrival, ...over,
	})

	it('names the station once less than five minutes remain', () => {
		expect(brokenTransfers([moved({ current: '2026-12-07T12:47:00' })], [ICE_703, ICE_1601])).toEqual(['Nürnberg Hbf'])
	})

	it('leaves a transfer that still works', () => {
		expect(brokenTransfers([moved({ current: '2026-12-07T12:42:00' })], [ICE_703, ICE_1601])).toEqual([])
	})
})
