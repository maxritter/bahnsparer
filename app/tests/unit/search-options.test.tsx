import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SearchOptions, TRANSFER_MINUTES, VIA_DWELL_MINUTES } from '../../src/components/SearchOptions.js'
import type { DbApi } from '../../src/lib/db-api.js'
import {
	BAHNCARD_LABELS, BAHNCARD_ORDER, INTERNATIONAL_CARD_ORDER, PRODUCT_LABELS, SELECTABLE_TRAVELLERS, travellerName,
} from '../../src/lib/labels.js'
import { bahnCardSummary } from '../../src/components/SearchFormSummary.js'
import {
	ALL_PRODUCTS, defaultFareOptions, LONG_DISTANCE_PRODUCTS, MAX_VIA_STOPS, REGIONAL_PRODUCTS,
	type BahnCard, type FareOptions, type Station, type Traveller, type TravellerType,
} from '../../src/lib/types.js'

const STATIONS: Station[] = [
	{ id: 'A=1@O=Hannover Hbf@', extId: '8000152', name: 'Hannover Hbf' },
	{ id: 'A=1@O=Fulda@', extId: '8000115', name: 'Fulda' },
	{ id: 'A=1@O=Kassel-Wilhelmsh\u00f6he@', extId: '8003200', name: 'Kassel-Wilhelmsh\u00f6he' },
]

const api: DbApi = {
	locations: vi.fn(async (query: string) =>
		STATIONS.filter(station => station.name.toLowerCase().startsWith(query.toLowerCase()))),
	bestPriceForDay: vi.fn(),
	journeysAt: vi.fn(),
	fareLadder: vi.fn(),
	journeyFromShare: vi.fn(),
}

/** Controlled by the parent, exactly as App.tsx owns the search options. */
const Harness = ({ initial = {} }: { initial?: Partial<FareOptions> }) => {
	const [options, setOptions] = useState<FareOptions>({ ...defaultFareOptions(), ...initial })
	return (
		<>
			<SearchOptions options={options} api={api} onChange={setOptions} />
			<pre data-testid="options">{JSON.stringify(options)}</pre>
		</>
	)
}

const state = (): FareOptions => JSON.parse(screen.getByTestId('options').textContent ?? '') as FareOptions

const adult = (over: Partial<Traveller> = {}): Traveller =>
	({ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false, ...over })

// A fieldset and its segmented row can share a name; the fieldset comes
// first, so the first match holds only the presets.
const pressed = (group: string): string[] =>
	within(screen.getAllByRole('group', { name: group })[0]).getAllByRole('button')
		.filter(button => button.getAttribute('aria-pressed') === 'true')
		.map(button => button.textContent ?? '')

// A switch's accessible name carries its caption, so the switches match by prefix.
const combobox = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement
const checkbox = (name: string | RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const DTICKET_ONLY = /^Nur D-Ticket-Verbindungen/
const ARRIVE_BY = /^Nach Ankunft suchen/

/** The via box opens behind "+ Ueber Bahnhof (max. 2)" (2026-09 design, 3b). */
const VIA_BUTTON = /^\u00dcber Bahnhof/
const addVia = async (user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> => {
	await user.click(screen.getByRole('button', { name: VIA_BUTTON }))
	await user.type(screen.getByRole('combobox', { name: '\u00dcber Bahnhof' }), name.slice(0, 3))
	await user.click(await screen.findByRole('option', { name }))
}

/**
 * A person is a ruled row of chips (2026-09 design): type and BahnCard open
 * a short list each, D-Ticket is the row's checkbox.
 */
const person = (index: number): HTMLElement => screen.getByRole('group', { name: `Person ${index}` })
const chips = (index: number): HTMLButtonElement[] =>
	[...person(index).querySelectorAll<HTMLButtonElement>('button[aria-haspopup]')]
const chooseType = async (user: ReturnType<typeof userEvent.setup>, index: number, type: TravellerType): Promise<void> => {
	await user.click(chips(index)[0])
	await user.click(screen.getByRole('option', { name: new RegExp(`^${travellerName(type)}`) }))
}
const chooseCard = async (user: ReturnType<typeof userEvent.setup>, index: number, card: BahnCard | null): Promise<void> => {
	await user.click(chips(index)[1])
	await user.click(screen.getByRole('option', { name: card ? BAHNCARD_LABELS[card] : 'ohne BahnCard' }))
}

describe('Klasse', () => {
	it('offers the first-class comparison beside 2. Klasse only, writing the one setting', async () => {
		const user = userEvent.setup()
		const onCompare = vi.fn()
		const { rerender } = render(
			<SearchOptions
				options={defaultFareOptions()} api={api} onChange={() => undefined}
				compareFirstClass onCompareFirstClass={onCompare}
			/>,
		)
		const comparison = checkbox(/^1\. Klasse im Vergleich zeigen/)
		expect(comparison.checked).toBe(true)
		await user.click(comparison)
		expect(onCompare).toHaveBeenCalledWith(false)

		rerender(
			<SearchOptions
				options={{ ...defaultFareOptions(), firstClass: true }} api={api} onChange={() => undefined}
				compareFirstClass onCompareFirstClass={onCompare}
			/>,
		)
		expect(screen.queryByRole('checkbox', { name: /^1\. Klasse im Vergleich zeigen/ })).toBeNull()
	})

	it('writes firstClass from the class buttons and drops the Deutschlandticket-only limit in 1. Klasse', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ deutschlandTicketOnly: true }} />)
		expect(pressed('Klasse')).toEqual(['2. Klasse'])

		await user.click(screen.getByRole('button', { name: '1. Klasse' }))
		expect(state().firstClass).toBe(true)
		expect(state().deutschlandTicketOnly).toBe(false)
		expect(pressed('Klasse')).toEqual(['1. Klasse'])

		await user.click(screen.getByRole('button', { name: '2. Klasse' }))
		expect(state().firstClass).toBe(false)
		expect(state().deutschlandTicketOnly).toBe(false)
		expect(pressed('Klasse')).toEqual(['2. Klasse'])
	})
})

