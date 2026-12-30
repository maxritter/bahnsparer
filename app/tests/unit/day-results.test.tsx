import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DayResults } from '../../src/components/DayResults.js'
import { ALL_WEEKDAYS, daysInRange } from '../../src/lib/calendar.js'
import { maskComparisonCells } from '../../src/lib/day-view.js'
import type { DayViewPreference } from '../../src/lib/settings.js'
import { visibleCell } from '../../src/App-visible-cells.js'
import { defaultFareOptions, noFilters, type CalendarCell, type FareFilters } from '../../src/lib/types.js'
import type { OperatorTrip } from '../../src/lib/operators.js'
import { makeConnection, makeFareInterval } from '../support/factories.js'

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

/** A loaded day with a pricey morning train and a cheap afternoon one, as the app keeps it. */
const loadedDay = (isoDay: string): CalendarCell => ({
	isoDay, past: false, resolved: true,
	intervals: [makeFareInterval({ price: 30, isBest: true, connections: [
		makeConnection({ price: 60, departure: `${isoDay}T06:00:00Z`, arrival: `${isoDay}T10:00:00Z` }),
		makeConnection({ price: 30, departure: `${isoDay}T14:00:00Z`, arrival: `${isoDay}T18:00:00Z` }),
	] })],
})

/** The app's wiring: the shared filters recompute the cells it already holds. */
const FilterHarness = ({ initial, onLoad }: { initial: FareFilters, onLoad: () => Promise<void> }) => {
	const [filters, setFilters] = useState(initial)
	const raw = daysInRange('2026-10-01', '2026-10-14').map(loadedDay)
	const cells = raw.map(cell => visibleCell([], cell, filters, false))
	return <DayResults origin="Berlin Hbf" destination="M\u00fcnchen Hbf" direction={null}
		range={{ from: '2026-10-01', until: '2026-10-14' }} cells={cells} day="2026-10-10"
		options={defaultFareOptions()} alternative={null} operators={[]} view="list" onView={() => undefined}
		weekdays={ALL_WEEKDAYS} onWeekdays={() => undefined} onPickDay={() => undefined} onLoad={onLoad}
		filters={filters} onFilters={setFilters} />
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
		await user.click(within(sheet).getByRole('button', { name: 'Liste' }))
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
			await user.click(within(sheet).getByRole('button', { name: day }))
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

describe('filters in the day list', () => {
	const morningOnly = { ...noFilters(), departureBeforeMinutes: 12 * 60 }

	it('recomputes the loaded days when a chip goes, without requesting anything', async () => {
		const user = userEvent.setup()
		const load = vi.fn(async () => undefined)
		const { container } = render(<FilterHarness initial={morningOnly} onLoad={load} />)
		expect(screen.getByRole('button', { name: 'Filter (1)' })).not.toBeNull()
		expect(container.querySelector('.fare-list-row')?.textContent).toContain('60')
		await user.click(screen.getByRole('button', { name: 'Abfahrt bis 12:00 entfernen' }))
		expect(container.querySelector('.fare-list-row')?.textContent).toContain('30')
		expect(screen.queryByRole('button', { name: /^Filter \(/ })).toBeNull()
		expect(load).not.toHaveBeenCalled()
	})

	it('says so when no loaded day matches, and offers no quality fields in the sheet', async () => {
		const user = userEvent.setup()
		render(<FilterHarness initial={{ ...noFilters(), departureBeforeMinutes: 5 * 60 }} onLoad={vi.fn(async () => undefined)} />)
		expect(screen.getByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).not.toBeNull()
		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		expect(within(screen.getByRole('dialog', { name: 'Filter' })).queryByText(/Zuverl\u00e4ssigkeit mind|P\u00fcnktlichkeit je Zug/)).toBeNull()
	})

	it('does not show the empty-filter notice when a matching provider fare or minDay leaves a valid fare', () => {
		const filters: FareFilters = { ...noFilters(), departureBeforeMinutes: 5 * 60 }
		const cells = daysInRange('2026-10-01', '2026-10-07').map(day => visibleCell([], loadedDay(day), filters, false))
		const providerTrip: OperatorTrip = {
			id: 'flix-1', providerId: 'flix', operator: 'FlixTrain',
			departure: '2026-10-03T04:30:00Z', arrival: '2026-10-03T08:30:00Z',
			departureStation: 'Berlin Hbf', arrivalStation: 'M\u00fcnchen Hbf',
			departureStopId: 'ber', arrivalStopId: 'muc',
			durationMs: 4 * 3600_000, price: 19.99, changes: 0,
			booking: { href: 'https://flixtrain.de', precision: 'fare' },
		}
		const { rerender } = render(
			<DayResults origin="Berlin Hbf" destination="M\u00fcnchen Hbf" direction={null}
				range={{ from: '2026-10-01', until: '2026-10-07' }} cells={cells} day="2026-10-03"
				options={defaultFareOptions()} alternative={null} operators={[]}
				operatorFares={{ '2026-10-03': providerTrip }} view="list" onView={() => undefined}
				weekdays={ALL_WEEKDAYS} onWeekdays={() => undefined} onPickDay={() => undefined}
				filters={filters} onFilters={() => undefined} />,
		)
		expect(screen.queryByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).toBeNull()

		// Days before minDay are excluded from empty-filter evaluation too.
		const onlyEarlyLoaded = daysInRange('2026-10-01', '2026-10-07').map((isoDay, index): CalendarCell =>
			index === 0 ? visibleCell([], loadedDay(isoDay), filters, false) : { isoDay, past: false, resolved: true, price: null })
		rerender(
			<DayResults origin="Berlin Hbf" destination="M\u00fcnchen Hbf" direction={null}
				range={{ from: '2026-10-01', until: '2026-10-07' }} cells={onlyEarlyLoaded} minDay="2026-10-03"
				options={defaultFareOptions()} alternative={null} operators={[]}
				view="list" onView={() => undefined} weekdays={ALL_WEEKDAYS} onWeekdays={() => undefined}
				onPickDay={() => undefined} filters={filters} onFilters={() => undefined} />,
		)
		expect(screen.queryByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).toBeNull()
	})

	it('excludes delay-table fields from Tag chips and count, and preserves them on Tag reset', async () => {
		const user = userEvent.setup()
		const initial: FareFilters = {
			...noFilters(),
			departureBeforeMinutes: 12 * 60,
			minScore: 70,
			minPunctualPercent: 80,
		}
		const StateProbe = () => {
			const [filters, setFilters] = useState(initial)
			const raw = daysInRange('2026-10-01', '2026-10-07').map(loadedDay)
			const cells = raw.map(cell => visibleCell([], cell, filters, false))
			return (
				<>
					<DayResults origin="Berlin Hbf" destination="M\u00fcnchen Hbf" direction={null}
						range={{ from: '2026-10-01', until: '2026-10-07' }} cells={cells} day="2026-10-03"
						options={defaultFareOptions()} alternative={null} operators={[]} view="list" onView={() => undefined}
						weekdays={ALL_WEEKDAYS} onWeekdays={() => undefined} onPickDay={() => undefined}
						filters={filters} onFilters={setFilters} />
					<output data-testid="shared-filters">{JSON.stringify(filters)}</output>
				</>
			)
		}
		render(<StateProbe />)
		expect(screen.getByRole('button', { name: 'Filter (1)' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: /p\u00fcnktlich|Zuverl\u00e4ssigkeit/ })).toBeNull()

		await user.click(screen.getByRole('button', { name: 'Zur\u00fccksetzen' }))
		const afterChipReset = JSON.parse(screen.getByTestId('shared-filters').textContent ?? '{}') as FareFilters
		expect(afterChipReset).toEqual({ ...noFilters(), minScore: 70, minPunctualPercent: 80 })
		expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy()
	})
})
