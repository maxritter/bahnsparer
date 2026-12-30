import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { activeFilterChips, FilterBar, FilterFields, OperatorFilter } from '../../src/components/FilterBar.js'
import type { OperatorProvider } from '../../src/lib/operators.js'
import { noFilters, type FareFilters } from '../../src/lib/types.js'

/** Controlled by the parent, exactly as App.tsx owns the filters. */
const Harness = () => {
	const [filters, setFilters] = useState<FareFilters>(noFilters())
	return <FilterBar filters={filters} onChange={setFilters} />
}

describe('directly reachable filter fields', () => {
	it('exposes the detour and quality controls without another disclosure', () => {
		const { container } = render(<FilterFields filters={noFilters()} onChange={() => undefined} />)
		expect(screen.getByRole('combobox', { name: /Maximale zus/ })).toBeTruthy()
		expect(screen.getByRole('combobox', { name: 'Zuverl\u00e4ssigkeit mindestens' })).toBeTruthy()
		expect(container.querySelector('details')).toBeNull()
		expect(screen.queryByText('Weitere Filter')).toBeNull()
	})
})

const field = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement

const FLIX: OperatorProvider = {
	id: 'flixtrain',
	name: 'FlixTrain',
	serves: () => null,
	blocks: () => null,
	day: async () => [],
	bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
}

const OperatorHarness = () => {
	const [filters, setFilters] = useState<FareFilters>(noFilters())
	return <FilterBar filters={filters} operators={[FLIX]} onChange={setFilters} />
}

describe('Filter zuruecksetzen', () => {
	// The three time and duration inputs are uncontrolled while typing, so a
	// reset that only changes state leaves the old text on screen - the filter
	// is off but the form still says it is on.
	it('clears the text the user can still see, not only the state', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		fireEvent.change(field('Abfahrt fr\u00fchestens'), { target: { value: '09:00' } })
		fireEvent.blur(field('Abfahrt fr\u00fchestens'))
		fireEvent.change(field('Ankunft sp\u00e4testens'), { target: { value: '18:00' } })
		fireEvent.blur(field('Ankunft sp\u00e4testens'))
		await user.type(field(/Maximale Fahrzeit/), '6')
		await user.tab()

		await user.click(screen.getByRole('button', { name: /zur.cksetzen/i }))

		expect(field('Abfahrt fr\u00fchestens').value).toBe('')
		expect(field('Ankunft sp\u00e4testens').value).toBe('')
		expect(field(/Maximale Fahrzeit/).value).toBe('')
	})

	it('uses native time controls and accepts 05:30 in one edit', () => {
		render(<Harness />)
		const departure = field('Abfahrt fr\u00fchestens')
		expect(departure.type).toBe('time')
		expect(departure.inputMode).toBe('')

		fireEvent.change(departure, { target: { value: '05:30' } })
		fireEvent.blur(departure)

		expect(field('Abfahrt fr\u00fchestens').value).toBe('05:30')
		expect(screen.getByRole('button', { name: /zur.cksetzen/i })).toBeTruthy()
	})

	it('explains both duration limits without relying on a hover tooltip', () => {
		render(<Harness />)

		expect(screen.getByText('Max. Fahrzeit')).toBeTruthy()
		// One name for the filter in sheet and Profil, and the option values
		// ("30 min l\u00e4nger") carry the meaning (20a, 2026-09-18).
		expect(screen.getByText('Umweg h\u00f6chstens')).toBeTruthy()
		expect(screen.queryByText(/Im Vergleich zur schnellsten/)).toBeNull()
	})

	it('uses the same dropdown pattern for buses and reported disruptions', async () => {
		const user = userEvent.setup()
		render(<Harness />)

		const buses = screen.getByRole('combobox', { name: 'Bus und SEV' }) as HTMLSelectElement
		const disruptions = screen.getByRole('combobox', {
			name: 'St\u00f6rungen',
		}) as HTMLSelectElement
		expect(buses.value).toBe('any')
		expect(disruptions.value).toBe('any')
		expect(within(disruptions).getByRole('option', { name: 'anzeigen' })).toBeTruthy()
		expect(within(disruptions).getByRole('option', { name: 'ausblenden' })).toBeTruthy()

		await user.selectOptions(buses, 'exclude')
		await user.selectOptions(disruptions, 'exclude')
		expect(buses.value).toBe('exclude')
		expect(disruptions.value).toBe('exclude')
	})
})

describe('the common filters as chips elsewhere', () => {
	// Profil renders night, bus and disruption as chips above the bar (2026-08
	// redesign), so the bar must not offer a second control for the same three.
	it('omits the night, bus and disruption selects on request', () => {
		render(<FilterBar filters={noFilters()} withCommonSelects={false} onChange={() => undefined} />)
		expect(screen.queryByText('Nachtfahrt')).toBeNull()
		expect(screen.queryByText('Bus und SEV')).toBeNull()
		expect(screen.queryByText('St\u00f6rungen')).toBeNull()
		// The rest of the bar stays.
		expect(screen.getByText('Auslastung')).toBeTruthy()
	})
})