describe('Z\u00fcge', () => {
	it.each([
		['Alle', ALL_PRODUCTS],
		['Fernverkehr', LONG_DISTANCE_PRODUCTS],
		['Nahverkehr', REGIONAL_PRODUCTS],
	])('the %s preset writes exactly its product list and is the only pressed preset', async (name, products) => {
		const user = userEvent.setup()
		render(<Harness initial={{ products: ['ICE', 'BUS'] }} />)
		expect(pressed('Zugarten')).toEqual([])

		await user.click(within(screen.getByRole('group', { name: 'Zugarten' })).getByRole('button', { name }))
		expect(state().products).toEqual(products)
		expect(pressed('Zugarten')).toEqual([name])
		for (const product of ALL_PRODUCTS) {
			expect(checkbox(PRODUCT_LABELS[product]).checked, product).toBe(products.includes(product))
		}
	})

	it('shows all ten product choices without another disclosure', () => {
		const { unmount } = render(<Harness />)
		for (const product of ALL_PRODUCTS) expect(checkbox(PRODUCT_LABELS[product])).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Zugarten anpassen' })).toBeNull()
		unmount()

		// A stored list that is no preset has nowhere else to show itself.
		render(<Harness initial={{ products: ['ICE', 'BUS'] }} />)
		expect(checkbox('ICE').checked).toBe(true)
		expect(checkbox('Bus').checked).toBe(true)
	})

	it('unticking a product chip removes only that product', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(checkbox('IC / EC'))
		expect(state().products).toEqual(ALL_PRODUCTS.filter(product => product !== 'EC_IC'))
		expect(checkbox('IC / EC').checked).toBe(false)
		expect(pressed('Zugarten')).toEqual([])
	})

	it('ticking a product chip keeps the canonical product order', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ products: ['SBAHN'] }} />)
		await user.click(checkbox('ICE'))
		expect(state().products).toEqual(['ICE', 'SBAHN'])
	})

	it('keeps the last remaining product rather than asking DB for nothing', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ products: ['ICE'] }} />)
		await user.click(checkbox('ICE'))
		expect(state().products).toEqual(['ICE'])
		expect(checkbox('ICE').checked).toBe(true)
	})

	it('the Deutschlandticket-only switch forces 2. Klasse on and leaves the class alone when off', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ firstClass: true }} />)

		await user.click(checkbox(DTICKET_ONLY))
		expect(state().deutschlandTicketOnly).toBe(true)
		expect(state().firstClass).toBe(false)
		expect(checkbox(DTICKET_ONLY).checked).toBe(true)

		await user.click(checkbox(DTICKET_ONLY))
		expect(state().deutschlandTicketOnly).toBe(false)
		expect(state().firstClass).toBe(false)
		expect(checkbox(DTICKET_ONLY).checked).toBe(false)
	})
})

