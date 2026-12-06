import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { JourneyList } from '../../src/components/JourneyList.js'
import { separateTicketDelay } from '../../src/lib/journey-separate-claim.js'
import { claimNotificationFor, journeyCompensation, type TrackedJourney, type TrackedLeg } from '../../src/lib/journeys.js'
import { translateNotificationText } from '../../src/lib/notification-i18n.js'
import { translateAppText } from '../../src/lib/i18n-core.js'
import { defaultFareOptions } from '../../src/lib/types.js'

// Bamberg -> Muenchen Hbf on Thursday 3 December 2026, the commuter design's
// example: RE 4 with the Deutschlandticket to Nuernberg Hbf, then ICE 1601 at
// 12:50 on a separately bought ICE ticket entered by hand (39,90). The RE
// arrives 25 min late, the ICE is gone, ICE 605 brings the traveller in 70 min
// after the booked 13:47.
const leg = (line: string, category: string, from: string, to: string, departure: string, arrival: string,
	over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line, category, number: line.split(' ')[1] ?? null, from, to, fromExtId: null, toExtId: null,
	departure: `2026-12-03T${departure}:00+01:00`, arrival: `2026-12-03T${arrival}:00+01:00`,
	actualArrival: null, cancelled: false, ...over,
})
const re4 = (actual: string | null) => leg('RE 4', 'RE', 'Bamberg', 'Nürnberg Hbf', '11:58', '12:36',
	{ actualArrival: actual === null ? null : `2026-12-03T${actual}:00+01:00` })
const ice1601 = leg('ICE 1601', 'ICE', 'Nürnberg Hbf', 'München Hbf', '12:50', '13:47')
const ice605 = leg('ICE 605', 'ICE', 'Nürnberg Hbf', 'München Hbf', '13:15', '14:26',
	{ actualArrival: '2026-12-03T14:57:00+01:00' })
const withDeutschlandTicket = () => {
	const options = defaultFareOptions()
	options.travellers = options.travellers.map(traveller => ({ ...traveller, deutschlandTicket: true }))
	return options
}

const trip = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'pendel', createdAt: 0, lastCheckedAt: null,
	legs: [re4('13:01'), ice605],
	bookedLegs: [re4(null), ice1601],
	farePaidEur: 39.9,
	fareSource: 'manual',
	options: withDeutschlandTicket(),
	...over,
})
// B: the RE was on time, ICE 1601 itself came in 70 min late.
const iceLate = (): TrackedJourney => trip({
	legs: [re4('12:36'), { ...ice1601, actualArrival: '2026-12-03T14:57:00+01:00' }],
	bookedLegs: undefined,
})

const NOW = Date.parse('2026-12-03T16:00:00+01:00')

describe('the separate-ticket rule', () => {
	it('blames the feeder only with every proof and leaves an unrecorded feeder open', () => {
		expect(separateTicketDelay(trip())).toMatchObject({ kind: 'feeder-late', feederDelayMin: 25 })
		expect(separateTicketDelay(trip({ legs: [re4(null), ice605] }))?.kind).toBe('cause-open')
		expect(separateTicketDelay(iceLate())).toBeNull()
		expect(separateTicketDelay(trip({ options: defaultFareOptions() }))).toBeNull()
		expect(separateTicketDelay(trip({ fareSource: 'search' }))).toBeNull()
		expect(separateTicketDelay(trip({ legs: [re4('12:45'), ice605] }))).toBeNull()
	})

	it('names no amount from the ICE fare for a feeder delay and keeps the estimate for a late ICE', () => {
		expect(journeyCompensation(trip())).toBeNull()
		expect(journeyCompensation(iceLate())?.gross).toBeCloseTo(9.98, 2)
	})

	it('sends the arrival fact without an amount, in German and English', () => {
		const before = trip({ legs: [re4('13:01'), { ...ice605, actualArrival: null }] })
		const late = claimNotificationFor(before, trip())
		expect(late).toMatchObject({
			title: 'Ankunft erfasst: +1 h 10 min',
			body: 'RE 4 kam 25 min später in Nürnberg Hbf an. Die DB prüft Deutschlandticket und ICE-Ticket einzeln.',
		})
		expect(translateNotificationText('en', late!.body)).toBe(
			'RE 4 arrived 25 min late at Nürnberg Hbf. DB checks the Deutschlandticket and the ICE ticket separately.',
		)
		const open = claimNotificationFor(
			trip({ legs: [re4(null), { ...ice605, actualArrival: null }] }), trip({ legs: [re4(null), ice605] }),
		)
		expect(open?.body).toBe('Ankunft des RE 4 nicht erfasst, die Ursache bleibt offen. Die Fakten liegen in Fahrten bereit.')
		expect(claimNotificationFor({ ...iceLate(), legs: [re4('12:36'), ice1601] }, iceLate())?.title)
			.toBe('Mögliche Entschädigung: 9,98 €')
	})
})

