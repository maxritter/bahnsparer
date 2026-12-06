// The plan change on a booked journey's card (2026-12 design, variant A): the
// hint between fare and companion promise, "Alternative prüfen" only for a
// cancelled section or a broken transfer, and an unchanged card otherwise.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { JourneyList } from '../../src/components/JourneyList.js'
import {
	legKeyOf, planRouteOf, type JourneyPlanChange, type JourneyPlanCheck,
} from '../../src/lib/journey-plan-change.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'

const NOW = Date.parse('2026-12-06T18:10:00+01:00')
const READ_AT = Date.parse('2026-12-06T17:40:00+01:00')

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
const LEGS = [ICE_703, ICE_1601]

const change = (leg: TrackedLeg, over: Partial<JourneyPlanChange>): JourneyPlanChange => ({
	kind: 'cancelled', line: leg.line, legKey: legKeyOf(leg), station: leg.from, ...over,
})

const planCheck = (changes: JourneyPlanChange[], over: Partial<JourneyPlanCheck> = {}): JourneyPlanCheck => ({
	route: planRouteOf(LEGS), attemptedAt: READ_AT, checkedAt: READ_AT, readAt: READ_AT, changes, notified: [], ...over,
})

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'j1', createdAt: 0, legs: LEGS, farePaidEur: 79.9, fareSource: 'search', lastCheckedAt: null, ...over,
})

const show = (one: TrackedJourney, now = NOW) => {
	const onCheckAlternative = vi.fn()
	render(<JourneyList journeys={[one]} now={now} native onFare={vi.fn()} onRemove={vi.fn()} onCheckAlternative={onCheckAlternative} />)
	const card = document.querySelector('.journey-card') as HTMLElement
	return { card, onCheckAlternative }
}

const hint = (card: HTMLElement): HTMLElement | null => card.querySelector('.journey-plan-change')
const PROMISE = 'Am Reisetag begleitet Bahnsparer die Fahrt von selbst – Mitteilung bei Verspätung ab 5 min und bei Ausfall.'

describe('the card with a plan change', () => {
	it('a cancelled section: warning, read time, ticket sentence and "Alternative prüfen" beside Details', async () => {
		const { card, onCheckAlternative } = show(journey({
			planCheck: planCheck([change(ICE_1601, { kind: 'cancelled', to: 'München Hbf' })]),
		}))
		const box = hint(card)!
		expect(box.querySelector('.notice.is-warn')?.textContent).toBe('ICE 1601 fällt laut DB zwischen Nürnberg Hbf und München Hbf aus.')
		expect(box.querySelector('.caption')?.textContent).toBe('Stand So, 17:40 · Ob dein Ticket in einem anderen Zug gilt, entscheidet die DB.')
		// Between fare and the unchanged companion promise.
		const order = [...card.children].map(child => child.className)
		expect(order.indexOf('journey-plan-change')).toBeGreaterThan(order.indexOf('journey-fare'))
		expect(order.indexOf('journey-plan-change')).toBeLessThan(order.indexOf('caption journey-auto-note'))
		expect(card.querySelector('.journey-auto-note')?.textContent).toBe(PROMISE)
		const actions = [...card.querySelectorAll('.journey-card-actions button')].map(button => button.textContent)
		expect(actions).toEqual(['Details', 'Alternative prüfen'])
		await userEvent.click(screen.getByRole('button', { name: 'Alternative prüfen' }))
		expect(onCheckAlternative).toHaveBeenCalledWith(expect.objectContaining({ id: 'j1' }))
	})

	it('a HOCH message: DB\'s text verbatim, no new action', () => {
		const { card } = show(journey({
			planCheck: planCheck([change(ICE_1601, { kind: 'message', text: 'Ersatzverkehr mit Bussen zwischen Ingolstadt Hbf und München Hbf' })]),
		}))
		expect(hint(card)?.querySelector('.notice.is-warn')?.textContent)
			.toBe('DB-Meldung zu ICE 1601: Ersatzverkehr mit Bussen zwischen Ingolstadt Hbf und München Hbf')
		expect(hint(card)?.querySelector('.caption')?.textContent).toBe('Stand So, 17:40')
		expect(screen.queryByRole('button', { name: 'Alternative prüfen' })).toBeNull()
	})

	it('a changed planned time: hint without action while the transfer still works', () => {
		const { card } = show(journey({
			planCheck: planCheck([change(ICE_703, {
				kind: 'departure-time', previous: ICE_703.departure, current: '2026-12-07T09:20:00',
			})]),
		}))
		expect(hint(card)?.querySelector('.notice.is-warn')?.textContent).toBe('Abfahrt in Berlin Hbf: 09:20 statt 09:32 (ICE 703).')
		expect(hint(card)?.querySelector('.caption')?.textContent).toBe('Stand So, 17:40 · laut DB-Fahrplan')
		expect(screen.queryByRole('button', { name: 'Alternative prüfen' })).toBeNull()
	})

	it('a changed time that breaks the transfer: says so and offers the alternative', () => {
		const { card } = show(journey({
			planCheck: planCheck([change(ICE_703, {
				kind: 'arrival-time', station: 'Nürnberg Hbf', previous: ICE_703.arrival, current: '2026-12-07T12:48:00',
			})]),
		}))
		const notices = [...hint(card)!.querySelectorAll('.notice')].map(one => one.textContent)
		expect(notices).toEqual([
			'Ankunft in Nürnberg Hbf: 12:48 statt 12:38 (ICE 703).',
			'Umstieg in Nürnberg Hbf reicht danach nicht mehr.',
		])
		expect(hint(card)?.querySelector('.caption')?.textContent).toContain('Ob dein Ticket in einem anderen Zug gilt, entscheidet die DB.')
		expect(screen.getByRole('button', { name: 'Alternative prüfen' })).toBeTruthy()
	})

	it('a changed platform: a quiet hint without warning or action', () => {
		const { card } = show(journey({
			planCheck: planCheck([change(ICE_1601, { kind: 'platform', previous: '8', current: '5' })]),
		}))
		const notice = hint(card)!.querySelector('.notice')!
		expect(notice.classList.contains('is-warn')).toBe(false)
		expect(notice.textContent).toBe('Gleis in Nürnberg Hbf: 5 statt 8 (ICE 1601).')
		expect(hint(card)?.querySelector('.caption')?.textContent).toBe('Stand So, 17:40 · laut DB-Fahrplan')
		expect(screen.queryByRole('button', { name: 'Alternative prüfen' })).toBeNull()
	})
})

describe('the card without a reported change stays as it is', () => {
	it.each([
		['never read', undefined],
		['read, nothing changed', planCheck([])],
		['every read failed', planCheck([], { checkedAt: null, readAt: null })],
		['read for a previous route', planCheck([change(ICE_1601, { kind: 'cancelled', to: 'München Hbf' })], { route: 'ICE 9:old' })],
	])('%s', (_label, check) => {
		const { card } = show(journey({ planCheck: check }))
		expect(hint(card)).toBeNull()
		expect(card.textContent).not.toContain('Stand ')
		expect(screen.queryByRole('button', { name: 'Alternative prüfen' })).toBeNull()
		expect(card.querySelector('.journey-auto-note')?.textContent).toBe(PROMISE)
	})

	it('once the journey runs, the companion takes over', () => {
		const { card } = show(journey({
			planCheck: planCheck([change(ICE_1601, { kind: 'cancelled', to: 'München Hbf' })]),
		}), Date.parse('2026-12-07T10:00:00+01:00'))
		expect(hint(card)).toBeNull()
		expect(screen.queryByRole('button', { name: 'Alternative prüfen' })).toBeNull()
	})
})