describe('Umstiege und Zeit', () => {
	it.each([
		['egal', null],
		['Direkt', 0],
		['max. 1', 1],
		['max. 2', 2],
	])('Umstiege choice %j writes maxTransfers %j', async (label, expected) => {
		const user = userEvent.setup()
		render(<Harness initial={{ maxTransfers: expected === null ? 1 : null }} />)
		await user.click(within(screen.getAllByRole('group', { name: 'Umstiege' })[1]).getByRole('button', { name: label }))
		expect(state().maxTransfers).toBe(expected)
		expect(pressed('Umstiege')).toEqual([label])
	})

	// DB takes two via stops at most, so a third transfer limit never changed
	// an answer (2026-09 design, 3b).
	it('offers no max. 3', () => {
		render(<Harness />)
		expect(screen.queryByRole('button', { name: 'max. 3' })).toBeNull()
	})

	const TRANSFER_CASES: [string, number | null][] = [
		['', null],
		...TRANSFER_MINUTES.map((minutes): [string, number] => [String(minutes), minutes]),
	]

	it.each(TRANSFER_CASES)('Mindest-Umsteigezeit option %j writes minTransferMinutes %j', async (option, expected) => {
		const user = userEvent.setup()
		render(<Harness initial={{ minTransferMinutes: expected === null ? 20 : null }} />)
		await user.selectOptions(combobox('Mindest-Umsteigezeit'), option)
		expect(state().minTransferMinutes).toBe(expected)
		expect(combobox('Mindest-Umsteigezeit').value).toBe(option)
	})

	it('the arrival switch writes arriveBy in both directions', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(checkbox(ARRIVE_BY))
		expect(state().arriveBy).toBe(true)
		expect(checkbox(ARRIVE_BY).checked).toBe(true)
		await user.click(checkbox(ARRIVE_BY))
		expect(state().arriveBy).toBe(false)
		expect(checkbox(ARRIVE_BY).checked).toBe(false)
	})
})

describe('Zwischenhalt', () => {
	it('adds a picked station as a pass-through stop', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await addVia(user, 'Hannover Hbf')
		expect(state().via).toEqual([{ id: 'A=1@O=Hannover Hbf@', name: 'Hannover Hbf', dwellMinutes: null }])
		expect(screen.getByText('Hannover Hbf')).toBeTruthy()
	})

	it.each([
		...VIA_DWELL_MINUTES.map((minutes): [string, number] => [String(minutes), minutes]),
		['', null],
	])('Mindestzeit option %j writes dwellMinutes %j on that stop only', async (option, expected) => {
		const user = userEvent.setup()
		render(<Harness initial={{ via: [
			{ id: 'A=1@O=Hannover Hbf@', name: 'Hannover Hbf', dwellMinutes: expected === null ? 60 : null },
			{ id: 'A=1@O=Fulda@', name: 'Fulda', dwellMinutes: 30 },
		] }} />)
		await user.selectOptions(combobox('Mindestzeit in Hannover Hbf'), option)
		expect(state().via.map(stop => stop.dwellMinutes)).toEqual([expected, 30])
		expect(combobox('Mindestzeit in Hannover Hbf').value).toBe(option)
	})

	// The limit lives on the button; the sentence that explained it is gone
	// and the station field only exists once the button was pressed.
	it('names the measured two-stop DB limit on the button and opens the field on demand', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		expect(screen.getByRole('button', { name: '\u00dcber Bahnhof (max. 2)' })).toBeTruthy()
		expect(screen.queryByText(/Zwischenhalte/)).toBeNull()
		expect(screen.queryByRole('combobox', { name: '\u00dcber Bahnhof' })).toBeNull()
		await user.click(screen.getByRole('button', { name: VIA_BUTTON }))
		expect(screen.getByRole('combobox', { name: '\u00dcber Bahnhof' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: VIA_BUTTON })).toBeNull()
	})

	it('removes exactly the stop whose button was pressed', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ via: [
			{ id: 'A=1@O=Hannover Hbf@', name: 'Hannover Hbf', dwellMinutes: null },
			{ id: 'A=1@O=Fulda@', name: 'Fulda', dwellMinutes: 30 },
		] }} />)
		await user.click(screen.getByRole('button', { name: 'Hannover Hbf entfernen' }))
		expect(state().via).toEqual([{ id: 'A=1@O=Fulda@', name: 'Fulda', dwellMinutes: 30 }])
		expect(screen.queryByText('Hannover Hbf')).toBeNull()
	})

	it('takes a second stop, then hides the input at the maximum', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		const names = ['Hannover Hbf', 'Fulda', 'Kassel-Wilhelmsh\u00f6he']
		for (const name of names.slice(0, MAX_VIA_STOPS)) await addVia(user, name)
		expect(state().via.map(stop => stop.name)).toEqual(names.slice(0, MAX_VIA_STOPS))
		expect(screen.queryByRole('button', { name: VIA_BUTTON })).toBeNull()
		expect(screen.queryByRole('combobox', { name: '\u00dcber Bahnhof' })).toBeNull()
	})

	it('ignores a station that is already a stop', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await addVia(user, 'Hannover Hbf')
		await addVia(user, 'Hannover Hbf')
		expect(state().via.map(stop => stop.name)).toEqual(['Hannover Hbf'])
	})
})

