import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScanProgress, SearchForm, cheapestOf } from '../../src/components/SearchForm.js'
import type { DbApi } from '../../src/lib/db-api.js'
import {
	defaultFareOptions, noFilters, type CalendarCell, type FareFilters, type FareOptions, type Station,
} from '../../src/lib/types.js'

const api: DbApi = {
	locations: vi.fn(async () => []),
	bestPriceForDay: vi.fn(),
	journeysAt: vi.fn(),
	fareLadder: vi.fn(),
	journeyFromShare: vi.fn(),
}

const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })

/** The options live in a sheet: open it, and later hand the draft over. */
const openOptions = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: /Verbindungen & Filter/ }))
}
const applyOptions = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: '\u00dcbernehmen' }))
}
const openTravellers = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: /Reisende & Tickets/ }))
}

const Harness = ({
	returnTrip = false,
	scanning = false,
	mode = 'day',
	day = '2026-08-20',
	earliestDay = '2026-08-18',
	latestDay = null,
	destination = null,
	altDestination = null,
	onAltDestination = vi.fn(),
}: {
	returnTrip?: boolean
	scanning?: boolean
	mode?: 'day' | 'range'
	day?: string
	earliestDay?: string
	latestDay?: string | null
	destination?: Station | null
	altDestination?: Station | null
	onAltDestination?: (next: Station | null) => void
}) => {
	const [options, setOptions] = useState<FareOptions>(defaultFareOptions())
	const [compareFirstClass, setCompareFirstClass] = useState(true)
	const [filters, setFilters] = useState<FareFilters>(noFilters())
	return (
		<SearchForm
			api={api}
			origin={null}
			destination={destination}
			altDestination={altDestination}
			options={options}
			filters={filters}
			defaultOptions={defaultFareOptions()}
			defaultFilters={noFilters()}
			operators={[]}
			onFilters={setFilters}
			compareFirstClass={compareFirstClass}
			outbound={mode === 'day'
				? { kind: 'day', day }
				: { kind: 'range', from: '2026-08-20', to: '2026-09-02' }}
			inbound={mode === 'day'
				? { kind: 'day', day: '2026-08-27' }
				: { kind: 'range', from: '2026-09-03', to: '2026-09-16' }}
			returnTrip={returnTrip}
			scanning={scanning}
			progress={scanning ? { leg: 'outbound', done: 0, total: 1 } : null}
			stale={false}
			routes={[]}
			earliestDay={earliestDay}
			latestDay={latestDay}
			onOrigin={vi.fn()}
			onDestination={vi.fn()}
			onAltDestination={onAltDestination}
			onSwap={vi.fn()}
			onOptions={setOptions}
			onCompareFirstClass={setCompareFirstClass}
			onOutbound={vi.fn()}
			onInbound={vi.fn()}
			onMode={vi.fn()}
			onReturnTrip={vi.fn()}
			onSubmit={vi.fn()}
			onPickRoute={vi.fn()}
			onTogglePin={vi.fn()}
			onRemoveRecent={vi.fn()}
			onRestoreRecent={vi.fn()}
		/>
	)
}

