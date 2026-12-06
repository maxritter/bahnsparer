import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FareGrid } from '../../src/components/FareGrid.js'
import type { OperatorTrip } from '../../src/lib/operators.js'
import type { CalendarCell } from '../../src/lib/types.js'
import { makeCalendarCell } from '../support/factories.js'

// The grid derives the weekday from isoDay; 2026-08-10 is a Monday.
const cell = (over: Partial<CalendarCell> = {}): CalendarCell => makeCalendarCell({
	isoDay: '2026-08-10',
	past: false,
	pending: false,
	resolved: true,
	price: 79.99,
	durationMs: 5 * 3600_000,
	changes: 0,
	isCheapest: false,
	partial: false,
	occupancy: null,
	disruption: null,
	fromCache: false,
	...over,
})

/** A full week, so the grid's seven-column layout is satisfied. */
const week = (over: Array<Partial<CalendarCell>>): CalendarCell[] =>
	Array.from({ length: 7 }, (_, i) => cell({
		isoDay: `2026-08-${String(10 + i).padStart(2, '0')}`,
		...(over[i] ?? {}),
	}))

const operatorFare = (over: Partial<OperatorTrip> = {}): OperatorTrip => ({
	id: 'mav-trip',
	providerId: 'mav',
	operator: 'M\u00c1V',
	departure: '2026-08-10T08:00:00+02:00',
	arrival: '2026-08-10T13:00:00+02:00',
	durationMs: 5 * 3600_000,
	price: 29.98,
	changes: 0,
	departureStation: 'Berlin Hbf',
	arrivalStation: 'Budapest-Keleti',
	departureStopId: 'berlin',
	arrivalStopId: 'budapest',
	...over,
})

describe('today from now', () => {
	it('labels the remaining fare in text and the accessible name', () => {
		render(<FareGrid cells={week([{ fromNow: true }])} onOpenDay={vi.fn()} />)
		expect(screen.getByText('Heute')).toBeTruthy()
		expect(screen.getByText('Heute \u00b7 ab jetzt')).toBeTruthy()
		expect(screen.getAllByRole('button')[0].getAttribute('aria-label')).toContain('ab jetzt')
	})
})

describe('selected cheapest day', () => {
	it('keeps both states in the rendered and accessible cell', () => {
		render(
			<FareGrid
				cells={week([{ price: 29.99 }])}
				selectedDay="2026-08-10"
				onOpenDay={vi.fn()}
			/>,
		)

		const selected = screen.getByRole('button', { pressed: true })
		const tableCell = selected.closest('td')
		expect(tableCell?.classList.contains('is-selected')).toBe(true)
		expect(tableCell?.classList.contains('is-cheapest')).toBe(true)
		expect(selected.getAttribute('aria-label')).toContain('ausgew\u00e4hlt')
		expect(selected.getAttribute('aria-label')).toContain('g\u00fcnstigster Tag')
	})
})