describe('weitere Anbieter', () => {
	it('uses positive switches and keeps DB outside the optional provider list', async () => {
		const user = userEvent.setup()
		render(<OperatorHarness />)

		const group = screen.getByRole('group', { name: 'Zusätzliche Verbindungen' })
		const checkbox = screen.getByRole('checkbox', { name: 'FlixTrain' }) as HTMLInputElement
		expect(checkbox.checked).toBe(true)
		expect(group.textContent).toContain('Verbindungen ohne diese Anbieter bleiben sichtbar')
		expect(screen.queryByText('ohne FlixTrain')).toBeNull()

		await user.click(checkbox)
		expect(checkbox.checked).toBe(false)
		expect(screen.getByRole('button', { name: /zur.cksetzen/i })).toBeTruthy()

		await user.click(screen.getByRole('button', { name: /zur.cksetzen/i }))
		expect(checkbox.checked).toBe(true)
	})
})

/**
 * The same controlled shape, with the latest filters readable. Every control
 * below is checked against the state it writes, not against the callback.
 */
const Probe = ({ initial = {}, operators = [], withCommonSelects = true }: {
	initial?: Partial<FareFilters>
	operators?: OperatorProvider[]
	withCommonSelects?: boolean
}) => {
	const [filters, setFilters] = useState<FareFilters>({ ...noFilters(), ...initial })
	return (
		<>
			<FilterBar
				filters={filters} operators={operators} withCommonSelects={withCommonSelects} onChange={setFilters}
			/>
			<pre data-testid="filters">{JSON.stringify(filters)}</pre>
		</>
	)
}

const state = (): FareFilters => JSON.parse(screen.getByTestId('filters').textContent ?? '') as FareFilters

const combobox = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement

const blurWith = (input: HTMLInputElement, value: string): void => {
	fireEvent.change(input, { target: { value } })
	fireEvent.blur(input)
}

describe('every filter writes the field it names', () => {
	it.each([
		['Abfahrt fr\u00fchestens', 'departureAfterMinutes', '09:30', 570],
		['Abfahrt sp\u00e4testens', 'departureBeforeMinutes', '12:00', 720],
		['Ankunft fr\u00fchestens', 'arrivalAfterMinutes', '14:00', 840],
		['Ankunft sp\u00e4testens', 'arrivalBeforeMinutes', '18:05', 1085],
	] as const)('%s writes %s as minutes after midnight', (label, key, value, minutes) => {
		render(<Probe />)
		blurWith(field(label), value)
		expect(state()[key]).toBe(minutes)
		expect(state()).toEqual({ ...noFilters(), [key]: minutes })
		expect(field(label).value).toBe(value)
	})

	it.each([
		['Abfahrt fr\u00fchestens', 'departureAfterMinutes', ''],
		['Abfahrt fr\u00fchestens', 'departureAfterMinutes', '25:99'],
		['Abfahrt sp\u00e4testens', 'departureBeforeMinutes', ''],
		['Ankunft fr\u00fchestens', 'arrivalAfterMinutes', ''],
		['Ankunft sp\u00e4testens', 'arrivalBeforeMinutes', ''],
		['Ankunft sp\u00e4testens', 'arrivalBeforeMinutes', '25:99'],
	] as const)('%s set to %j writes %s null', (label, key, value) => {
		render(<Probe initial={{ [key]: 570 }} />)
		blurWith(field(label), value)
		expect(state()[key]).toBeNull()
	})

	it('Maximale Fahrzeit writes the number of hours', async () => {
		const user = userEvent.setup()
		render(<Probe />)
		await user.type(field('Maximale Fahrzeit in Stunden'), '6')
		await user.tab()
		expect(state()).toEqual({ ...noFilters(), maxDurationHours: 6 })
	})

	it.each([
		['', 'empty'],
		['-3', 'negative'],
		['abc', 'not a number'],
	])('Maximale Fahrzeit %j (%s) writes null', (value) => {
		render(<Probe initial={{ maxDurationHours: 6 }} />)
		blurWith(field('Maximale Fahrzeit in Stunden'), value)
		expect(state().maxDurationHours).toBeNull()
	})

	const SELECTS = [
		{
			name: 'Maximale zus\u00e4tzliche Fahrzeit gegen\u00fcber der schnellsten passenden Verbindung',
			field: 'maxExtraDurationMinutes', values: [30, 60, 120, 180],
		},
		{ name: 'Auslastung', field: 'maxOccupancy', values: [1, 2, 3] },
		{ name: 'P\u00fcnktlichkeit', field: 'minPunctualPercent', values: [50, 60, 70, 80] },
		{ name: 'Zuverl\u00e4ssigkeit', field: 'minScore', values: [40, 50, 60, 70] },
		{ name: 'Wartezeit', field: 'maxTransferWaitMinutes', values: [10, 20, 30, 60] },
	] as const

	it.each(SELECTS.flatMap(select => [
		...select.values.map(value => [select.name, select.field, String(value), value] as const),
		[select.name, select.field, '', null] as const,
	]))('%s option %j writes %s', async (name, key, option, expected) => {
		const user = userEvent.setup()
		render(<Probe initial={{ [key]: expected === null ? 60 : null }} />)
		await user.selectOptions(combobox(name), option)
		expect(state()[key]).toBe(expected)
		expect(state()).toEqual({ ...noFilters(), [key]: expected })
		expect(combobox(name).value).toBe(option)
	})

	it.each([
		['any', 'exclude'],
		['exclude', 'only'],
		['only', 'any'],
	] as const)('Nachtfahrt from %s to %s writes overnight', async (from, to) => {
		const user = userEvent.setup()
		render(<Probe initial={{ overnight: from }} />)
		await user.selectOptions(combobox('Nachtfahrt'), to)
		expect(state()).toEqual({ ...noFilters(), overnight: to })
		expect(combobox('Nachtfahrt').value).toBe(to)
	})

	it.each([
		['Bus und SEV', 'excludeBus', 'exclude', true],
		['Bus und SEV', 'excludeBus', 'any', false],
		['St\u00f6rungen', 'excludeDisrupted', 'exclude', true],
		['St\u00f6rungen', 'excludeDisrupted', 'any', false],
	] as const)('%s option %s writes %s %s', async (name, key, option, expected) => {
		const user = userEvent.setup()
		render(<Probe initial={{ [key]: !expected }} />)
		await user.selectOptions(combobox(name), option)
		expect(state()).toEqual({ ...noFilters(), [key]: expected })
		expect(combobox(name).value).toBe(option)
	})

	it('offers no night, bus or disruption combobox without the common selects', () => {
		render(<Probe withCommonSelects={false} />)
		expect(screen.queryByRole('combobox', { name: 'Nachtfahrt' })).toBeNull()
		expect(screen.queryByRole('combobox', { name: 'Bus und SEV' })).toBeNull()
		expect(screen.queryByRole('combobox', { name: 'St\u00f6rungen' })).toBeNull()
	})
})