describe('visible connection filters', () => {
	it('keeps invalid time input visible and prevents applying it', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openOptions(user)
		const from = screen.getByLabelText('Abfahrt fr\u00fchestens') as HTMLInputElement
		const to = screen.getByLabelText('Abfahrt sp\u00e4testens') as HTMLInputElement
		fireEvent.change(from, { target: { value: '09:00' } })
		fireEvent.blur(from)
		fireEvent.change(to, { target: { value: '08:00' } })
		fireEvent.blur(to)
		expect(to.value).toBe('08:00')
		expect((screen.getByRole('button', { name: '\u00dcbernehmen' }) as HTMLButtonElement).disabled).toBe(true)
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		const confirmation = screen.getByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' })
		expect((within(confirmation).getByRole('button', { name: '\u00dcbernehmen' }) as HTMLButtonElement).disabled).toBe(true)
		await user.click(within(confirmation).getByRole('button', { name: 'Verwerfen' }))
		expect(screen.queryByRole('dialog', { name: 'Verbindungen & Filter' })).toBeNull()
	})
	it('names regional-only travel at the existing options entry and in the applied summary', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		const entry = screen.getByRole('button', { name: /Verbindungen & Filter/ })
		expect(entry.textContent).toContain('Alle Zugarten')
		await user.click(entry)
		await user.click(screen.getByRole('button', { name: 'Nahverkehr', exact: true }))
		await applyOptions(user)
		expect(entry.textContent).toContain('Nur Nahverkehr')
		expect((screen.getByRole('checkbox', { name: 'Nur ICE' }) as HTMLInputElement).checked).toBe(false)
		await openOptions(user)
		expect(screen.getByRole('button', { name: 'Nahverkehr', exact: true }).getAttribute('aria-pressed')).toBe('true')
	})

	it('keeps bahn.de import out of the search surface', () => {
		render(<Harness />)
		expect(screen.queryByText(/bahn\.de-Link/)).toBeNull()
		expect(screen.queryByLabelText('bahn.de-Suchlink')).toBeNull()
	})

	it('names the unresolved stations directly above its button and marks the fields', async () => {
		// Max, 2026-09-17: the alert under the routes went unseen on a phone, so
		// the button looked dead. The reason now stands where the finger is.
		const user = userEvent.setup()
		render(<Harness destination={station('München Hbf')} />)
		expect(screen.queryByRole('alert')).toBeNull()
		await user.click(screen.getByRole('button', { name: /Verbindungen am Reisetag zeigen/ }))
		const alert = screen.getByRole('alert')
		expect(alert.textContent).toBe('Bitte den Startbahnhof aus der Liste auswählen.')
		expect(alert.className).toContain('search-error')
		// The message sits right before the primary action, inside the form.
		expect(alert.nextElementSibling?.className).toContain('search-submit')
		expect(screen.getByRole('combobox', { name: 'Startbahnhof' }).getAttribute('aria-invalid')).toBe('true')
		expect(screen.getByRole('combobox', { name: 'Zielbahnhof' }).getAttribute('aria-invalid')).toBeNull()
	})

	// The 2026-08 reduction: instant filters live on the Zug step's own Filter
	// action, provider switches and default filters in Profil. The card asks
	// only what a new search needs.
	it('carries no filter or provider controls on the card', () => {
		render(<Harness />)
		expect(screen.queryByText('Filter')).toBeNull()
		expect(screen.queryByText('Zusätzliche Verbindungen')).toBeNull()
	})

	it('keeps only ICE-only and direct-only in the prominent quick choices', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		const quickChoices = screen.getByRole('group', { name: 'Schnellauswahl' })
		const onlyIce = within(quickChoices).getByRole('checkbox', { name: 'Nur ICE' }) as HTMLInputElement
		const direct = within(quickChoices).getByRole('checkbox', { name: 'Nur direkt' }) as HTMLInputElement
		expect(onlyIce.checked).toBe(false)
		expect(direct.checked).toBe(false)
		expect(within(quickChoices).queryByRole('checkbox', { name: 'Mit Fahrrad' })).toBeNull()

		await user.click(onlyIce)
		await user.click(direct)
		expect(onlyIce.checked).toBe(true)
		expect(direct.checked).toBe(true)
	})

	it('writes through to the option state the sheet edits, both ways', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		const quickChoices = screen.getByRole('group', { name: 'Schnellauswahl' })
		const direct = within(quickChoices).getByRole('checkbox', { name: 'Nur direkt' }) as HTMLInputElement
		await user.click(direct)

		// The same state, seen from the sheet: Direkt is the pressed choice.
		await openOptions(user)
		const transfers = screen.getByLabelText('Umstiege h\u00f6chstens') as HTMLSelectElement
		expect(transfers.value).toBe('0')

		// And back: releasing it in the sheet unchecks the chip - once applied.
		await user.selectOptions(transfers, '')
		expect(direct.checked).toBe(true)
		await applyOptions(user)
		expect(direct.checked).toBe(false)
	})

	// Max, 2026-09-08: people changed the party, tapped the X and never saw
	// the Uebernehmen at the foot - so a changed draft asks before it is lost.
	it('asks before discarding a changed draft, and applies or drops it as answered', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openOptions(user)
		await user.click(screen.getByRole('checkbox', { name: 'Bus' }))
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))

		const question = screen.getByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' })
		expect(within(question).getByText(/Ohne \u00dcbernehmen sucht die App weiter/)).toBeTruthy()
		await user.click(within(question).getByRole('button', { name: 'Verwerfen' }))
		expect(screen.queryByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' })).toBeNull()
		expect(screen.queryByRole('dialog', { name: 'Verbindungen & Filter' })).toBeNull()
		expect(screen.queryByText(/Zugauswahl angepasst/)).toBeNull()

		await openOptions(user)
		await user.click(screen.getByRole('checkbox', { name: 'Bus' }))
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		await user.click(within(screen.getByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' }))
			.getByRole('button', { name: '\u00dcbernehmen' }))
		expect(screen.queryByRole('dialog', { name: 'Verbindungen & Filter' })).toBeNull()
		expect(screen.getAllByText(/Zugauswahl angepasst/).length).toBeGreaterThan(0)
	})

	it('closes an unchanged draft without asking', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openOptions(user)
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		expect(screen.queryByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' })).toBeNull()
		expect(screen.queryByRole('dialog', { name: 'Verbindungen & Filter' })).toBeNull()
	})

	it('carries both shortcuts into the option summary', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		const quickChoices = screen.getByRole('group', { name: 'Schnellauswahl' })
		await user.click(within(quickChoices).getByRole('checkbox', { name: 'Nur ICE' }))
		await user.click(within(quickChoices).getByRole('checkbox', { name: 'Nur direkt' }))
		expect(screen.getAllByText(/nur ICE · direkt/).length).toBeGreaterThan(0)
	})

	it('says the train selection changed when it is narrowed short of ICE-only', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		await openOptions(user)
		await user.click(screen.getByRole('checkbox', { name: 'Bus' }))
		await applyOptions(user)
		expect(screen.getAllByText(/Zugauswahl angepasst/).length).toBeGreaterThan(0)
	})
})