describe('Deutschlandticket', () => {
	const DTICKET = /^Deutschlandticket vorhanden/

	it('sets the ticket for everyone who can hold one, and clears it again', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ travellers: [
			adult(),
			{ type: 'KLEINKIND', bahncard: null, deutschlandTicket: false },
			{ type: 'HUND', bahncard: null, deutschlandTicket: false },
		] }} />)
		expect(checkbox(DTICKET).checked).toBe(false)
		expect(screen.getByText('Berechnet nur die Z\u00fcge, die das Ticket nicht abdeckt.')).toBeTruthy()

		await user.click(checkbox(DTICKET))
		expect(state().travellers.map(traveller => traveller.deutschlandTicket)).toEqual([true, false, false])
		expect(checkbox(DTICKET).checked).toBe(true)

		await user.click(checkbox(DTICKET))
		expect(state().travellers.map(traveller => traveller.deutschlandTicket)).toEqual([false, false, false])
		expect(checkbox(DTICKET).checked).toBe(false)
	})

	it('shows a mixed group as on and says where the per-person choice lives', () => {
		render(<Harness initial={{ travellers: [adult({ deutschlandTicket: true }), adult()] }} />)
		expect(checkbox(DTICKET).checked).toBe(true)
		expect(screen.getByText('1 von 2 Personen \u2013 je Person unter Reisende')).toBeTruthy()
	})
})