describe('operator switches', () => {
	it('hiding and showing a provider writes hiddenOperators', async () => {
		const user = userEvent.setup()
		render(<Probe operators={[FLIX]} />)
		await user.click(screen.getByRole('checkbox', { name: 'FlixTrain' }))
		expect(state()).toEqual({ ...noFilters(), hiddenOperators: ['flixtrain'] })
		await user.click(screen.getByRole('checkbox', { name: 'FlixTrain' }))
		expect(state()).toEqual(noFilters())
	})

	it('offers Alle Anbieter aktivieren only in reset mode, and it empties the list', async () => {
		const user = userEvent.setup()
		render(<Probe operators={[FLIX]} initial={{ hiddenOperators: ['flixtrain'] }} />)
		expect(screen.queryByRole('button', { name: 'Alle Anbieter aktivieren' })).toBeNull()

		const ResetProbe = () => {
			const [filters, setFilters] = useState<FareFilters>({
				...noFilters(), hiddenOperators: ['flixtrain', 'other'], maxDurationHours: 6,
			})
			return (
				<>
					<OperatorFilter operators={[FLIX]} filters={filters} onChange={setFilters} withReset />
					<pre data-testid="reset-filters">{JSON.stringify(filters)}</pre>
				</>
			)
		}
		render(<ResetProbe />)
		await user.click(screen.getByRole('button', { name: 'Alle Anbieter aktivieren' }))
		expect(JSON.parse(screen.getByTestId('reset-filters').textContent ?? '')).toEqual({
			...noFilters(), maxDurationHours: 6,
		})
		expect(screen.queryByRole('button', { name: 'Alle Anbieter aktivieren' })).toBeNull()
	})
})

const EVERY_FILTER: FareFilters = {
	maxDurationHours: 6,
	maxExtraDurationMinutes: 30,
	departureAfterMinutes: 570,
	departureBeforeMinutes: 720,
	arrivalAfterMinutes: 840,
	arrivalBeforeMinutes: 1085,
	excludeBus: true,
	hiddenOperators: ['flixtrain'],
	maxOccupancy: 2,
	minPunctualPercent: 70,
	minScore: 60,
	maxTransferWaitMinutes: 20,
	overnight: 'only',
	excludeDisrupted: true,
}