describe('first-class comparison option', () => {
	/*
	 * One setting, reachable from the sheet as well as from Profil (2026-08
	 * design). The sheet's switch is a draft like everything else in it, and the
	 * option summary names the comparison while it is on.
	 */
	it('edits the one profile setting through the sheet, on apply', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		expect(screen.getAllByText(/1\. Klasse im Vergleich/).length).toBeGreaterThan(0)

		await openTravellers(user)
		await user.click(screen.getByRole('checkbox', { name: /^1\. Klasse im Vergleich zeigen/ }))
		expect(screen.getAllByText(/1\. Klasse im Vergleich/).length).toBeGreaterThan(0)
		await applyOptions(user)
		expect(screen.queryByText(/1\. Klasse im Vergleich/)).toBeNull()
	})
})

describe('travel party', () => {
	it('starts every new traveller without a Deutschlandticket', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openTravellers(user)

		const first = screen.getByRole('checkbox', { name: 'D-Ticket vorhanden f\u00fcr Person 1' }) as HTMLInputElement
		expect(first.checked).toBe(false)
		await user.click(screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }))
		const tickets = screen.getAllByRole('checkbox', { name: /D-Ticket vorhanden f\u00fcr Person/ }) as HTMLInputElement[]
		expect(tickets.map(ticket => ticket.checked)).toEqual([false, false])
	})

	it('stores a Deutschlandticket separately for each traveller', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openTravellers(user)

		const first = screen.getByRole('checkbox', { name: 'D-Ticket vorhanden f\u00fcr Person 1' })
		await user.click(first)
		expect((first as HTMLInputElement).checked).toBe(true)

		await user.click(screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }))
		const tickets = screen.getAllByRole('checkbox', { name: /D-Ticket vorhanden f\u00fcr Person/ })
		expect(tickets).toHaveLength(2)
		expect((tickets[0] as HTMLInputElement).checked).toBe(true)
		expect((tickets[1] as HTMLInputElement).checked).toBe(false)

		// Nothing reaches the card until the draft is applied.
		expect(screen.queryByText(/1 mit D-Ticket/)).toBeNull()
		await applyOptions(user)
		expect(screen.getAllByText(/1 mit D-Ticket/).length).toBeGreaterThan(0)
	})

	it('asks 15-26 year olds for the exact age an operator needs', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await openTravellers(user)

		// The type chip opens the list; the youth keeps it open on the age field.
		await user.selectOptions(screen.getByLabelText('Alter / Reisender f\u00fcr Person 1'), 'JUGENDLICHER')
		const age = screen.getByLabelText('Alter für Person 1') as HTMLInputElement
		expect(age.min).toBe('15')
		expect(age.max).toBe('26')
		await user.type(age, '17')
		expect(age.value).toBe('17')
	})

	it('switches the bicycle on and off from the sheet', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		await openTravellers(user)
		const bike = screen.getByRole('checkbox', { name: 'Fahrradmitnahme' }) as HTMLInputElement
		expect(bike.checked).toBe(false)
		await user.click(bike)
		await applyOptions(user)
		expect(within(screen.getByRole('group', { name: 'Schnellauswahl' }))
			.queryByRole('checkbox', { name: 'Mit Fahrrad' })).toBeNull()
		expect(screen.getAllByText(/Fahrrad/).length).toBeGreaterThan(0)

		await openTravellers(user)
		await user.click(screen.getByRole('checkbox', { name: 'Fahrradmitnahme' }))
		await applyOptions(user)
		expect(screen.queryByText(/Fahrrad/)).toBeNull()
	})
})

