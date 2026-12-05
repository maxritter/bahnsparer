// The when-block: mode, dates and the day count. The date arithmetic lives in
// `calendar.ts` and is tested there; what only this layer can break is the
// wiring - which fields appear per mode, and whether the figure beside them is
// the count the scan will actually spend.

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { SearchWhen } from '../../src/components/SearchWhen.js'
import type { SearchWindow } from '../../src/lib/calendar.js'

const RANGE: SearchWindow = { kind: 'range', from: '2026-09-07', to: '2026-09-20' }
const RETURN: SearchWindow = { kind: 'range', from: '2026-09-14', to: '2026-09-27' }

const renderWhen = (over: {
	outbound?: SearchWindow
	inbound?: SearchWindow
	returnTrip?: boolean
	earliestDay?: string
	onOutbound?: (next: SearchWindow) => void
	onInbound?: (next: SearchWindow) => void
	onReturnTrip?: (on: boolean) => void
} = {}) =>
	render(
		<SearchWhen
			outbound={over.outbound ?? RANGE}
			inbound={over.inbound ?? RETURN}
			returnTrip={over.returnTrip ?? false}
			earliestDay={over.earliestDay ?? '2026-09-01'}
			latestDay={null}
			onOutbound={over.onOutbound ?? vi.fn()}
			onInbound={over.onInbound ?? vi.fn()}
			onReturnTrip={over.onReturnTrip ?? vi.fn()}
			onMode={vi.fn()}
		/>,
	)

describe('the mode control', () => {
	// The date wippe leads with the fixed day - the concrete case first, the
	// range as the widening. Its two answers name the question, so the group
	// carries "Reisedatum" for assistive technology only (2026-09 design, 8b).
	it('names the date question and leads with Fester Tag', () => {
		renderWhen()
		const group = screen.getByRole('group', { name: 'Reisedatum' })
		const labels = within(group).getAllByRole('button').map(button => button.textContent)
		expect(labels).toEqual(['Fester Tag', 'Zeitraum'])
		expect(screen.queryByText('Reisedatum')).toBeNull()
	})

	// A return is additive: the Hinfahrt card always exists and the dashed
	// "+ Rueckfahrt" beside it adds the second leg without a checkbox or a
	// second competing wippe (2026-09 design, 8b).
	it('adds the return trip from the dashed button beside the Hinfahrt card', () => {
		const onReturnTrip = vi.fn()
		const { container } = renderWhen({ onReturnTrip })

		expect(screen.getByText('Hinfahrt')).toBeTruthy()
		expect(screen.queryByRole('checkbox')).toBeNull()
		expect(container.querySelectorAll('.segmented')).toHaveLength(1)
		fireEvent.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))
		expect(onReturnTrip).toHaveBeenCalledWith(true)
	})

	it('removes an enabled return trip from its own card', () => {
		const onReturnTrip = vi.fn()
		renderWhen({ returnTrip: true, onReturnTrip })

		expect(screen.getByText('R\u00fcckfahrt')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: 'R\u00fcckfahrt entfernen' }))
		expect(onReturnTrip).toHaveBeenCalledWith(false)
	})

	// The card's closed line: the range or the day, formatted the way the
	// 2026-08 design reads it. Same month once, month twice otherwise.
	it('states the chosen dates in one line on the closed card', () => {
		renderWhen({ outbound: { kind: 'range', from: '2026-09-11', to: '2026-09-17' } })
		expect(screen.getByText('11.\u201317. Sep.')).toBeTruthy()
	})

	it('names both months when the range crosses one', () => {
		renderWhen({ outbound: { kind: 'range', from: '2026-09-28', to: '2026-10-04' } })
		expect(screen.getByText('28. Sep.\u20134. Okt.')).toBeTruthy()
	})

	// The weekday picker went with the 2026-08 search-card reduction: whole-week
	// scans are what nearly everyone ran, and the control cost more attention
	// than it saved requests.
	it('offers no weekday selection anywhere', () => {
		renderWhen()
		expect(screen.queryByText('Wochentage')).toBeNull()
		expect(screen.queryByRole('checkbox', { name: 'Montag' })).toBeNull()
	})
})