describe('Filter zuruecksetzen writes', () => {
	it('noFilters() when the bar owns the operator switches', async () => {
		const user = userEvent.setup()
		render(<Probe operators={[FLIX]} initial={EVERY_FILTER} />)
		await user.click(screen.getByRole('button', { name: /zur.cksetzen/i }))
		expect(state()).toEqual(noFilters())
	})

	it('keeps hiddenOperators when the switches live elsewhere', async () => {
		const user = userEvent.setup()
		render(<Probe initial={EVERY_FILTER} />)
		await user.click(screen.getByRole('button', { name: /zur.cksetzen/i }))
		expect(state()).toEqual({ ...noFilters(), hiddenOperators: ['flixtrain'] })
	})
})

describe('activeFilterChips', () => {
	it('names nothing for the defaults', () => {
		expect(activeFilterChips(noFilters())).toEqual([])
		expect(activeFilterChips(noFilters(), [FLIX])).toEqual([])
	})

	it.each([
		['departureAfterMinutes', 570, 'Abfahrt ab 09:30'],
		['departureBeforeMinutes', 720, 'Abfahrt bis 12:00'],
		['arrivalAfterMinutes', 840, 'Ankunft ab 14:00'],
		['arrivalBeforeMinutes', 1085, 'Ankunft bis 18:05'],
		['maxDurationHours', 6, 'h\u00f6chstens 6 h'],
		['maxExtraDurationMinutes', 30, 'Umweg bis 30 min'],
		['maxExtraDurationMinutes', 120, 'Umweg bis 2 h'],
		['maxTransferWaitMinutes', 20, 'max. 20 min Wartezeit'],
		['maxOccupancy', 2, 'h\u00f6chstens mittel Auslastung'],
		['minPunctualPercent', 70, 'mind. 70 % p\u00fcnktlich'],
		['minScore', 60, 'Zuverl\u00e4ssigkeit mind. 60 %'],
		['overnight', 'only', 'mit Tageswechsel'],
		['overnight', 'exclude', 'ohne Tageswechsel'],
		['excludeBus', true, 'ohne Bus und SEV'],
		['excludeDisrupted', true, 'schwere St\u00f6rungen ausgeblendet'],
		['hiddenOperators', ['flixtrain'], '0/1 weitere Anbieter'],
	] as const)('%s = %j alone yields the one chip %j', (key, value, chip) => {
		expect(activeFilterChips({ ...noFilters(), [key]: value }, [FLIX])).toEqual([chip])
	})

	it('counts a hidden operator only against the providers it is told about', () => {
		expect(activeFilterChips({ ...noFilters(), hiddenOperators: ['flixtrain'] })).toEqual([])
	})

	it('names every field when all are set', () => {
		expect(activeFilterChips(EVERY_FILTER, [FLIX])).toHaveLength(12)
	})

	it('excludes delay-table-only fields in calendarOnly mode', () => {
		const chips = activeFilterChips(EVERY_FILTER, [FLIX], { calendarOnly: true })
		expect(chips).toHaveLength(10)
		expect(chips.some(chip => chip.includes('p\u00fcnktlich') || chip.includes('Zuverl\u00e4ssigkeit'))).toBe(false)
	})
})

describe('the symmetric time windows in the filter sheet', () => {
	const WindowHarness = ({ initial = {} }: { initial?: Partial<FareFilters> }) => {
		const [filters, setFilters] = useState<FareFilters>({ ...noFilters(), ...initial })
		const [valid, setValid] = useState(true)
		return (
			<>
				<FilterFields filters={filters} onChange={setFilters} onValidityChange={setValid} />
				<output data-testid="state">{JSON.stringify(filters)}</output>
				<output data-testid="valid">{String(valid)}</output>
			</>
		)
	}
	const windowState = (): FareFilters => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as FareFilters

	it('stores both bounds for departure and arrival with the same controls', () => {
		render(<WindowHarness />)
		blurWith(field('Abfahrt frühestens'), '07:00')
		blurWith(field('Abfahrt spätestens'), '10:00')
		blurWith(field('Ankunft frühestens'), '14:00')
		blurWith(field('Ankunft spätestens'), '20:00')
		expect(windowState()).toMatchObject({
			departureAfterMinutes: 420,
			departureBeforeMinutes: 600,
			arrivalAfterMinutes: 840,
			arrivalBeforeMinutes: 1200,
		})
	})

	it('rejects a reversed window and reports invalid state', () => {
		render(<WindowHarness initial={{ arrivalAfterMinutes: 14 * 60, arrivalBeforeMinutes: 20 * 60 }} />)
		blurWith(field('Ankunft frühestens'), '21:00')
		expect(screen.getByRole('alert').textContent).toContain('Bis')
		expect(screen.getByTestId('valid').textContent).toBe('false')
		expect(windowState().arrivalAfterMinutes).toBe(14 * 60)
	})
})