describe('round-trip search progress', () => {
	it('exposes an indeterminate loader while the first fixed-day request is starting', () => {
		render(<Harness scanning />)

		expect((screen.getByRole('button', { name: 'Suche l\u00e4uft ...' }) as HTMLButtonElement).disabled)
			.toBe(true)
		expect(document.querySelector('form.search')?.getAttribute('aria-busy')).toBe('true')
		const progress = screen.getByRole('progressbar', { name: 'Verbindungen werden geladen' })
		expect(progress.classList.contains('is-indeterminate')).toBe(true)
		expect(progress.getAttribute('aria-valuenow')).toBe('0')
	})

	it('promises both directions before a flexible search starts', () => {
		render(<Harness returnTrip mode="range" />)

		expect(screen.getByRole('button', { name: 'Preise für Hin- und Rückfahrt suchen' })).toBeTruthy()
	})

	it('names the outbound phase of a flexible search', () => {
		render(<ScanProgress returnTrip progress={{ leg: 'outbound', done: 1, total: 14 }} />)

		expect(screen.getByText('Hinfahrt wird berechnet')).toBeTruthy()
		expect(screen.getByText('1 von 14 Tagen')).toBeTruthy()
		const progress = screen.getByRole('progressbar', { name: 'Hinfahrt wird berechnet' })
		expect(progress.getAttribute('aria-valuetext')).toBe('1 von 14 Tagen')
	})

	it('names the return phase of a fixed-date search', () => {
		render(<ScanProgress returnTrip progress={{ leg: 'inbound', done: 1, total: 7 }} />)

		expect(screen.getByText('Rückfahrt wird berechnet')).toBeTruthy()
		expect(screen.getByText('1 von 7 Tagen')).toBeTruthy()
		expect(screen.getByRole('progressbar', { name: 'Rückfahrt wird berechnet' })).toBeTruthy()
	})

	// The running best price beside the label (2026-09 design, S2): a figure
	// once a day has answered, nothing before - an unknown is not a zero.
	it('names the lowest fare so far once a day has answered', () => {
		render(<ScanProgress returnTrip={false} progress={{ leg: 'outbound', done: 3, total: 14 }} cheapest={70.99} />)

		expect(screen.getByText('bisher ab 70,99 €')).toBeTruthy()
		expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe('3 von 14 Tagen')
	})

	it('names no price before the first day has one', () => {
		render(<ScanProgress returnTrip={false} progress={{ leg: 'outbound', done: 0, total: 14 }} />)

		expect(screen.queryByText(/bisher ab/)).toBeNull()
	})

	// The figure the scan view feeds it: the lowest COMPLETE fare answered so
	// far. A partial price or a past day never becomes the "ab".
	it('cheapestOf reads the lowest complete fare out of the cells scanned so far', () => {
		const cells: CalendarCell[] = [
			{ isoDay: '2026-08-19', past: true, price: 9.99 },
			{ isoDay: '2026-08-20', past: false, price: 89.99 },
			{ isoDay: '2026-08-21', past: false, price: 70.99 },
			{ isoDay: '2026-08-22', past: false, price: 19.99, partial: true },
			{ isoDay: '2026-08-23', past: false, price: null },
		]
		expect(cheapestOf(cells)).toBe(70.99)
		expect(cheapestOf(cells.filter(cell => typeof cell.price !== 'number'))).toBeNull()
	})
})