describe('how many days the search compares', () => {
	it('counts the days, in days - never in requests', () => {
		// 14 days from Mo 07-09 to So 20-09. Matched loosely because the default
		// range sits ON the cap, so the line also names the ceiling.
		renderWhen()
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		expect(screen.getByText(/14 Tage im Vergleich/)).toBeTruthy()
	})

	// The cap is 14 days, which is also what a fresh search opens on - so the
	// ceiling is stated rather than left as a date field that silently refuses
	// to go further.
	it('names the ceiling once the range reaches it', () => {
		renderWhen()
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		expect(screen.getByText(/das Maximum pro Suche/)).toBeTruthy()
	})

	/**
	 * The traveller is not buying requests, they are comparing travel days.
	 * A count of calls to a third party's API is the app talking about its own
	 * plumbing on the screen where someone is choosing when to travel.
	 */
	it('never names a request count anywhere in the form', () => {
		renderWhen()
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		expect(screen.queryByText(/Abfrage/)).toBeNull()
	})

	// A named Termin is one day by definition. A line counting to one under a
	// single date field said nothing, so the 2026-08 design keeps only the field.
	it('shows no day count for a fixed travel day', () => {
		const { container } = renderWhen({ outbound: { kind: 'day', day: '2026-09-10' } })
		expect(container.querySelector('.when-day-card')).toBeTruthy()
		expect(container.querySelector('input[type="date"]')).toBeNull()
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(screen.queryByText(/im Vergleich/)).toBeNull()
	})
})

describe('date choosing', () => {
	it('jumps to today without choosing a day or losing a half-selected range', () => {
		const onOutbound = vi.fn()
		renderWhen({ onOutbound })
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		fireEvent.click(screen.getByRole('button', { name: 'Dienstag, 8. September 2026' }))
		fireEvent.click(screen.getByRole('button', { name: 'N\u00e4chster Monat' }))
		fireEvent.click(screen.getByRole('button', { name: 'Heute', exact: true }))
		expect(screen.getByRole('grid', { name: 'September 2026' })).toBeTruthy()
		expect(screen.getByText(/Endtag w\u00e4hlen/)).toBeTruthy()
		expect(onOutbound).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: 'Samstag, 12. September 2026' }))
		expect(onOutbound).toHaveBeenCalledWith({ kind: 'range', from: '2026-09-08', to: '2026-09-12' })
	})

	it('keeps a fixed selection unchanged when jumping back to today', () => {
		const onOutbound = vi.fn()
		renderWhen({ outbound: { kind: 'day', day: '2026-10-20' }, onOutbound })
		fireEvent.click(screen.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ }))
		fireEvent.click(screen.getByRole('button', { name: 'Heute', exact: true }))
		expect(screen.getByRole('grid', { name: 'September 2026' })).toBeTruthy()
		expect(onOutbound).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		expect(screen.getByText('Di, 20. Okt.')).toBeTruthy()
	})

	it('explains why Today is unavailable before the outbound day on a return trip', () => {
		renderWhen({
			returnTrip: true,
			outbound: { kind: 'day', day: '2026-09-10' },
			inbound: { kind: 'day', day: '2026-09-17' },
		})
		fireEvent.click(screen.getByRole('button', { name: /Reisetag R\u00fcckfahrt ausw\u00e4hlen/ }))
		const today = screen.getByRole('button', { name: 'Heute', exact: true }) as HTMLButtonElement
		expect(today.disabled).toBe(true)
		expect(document.getElementById(today.getAttribute('aria-describedby')!)?.textContent)
			.toBe('Heute liegt vor dem fr\u00fchesten Reisetag.')
	})

	it('chooses a fixed day in the app calendar and closes it immediately', () => {
		const onOutbound = vi.fn()
		const { container } = renderWhen({
			outbound: { kind: 'day', day: '2026-09-10' },
			earliestDay: '2026-09-10',
			onOutbound,
		})

		expect(container.querySelector('input[type="date"]')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: /Reisetag auswählen/ }))
		expect(screen.getByRole('dialog', { name: 'Hinfahrt auswählen' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Samstag, 12. September 2026' }))
		expect(onOutbound).toHaveBeenCalledWith({ kind: 'day', day: '2026-09-12' })
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('keeps fixed-day bounds while navigating between months', () => {
		const onOutbound = vi.fn()
		renderWhen({
			outbound: { kind: 'day', day: '2026-09-21' },
			earliestDay: '2026-09-10',
			onOutbound,
		})

		fireEvent.click(screen.getByRole('button', { name: /Reisetag auswählen/ }))
		expect((screen.getByRole('button', { name: 'Mittwoch, 9. September 2026' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: 'Nächster Monat' }))
		fireEvent.click(screen.getByRole('button', { name: 'Mittwoch, 21. Oktober 2026' }))
		expect(onOutbound).toHaveBeenCalledWith({ kind: 'day', day: '2026-10-21' })
	})

	it('selects a flexible start and end in one calendar', () => {
		const onOutbound = vi.fn()
		renderWhen({
			outbound: { kind: 'range', from: '2026-09-07', to: '2026-09-10' },
			earliestDay: '2026-09-01',
			onOutbound,
		})

		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		expect(screen.getByText('Starttag w\u00e4hlen')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Dienstag, 8. September 2026' }))
		expect(onOutbound).not.toHaveBeenCalled()
		expect(screen.getByText(/Endtag w\u00e4hlen/)).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Samstag, 12. September 2026' }))
		expect(onOutbound).toHaveBeenCalledWith({ kind: 'range', from: '2026-09-08', to: '2026-09-12' })
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('limits the range end to fourteen days after its start', () => {
		renderWhen()
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		fireEvent.click(screen.getByRole('button', { name: 'Montag, 7. September 2026' }))
		expect((screen.getByRole('button', { name: 'Sonntag, 20. September 2026' }) as HTMLButtonElement).disabled).toBe(false)
		expect((screen.getByRole('button', { name: 'Montag, 21. September 2026' }) as HTMLButtonElement).disabled).toBe(true)
	})

	it('uses the app calendar for a named day', () => {
		const { container } = renderWhen({ outbound: { kind: 'day', day: '2026-09-10' } })
		expect(container.querySelector('.when.is-fixed')).toBeTruthy()
		expect(container.querySelectorAll('input[type="date"]')).toHaveLength(0)
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(screen.getByText('Do, 10. Sep.')).toBeTruthy()
	})

	it('opens a calendar without date fields for a flexible search', () => {
		const { container } = renderWhen()
		expect(container.querySelector('.when.is-range')).toBeTruthy()
		expect(container.querySelectorAll('input[type="date"]')).toHaveLength(0)
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt ausw\u00e4hlen/ }))
		expect(screen.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })).toBeTruthy()
		expect(screen.getByRole('grid', { name: /September 2026/ })).toBeTruthy()
	})

	it('keeps two fixed travel days as separate calendar controls', () => {
		const { container } = renderWhen({
			returnTrip: true,
			outbound: { kind: 'day', day: '2026-09-10' },
			inbound: { kind: 'day', day: '2026-09-17' },
		})
		expect(screen.getByText('Hinfahrt')).toBeTruthy()
		expect(screen.getByText('Rückfahrt')).toBeTruthy()
		expect(container.querySelectorAll('.when-card')).toHaveLength(2)
		expect(container.querySelectorAll('input[type="date"]')).toHaveLength(0)
		expect(screen.getByRole('button', { name: /Reisetag Hinfahrt auswählen/ })).toBeTruthy()
		expect(screen.getByRole('button', { name: /Reisetag Rückfahrt auswählen/ })).toBeTruthy()
		expect(screen.queryByRole('dialog')).toBeNull()
	})
})

