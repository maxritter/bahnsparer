import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DayResults } from '../../src/components/DayResults.js'
import { ALL_WEEKDAYS, daysInRange } from '../../src/lib/calendar.js'
import { maskComparisonCells } from '../../src/lib/day-view.js'
import type { DayViewPreference } from '../../src/lib/settings.js'
import { defaultFareOptions, type CalendarCell } from '../../src/lib/types.js'

const original = (until = '2026-10-14'): CalendarCell[] => daysInRange('2026-10-01', until).map(isoDay => ({
	isoDay, past: false, resolved: true, price: 29.99, changes: 0, durationMs: 14_400_000,
}))

const Harness = ({ onLoad = vi.fn(async () => undefined), until = '2026-10-14', values = original(until), startView = 'calendar' }: {
	onLoad?: (until: string, minDay?: string) => Promise<void>
	until?: string
	values?: CalendarCell[]
	startView?: DayViewPreference
}) => {
	const [view, setView] = useState<DayViewPreference>(startView)
	const [weekdays, setWeekdays] = useState<readonly number[]>(ALL_WEEKDAYS)
	const [day, setDay] = useState('2026-10-10')
	return <DayResults origin="Berlin Hbf" destination="M\u00fcnchen Hbf" direction="Hinfahrt"
		range={{ from: '2026-10-01', until }} cells={maskComparisonCells(values, weekdays)} day={day}
		options={defaultFareOptions()} alternative={null} operators={[]} view={view} onView={setView}
		weekdays={weekdays} onWeekdays={setWeekdays} onPickDay={setDay} onLoad={onLoad} />
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-11T12:00:00Z')) })
afterEach(() => vi.useRealTimers())

describe('day result controls', () => {
	it('changes view and weekdays without requesting prices, then explicitly extends only in the list', async () => {
		const user = userEvent.setup()
		const load = vi.fn(async () => undefined)
		const { container } = render(<Harness onLoad={load} />)
		expect(screen.queryByRole('button', { name: 'Weitere Tage laden' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Ansicht und Reisetage: Kalender' }))
		const sheet = screen.getByRole('dialog', { name: 'Ansicht' })
		await user.click(within(sheet).getByRole('button', { name: 'Liste', exact: true }))
		await user.click(within(sheet).getByRole('button', { name: 'Sa & So' }))
		await user.click(within(sheet).getByRole('button', { name: '\u00dcbernehmen' }))
		expect(container.querySelectorAll('.fare-list-row')).toHaveLength(4)
		expect(load).not.toHaveBeenCalled()
		await user.click(screen.getByRole('button', { name: 'Weitere Tage laden' }))
		await user.click(screen.getByRole('button', { name: '5 Reisetage laden' }))
		expect(load).toHaveBeenCalledExactlyOnceWith('2026-10-31', undefined)
	})
	it('requires at least one weekday and discards an unsubmitted draft', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(screen.getByRole('button', { name: 'Ansicht und Reisetage: Kalender' }))
		const sheet = screen.getByRole('dialog', { name: 'Ansicht' })
		for (const day of ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag']) {
			await user.click(within(sheet).getByRole('button', { name: day, exact: true }))
		}
		expect(within(sheet).getByRole('button', { name: '\u00dcbernehmen' }).hasAttribute('disabled')).toBe(true)
		await user.click(within(sheet).getByRole('button', { name: 'Schlie\u00dfen' }))
		expect(screen.getByRole('button', { name: 'Ansicht und Reisetage: Kalender' })).not.toBeNull()
	})
	it('pages a full comparison with at most 14 selectable calendar days', async () => {
		const user = userEvent.setup()
		const { container } = render(<Harness until="2026-10-31" />)
		expect(container.querySelectorAll('button.fare-cell')).toHaveLength(14)
		await user.click(screen.getByRole('button', { name: 'N\u00e4chste 14 Tage' }))
		expect(container.querySelectorAll('button.fare-cell')).toHaveLength(14)
		await user.click(screen.getByRole('button', { name: 'N\u00e4chste 14 Tage' }))
		expect(container.querySelectorAll('button.fare-cell')).toHaveLength(3)
	})
	it('does not crown partial fares and distinguishes failed, unrequested and empty days', () => {
		const cells = original()
		cells[0] = { ...cells[0], price: 1, partial: true }
		cells[1] = { isoDay: cells[1].isoDay, past: false, failed: true }
		cells[2] = { isoDay: cells[2].isoDay, past: false }
		cells[3] = { isoDay: cells[3].isoDay, past: false, resolved: true, price: null }
		const { container } = render(<Harness values={cells} startView="list" />)
		expect(container.querySelector('.fare-list-row')?.classList.contains('is-cheapest')).toBe(false)
		expect(screen.getByText('Laden fehlgeschlagen')).not.toBeNull()
		expect(screen.getByText('Nicht geladen')).not.toBeNull()
		expect(screen.getByText('Kein Preis')).not.toBeNull()
	})
})