describe('provider fares in the calendar', () => {
	it('shows the winning provider price instead of a DB-only saving marker', () => {
		render(
			<FareGrid
				cells={week([])}
				operatorFares={{
					'2026-08-10': operatorFare(),
					'2026-08-12': operatorFare({ id: 'mav-trip-2', price: 78.98 }),
				}}
				onOpenDay={vi.fn()}
			/>,
		)

		const marks = document.querySelectorAll('.fare-grid .fare-alt')
		expect(marks).toHaveLength(2)
		expect(screen.getByText('29')).toBeTruthy()
		expect([...marks].map(mark => mark.getAttribute('title'))).toEqual([
			'Preis bei M\u00c1V',
			'Preis bei M\u00c1V',
		])
	})

	it('names the provider in the accessible price', () => {
		render(<FareGrid cells={week([])} operatorFares={{
			'2026-08-10': operatorFare(),
		}} onOpenDay={vi.fn()} />)

		const marked = screen.getAllByRole('button')
			.find(button => /10\. Aug/.test(button.getAttribute('aria-label') ?? ''))
		expect(marked?.getAttribute('aria-label')).toContain('29,98 Euro bei M\u00c1V')
	})

	it('names the seller on the badge, not the brand running the first leg', () => {
		// A Flix itinerary sold as "DB Regio + FlixTrain" read "DB" on the cell,
		// and the traveller then looked for that price among the DB trains.
		render(<FareGrid
			cells={week([{ price: 62.99 }])}
			operatorFares={{ '2026-08-10': operatorFare({
				id: 'flix-trip', providerId: 'flix', operator: 'DB Regio + FlixTrain', price: 27.98, changes: 1,
			}) }}
			operatorNames={{ flix: 'FlixTrain' }}
			onOpenDay={vi.fn()}
		/>)

		const mark = document.querySelector('.fare-grid .fare-alt')
		expect(mark?.textContent).toBe('Flix')
		expect(mark?.getAttribute('title')).toBe('Preis bei FlixTrain, f\u00e4hrt als DB Regio + FlixTrain')
		const day = screen.getAllByRole('button')
			.find(button => /10\. Aug/.test(button.getAttribute('aria-label') ?? ''))
		expect(day?.getAttribute('aria-label')).toContain('27,98 Euro bei FlixTrain, f\u00e4hrt als DB Regio + FlixTrain')
	})

	it('makes a provider-only day selectable', () => {
		render(<FareGrid
			cells={week([{ price: null }])}
			operatorFares={{ '2026-08-10': operatorFare() }}
			onOpenDay={vi.fn()}
		/>)

		const day = screen.getAllByRole('button')
			.find(button => /10\. Aug/.test(button.getAttribute('aria-label') ?? ''))
		expect(day).toBeTruthy()
		expect(day?.getAttribute('aria-label')).toContain('bei M\u00c1V')
	})

	it('labels a converted foreign-currency fare as approximate', () => {
		render(<FareGrid cells={week([])} operatorFares={{
			'2026-08-10': operatorFare({
				operator: 'Sn\u00e4llt\u00e5get',
				price: 43.25,
				originalPrice: { amount: 499, currency: 'SEK' },
				priceApproximation: {
					source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376,
					cardOrIssuerFxFeesExcluded: true,
				},
			}),
		}} onOpenDay={vi.fn()} />)

		expect(document.querySelector('.fare-grid .fare-alt')?.textContent).toBe('ca.')
		const day = screen.getAllByRole('button')
			.find(button => /10\. Aug/.test(button.getAttribute('aria-label') ?? ''))
		expect(day?.getAttribute('aria-label')).toContain('etwa 43,25 Euro, 499 SEK')
	})

	it('renders no provider mark when no provider won', () => {
		render(<FareGrid cells={week([])} operatorFares={{}} onOpenDay={vi.fn()} />)
		expect(document.querySelectorAll('.fare-grid .fare-alt')).toHaveLength(0)
		expect(screen.queryByText(/Preis einer anderen Bahn/i)).toBeNull()
	})

	it('renders nothing when the provider scan never ran', () => {
		render(<FareGrid cells={week([])} onOpenDay={vi.fn()} />)
		expect(document.querySelectorAll('.fare-grid .fare-alt')).toHaveLength(0)
	})

	it('keeps the calendar free of a separate legend below the grid', () => {
		render(<FareGrid cells={week([])} operatorFares={{
			'2026-08-11': operatorFare(),
		}} onOpenDay={vi.fn()} />)

		expect(screen.queryByText('Hinweise zum Kalender')).toBeNull()
		expect(screen.queryByText(/Preis einer anderen Bahn/i)).toBeNull()
	})
})

describe('the calendar while its scan is still running', () => {
	it('shows fares as statements, pending days as an ellipsis and closed days as a dash', () => {
		render(<FareGrid readOnly cells={week([
			{ past: true, price: null, resolved: false },
			{ price: null, resolved: false },
			{ price: 44.99, changes: 0 },
			{ price: null, resolved: true },
		])} onOpenDay={vi.fn()} />)

		const prices = [...document.querySelectorAll('.fare-price')].map(element => element.textContent)
		expect(prices.slice(0, 4)).toEqual(['–', '…', '4499', '–'])
		expect(screen.queryByRole('button', { name: /Verbindungen anzeigen/ })).toBeNull()
		expect(screen.getByLabelText('12. Aug, 44,99 Euro')).toBeTruthy()
		expect(document.querySelector('.fare-cell .fare-duration')?.textContent).toBe('direkt')
	})
})