// User report 2026-09-08 (Samsung, 1.17.0): a sales horizon below the floor
// disabled every day of both date controls at once. The form treats such a
// ceiling as none.
describe('an impossible ceiling', () => {
	it('keeps the calendar days selectable when the latest day lies before the earliest', () => {
		render(
			<SearchWhen
				outbound={{ kind: 'range', from: '2026-09-11', to: '2026-09-17' }}
				inbound={{ kind: 'range', from: '2026-09-18', to: '2026-09-24' }}
				returnTrip={false}
				earliestDay="2026-09-08"
				latestDay="2026-09-01"
				onOutbound={vi.fn()}
				onInbound={vi.fn()}
				onReturnTrip={vi.fn()}
				onMode={vi.fn()}
			/>,
		)
		fireEvent.click(screen.getByRole('button', { name: /Hinfahrt auswählen/ }))
		const day = document.querySelector<HTMLButtonElement>('.range-calendar-day[data-day="2026-09-12"]')
		expect(day).not.toBeNull()
		expect(day!.disabled).toBe(false)
	})

	it('keeps fixed calendar days selectable when the ceiling lies before the floor', () => {
		render(
			<SearchWhen
				outbound={{ kind: 'day', day: '2026-09-11' }}
				inbound={{ kind: 'day', day: '2026-09-18' }}
				returnTrip={false}
				earliestDay="2026-09-08"
				latestDay="2026-09-01"
				onOutbound={vi.fn()}
				onInbound={vi.fn()}
				onReturnTrip={vi.fn()}
				onMode={vi.fn()}
			/>,
		)
		fireEvent.click(screen.getByRole('button', { name: /Reisetag auswählen/ }))
		const day = screen.getByRole('button', { name: 'Samstag, 12. September 2026' }) as HTMLButtonElement
		expect(day.disabled).toBe(false)
	})
})