describe('Reisende', () => {
	const TYPE_CASES: [TravellerType, Traveller][] = [
		['ERWACHSENER', { type: 'ERWACHSENER', bahncard: 'BC25_2', deutschlandTicket: true }],
		['SENIOR', { type: 'SENIOR', bahncard: 'BC25_2', deutschlandTicket: true }],
		['JUGENDLICHER', { type: 'JUGENDLICHER', bahncard: 'BC25_2', deutschlandTicket: true }],
		['KIND', { type: 'KIND', bahncard: null, deutschlandTicket: true }],
		['KLEINKIND', { type: 'KLEINKIND', bahncard: null, deutschlandTicket: false }],
		['HUND', { type: 'HUND', bahncard: null, deutschlandTicket: false }],
	]

	it('offers exactly the selectable traveller types, each with its age band', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(chips(1)[0])
		const options = within(screen.getByRole('listbox', { name: 'Person 1' })).getAllByRole('option')
		expect(options.map(option => option.textContent)).toEqual([
			'Erwachsener27 bis 64 Jahre', 'Seniorab 65 Jahren', 'Jugendlicher15 bis 26 Jahre', 'Kind6 bis 14 Jahre', 'Kleinkind0 bis 5 Jahre', 'Hund',
		])
		expect(options.map(option => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false'])
		expect((options[4] as HTMLButtonElement).disabled).toBe(true)
		expect((options[5] as HTMLButtonElement).disabled).toBe(true)
		expect(SELECTABLE_TRAVELLERS).toHaveLength(options.length)
	})

	it('opens one choice at a time and closes it again on Escape and outside taps', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(chips(1)[0])
		expect(screen.getByRole('listbox', { name: 'Person 1' })).toBeTruthy()
		expect(chips(1)[0].getAttribute('aria-expanded')).toBe('true')

		await user.click(chips(1)[1])
		expect(screen.queryByRole('listbox', { name: 'Person 1' })).toBeNull()
		expect(screen.getByRole('listbox', { name: 'Erm\u00e4\u00dfigung f\u00fcr Person 1' })).toBeTruthy()

		await user.keyboard('{Escape}')
		expect(screen.queryByRole('listbox')).toBeNull()
		expect(document.activeElement).toBe(chips(1)[1])

		await user.click(chips(1)[0])
		await user.click(screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }))
		expect(screen.queryByRole('listbox')).toBeNull()
	})

	it.each(TYPE_CASES)('switching Person 1 to %s keeps or clears card and D-Ticket by type', async (type, expected) => {
		const user = userEvent.setup()
		const from: TravellerType = type === 'SENIOR' ? 'ERWACHSENER' : 'SENIOR'
		render(<Harness initial={{ travellers: [
			{ type: from, bahncard: 'BC25_2', deutschlandTicket: true },
			adult({ deutschlandTicket: true }),
		] }} />)
		await chooseType(user, 1, type)
		expect(state().travellers).toEqual([expected, adult({ deutschlandTicket: true })])
		expect(chips(1)[0].textContent?.trim()).toBe(travellerName(type))
		if (expected.bahncard) expect(chips(1)[1].textContent?.trim()).toBe('BahnCard 25')
		else expect(chips(1)[1]).toBeUndefined()
		if (expected.deutschlandTicket) expect(checkbox('D-Ticket vorhanden f\u00fcr Person 1').checked).toBe(true)
		else expect(screen.queryByRole('checkbox', { name: 'D-Ticket vorhanden f\u00fcr Person 1' })).toBeNull()
	})

	it('shows no card and no D-Ticket chip for a dog and for a small child', () => {
		render(<Harness initial={{ travellers: [
			adult(), { type: 'HUND', bahncard: null, deutschlandTicket: false }, { type: 'KLEINKIND', bahncard: null },
		] }} />)
		for (const index of [2, 3]) {
			expect(chips(index), `Person ${index}`).toHaveLength(1)
			expect(screen.queryByRole('checkbox', { name: `D-Ticket vorhanden f\u00fcr Person ${index}` })).toBeNull()
		}
		expect(chips(1)).toHaveLength(2)
		expect(checkbox('D-Ticket vorhanden f\u00fcr Person 1')).toBeTruthy()
	})

	it('asks 15 bis 26 for the age in the open menu, shows it on the chip and clears it with the type', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(chips(1)[0])
		expect(screen.queryByLabelText('Alter f\u00fcr Person 1')).toBeNull()

		// Choosing the youth keeps the menu open on the age field.
		await user.click(screen.getByRole('option', { name: /^Jugendlicher/ }))
		const age = screen.getByLabelText('Alter f\u00fcr Person 1') as HTMLInputElement
		expect(age.min).toBe('15')
		expect(age.max).toBe('26')
		await user.type(age, '19')
		expect(state().travellers).toEqual([{ type: 'JUGENDLICHER', bahncard: null, deutschlandTicket: false, age: 19 }])
		expect(chips(1)[0].textContent?.trim()).toBe('19 Jahre')

		await user.clear(screen.getByLabelText('Alter f\u00fcr Person 1'))
		expect(state().travellers[0].age).toBeUndefined()
		expect(chips(1)[0].textContent?.trim()).toBe('Jugendlicher')

		await user.type(screen.getByLabelText('Alter f\u00fcr Person 1'), '24')
		await user.click(screen.getByRole('option', { name: /^Kind/ }))
		expect(state().travellers).toEqual([{ type: 'KIND', bahncard: null, deutschlandTicket: false }])
		expect(screen.queryByRole('listbox')).toBeNull()
		expect(screen.queryByLabelText('Alter f\u00fcr Person 1')).toBeNull()
	})

	it.each(BAHNCARD_ORDER)('BahnCard option %s writes bahncard for that person only', async card => {
		const user = userEvent.setup()
		render(<Harness initial={{ travellers: [adult(), adult()] }} />)
		await chooseCard(user, 2, card)
		expect(state().travellers.map(traveller => traveller.bahncard)).toEqual([null, card])
		// The chip names the card and only an unusual class; three chips stay on one line.
		expect(chips(2)[1].textContent?.trim()).toBe(BAHNCARD_LABELS[card].replace(', 2. Kl.', ''))
		expect(chips(1)[1].textContent?.trim()).toBe('ohne BahnCard')
	})

	it.each(INTERNATIONAL_CARD_ORDER)('international card %s writes bahncard cleanly and summarizes clearly', async card => {
		const user = userEvent.setup()
		render(<Harness initial={{ travellers: [adult()] }} />)
		await chooseCard(user, 1, card)
		expect(state().travellers[0].bahncard).toBe(card)
		expect(chips(1)[1].textContent?.trim()).toBe(BAHNCARD_LABELS[card].replace(', 2. Kl.', ''))
		expect(bahnCardSummary(state().travellers)).not.toContain('_')
	})

	it('ohne BahnCard writes null', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ travellers: [adult({ bahncard: 'BC50_1' })] }} />)
		expect(chips(1)[1].textContent?.trim()).toBe('BahnCard 50, 1. Kl.')
		await chooseCard(user, 1, null)
		expect(state().travellers[0].bahncard).toBeNull()
	})

	// The reported bug: with no D-Ticket ticked, the summary still led with a
	// D-Ticket offer. The checkbox is the only writer of this flag, per person.
	it('the D-Ticket chip writes deutschlandTicket for exactly that person', async () => {
		const user = userEvent.setup()
		render(<Harness initial={{ travellers: [adult(), adult()] }} />)
		const tickets = (): boolean[] => state().travellers.map(traveller => traveller.deutschlandTicket === true)
		expect(tickets()).toEqual([false, false])

		await user.click(checkbox('D-Ticket vorhanden f\u00fcr Person 2'))
		expect(tickets()).toEqual([false, true])
		await user.click(checkbox('D-Ticket vorhanden f\u00fcr Person 1'))
		expect(tickets()).toEqual([true, true])
		await user.click(checkbox('D-Ticket vorhanden f\u00fcr Person 2'))
		expect(tickets()).toEqual([true, false])
		expect(checkbox('D-Ticket vorhanden f\u00fcr Person 1').checked).toBe(true)
		expect(checkbox('D-Ticket vorhanden f\u00fcr Person 2').checked).toBe(false)
	})

	it('Person hinzufuegen appends a plain adult and stops at six', async () => {
		const user = userEvent.setup()
		const senior: Traveller = { type: 'SENIOR', bahncard: 'BC50_2', deutschlandTicket: true }
		render(<Harness initial={{ travellers: [senior, adult(), adult(), adult(), adult()] }} />)
		await user.click(screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }))
		expect(state().travellers).toEqual([senior, adult(), adult(), adult(), adult(), adult()])
		expect((screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }) as HTMLButtonElement).disabled).toBe(true)
	})

	it('Person N entfernen sits on the row and keeps one paying traveller', async () => {
		const user = userEvent.setup()
		const senior: Traveller = { type: 'SENIOR', bahncard: 'BC25_2', deutschlandTicket: false }
		const dog: Traveller = { type: 'HUND', bahncard: null, deutschlandTicket: false }
		render(<Harness initial={{ travellers: [adult(), senior, dog] }} />)

		await user.click(screen.getByRole('button', { name: 'Person 2 entfernen' }))
		expect(state().travellers).toEqual([adult(), dog])

		// The last paying traveller cannot go; the dog still can.
		expect(screen.queryByRole('button', { name: 'Person 1 entfernen' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Person 2 entfernen' }))
		expect(state().travellers).toEqual([adult()])
		expect(screen.queryByRole('button', { name: /entfernen$/ })).toBeNull()
	})

	it('the Fahrradmitnahme switch writes bikeCarriage in both directions', async () => {
		const user = userEvent.setup()
		render(<Harness />)
		await user.click(checkbox('Fahrradmitnahme'))
		expect(state().bikeCarriage).toBe(true)
		expect(checkbox('Fahrradmitnahme').checked).toBe(true)

		await user.click(checkbox('Fahrradmitnahme'))
		expect(state().bikeCarriage).toBe(false)
		expect(checkbox('Fahrradmitnahme').checked).toBe(false)
	})

	it('shows each person as chips: age on the type chip, the card without its usual class', () => {
		render(<Harness initial={{ travellers: [
			adult({ bahncard: 'BC25_2', deutschlandTicket: true }),
			{ type: 'JUGENDLICHER', bahncard: null, deutschlandTicket: false, age: 17 },
		] }} />)
		expect(chips(1).map(chip => chip.textContent?.trim())).toEqual(['Erwachsener', 'BahnCard 25'])
		expect(checkbox('D-Ticket vorhanden f\u00fcr Person 1').checked).toBe(true)
		expect(chips(2).map(chip => chip.textContent?.trim())).toEqual(['17 Jahre', 'ohne BahnCard'])
		expect(screen.queryByRole('button', { name: /\u00e4ndern$/ })).toBeNull()
	})
})