describe('a named travel day', () => {
	// A fixed Termin never compares days - that is what "Ich bin flexibel" is
	// for (user decision, 2026-08-20). One day, one request, and the label
	// names where the search lands: straight on that day's connections.
	it('prices exactly one day and says so', () => {
		render(<Harness />)
		expect(screen.queryByRole('checkbox', { name: /Tage davor und danach mitvergleichen/ })).toBeNull()
		// Only the date field (2026-08 design): a count of one under a single
		// date said nothing. The button still names where the search lands.
		expect(screen.queryByText(/Tage? im Vergleich/)).toBeNull()
		expect(screen.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' })).toBeTruthy()
	})

	// The date wippe carries its question as the group's accessible name and
	// leads with the fixed day - the concrete case first, the range as the
	// widening.
	it('names the date question and leads with Fester Tag', () => {
		render(<Harness />)
		const group = screen.getByRole('group', { name: 'Reisedatum' })
		const labels = within(group).getAllByRole('button').map(button => button.textContent)
		expect(labels).toEqual(['Fester Tag', 'Zeitraum'])
	})

	// The rail already shows three steps and the button names where the
	// search lands; a sentence saying so again was noise (2026-09 audit).
	it('adds no note about the missing Tag step', () => {
		render(<Harness />)
		expect(screen.queryByText(/Tag-Schritt/)).toBeNull()
	})
})

/** The optional second destination and its one compact action beside Ziel. */
describe('a second destination station', () => {
	it('keeps the plus visible before a destination has been named', () => {
		render(<Harness />)
		expect(screen.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })).toBeTruthy()
	})

	/**
	 * ONE icon beside the Ziel field is the entire cost to the majority (2026-08
	 * design): the row's single action. Tapped, the second destination becomes
	 * a full third row with its own Entfernen, and the plus is gone.
	 */
	it('opens the second destination as a full row and replaces the plus with Entfernen', async () => {
		const user = userEvent.setup()
		const onAltDestination = vi.fn()
		render(<Harness destination={station('Bensheim')} onAltDestination={onAltDestination} />)

		const add = screen.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })
		expect(screen.queryByRole('combobox', { name: /Zweiter Zielbahnhof/ })).toBeNull()
		await user.click(add)

		expect(screen.getByRole('combobox', { name: /Zweiter Zielbahnhof/ })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })).toBeNull()
		expect(screen.getByRole('button', { name: 'Zweites Ziel entfernen' })).toBeTruthy()
		// Opening the field is not yet a choice: nothing is searched until a
		// station is actually picked from the list.
		expect(onAltDestination).not.toHaveBeenCalled()
	})

	it('says what the second station does, and lets it be removed again', async () => {
		const user = userEvent.setup()
		const onAltDestination = vi.fn()
		render(
			<Harness
				destination={station('Bensheim')}
				altDestination={station('B\u00fcrstadt')}
				onAltDestination={onAltDestination}
			/>,
		)

		// Says where each destination shows up, not how the app asks (17a, 2026-09-18).
		expect(screen.getByText(/Der Kalender zeigt Preise nach Bensheim\. Das zweite Ziel erscheint in der Verbindungsliste\./))
			.toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Zweites Ziel entfernen' }))
		expect(onAltDestination).toHaveBeenCalledWith(null)
	})
})