describe('the ended trip in Fahrten', () => {
	const open = (journey: TrackedJourney) => {
		render(<JourneyList journeys={[journey]} now={NOW} focusJourneyId={journey.id} onFare={vi.fn()} onRemove={vi.fn()} />)
	}

	it('shows a grey two-ticket card with the feeder fact and no amount or claim link', () => {
		open(trip())
		const card = document.querySelector('.claim.is-separate')
		expect(card?.querySelector('h3')?.textContent).toBe('Zwei Tickets, einzeln geprüft')
		expect(card?.textContent).toContain('RE 4 kam 25 min später in Nürnberg Hbf an; weiter mit ICE 605 statt ICE 1601.')
		expect(card?.textContent).toContain('Die DB prüft Deutschlandticket und ICE-Ticket einzeln.')
		expect(card?.querySelector('.claim-amount, .claim-progress')).toBeNull()
		expect(screen.queryByRole('link', { name: 'Zum DB-Antrag' })).toBeNull()
		expect(document.body.textContent).not.toMatch(/Mögliche Entschädigung|Entschädigung möglich/)
		expect(screen.getByText('Zubringer verspätet')).toBeTruthy()
		expect(document.querySelector('.journey-claim-chip')).toBeNull()
		const facts = [...document.querySelectorAll('.claim-facts dl > div')].map(row => row.textContent)
		expect(facts).toContain('RE 4 an Nürnberg Hbf13:01 Uhr · +25 min')
	})

	it('leaves the cause open when the feeder arrival is missing, with a quiet way to DB', () => {
		open(trip({ legs: [re4(null), ice605] }))
		const card = document.querySelector('.claim.is-separate')
		expect(card?.querySelector('h3')?.textContent).toBe('Ursache der Verspätung offen')
		expect(card?.textContent).toContain('ob RE 4 oder ICE 605 die Verspätung verursacht hat.')
		expect(screen.getByRole('link', { name: 'Zum DB-Antrag' }).className).toBe('book is-quiet')
		expect(screen.getByText('Ursache offen')).toBeTruthy()
		const facts = [...document.querySelectorAll('.claim-facts dl > div')].map(row => row.textContent)
		expect(facts).toContain('RE 4 an Nürnberg Hbfnicht erfasst')
	})

	it('keeps the green estimate when the ICE itself was late', () => {
		open(iceLate())
		expect(document.querySelector('.claim.is-separate')).toBeNull()
		expect(document.querySelector('.claim .claim-amount')?.textContent).toBe('9,98 €')
	})

	it('reads the dynamic card sentences in English', () => {
		expect(translateAppText('en', 'RE 4 kam 25 min später in Nürnberg Hbf an; weiter mit ICE 605 statt ICE 1601.'))
			.toBe('RE 4 arrived 25 min late at Nürnberg Hbf; continued on ICE 605 instead of ICE 1601.')
		expect(translateAppText('en', 'Ankunft des RE 4 in Nürnberg Hbf nicht erfasst.'))
			.toBe('Arrival of RE 4 at Nürnberg Hbf not recorded.')
	})
})
