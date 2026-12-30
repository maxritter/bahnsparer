import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConnectionOptions } from '../../src/components/ConnectionOptions.js'
import { TravellerEditor } from '../../src/components/TravellerEditor.js'
import { BAHNCARD_ORDER, CAN_HOLD_BAHNCARD, INTERNATIONAL_CARD_ORDER, SELECTABLE_TRAVELLERS } from '../../src/lib/labels.js'
import { defaultFareOptions, noFilters, REGIONAL_PRODUCTS, canHoldDeutschlandTicket, type FareOptions, type FareFilters, type Traveller } from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { OperatorProvider } from '../../src/lib/operators.js'

const adult = (): Traveller => ({ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false })
const api = { locations: vi.fn(async () => []) } as unknown as DbApi
const operators = [{ id: 'flix', name: 'FlixTrain' }] as OperatorProvider[]
const personalOptions = { ...defaultFareOptions(), products: [...REGIONAL_PRODUCTS], maxTransfers: 1, minTransferMinutes: 15 }
const personalFilters = { ...noFilters(), maxExtraDurationMinutes: 120, hiddenOperators: ['flix'] }

const ConnectionHarness = ({ initialOptions = {}, initialFilters = {} }: { initialOptions?: Partial<FareOptions>, initialFilters?: Partial<FareFilters> }) => {
	const [options, setOptions] = useState({ ...defaultFareOptions(), ...initialOptions })
	const [filters, setFilters] = useState({ ...noFilters(), ...initialFilters })
	return <><ConnectionOptions options={options} filters={filters} defaultOptions={personalOptions} defaultFilters={personalFilters} api={api} operators={operators} returnTrip onOptions={setOptions} onFilters={setFilters} onValidityChange={() => undefined} /><pre data-testid="state">{JSON.stringify({ options, filters })}</pre></>
}
const connectionState = (): { options: FareOptions, filters: FareFilters } => JSON.parse(screen.getByTestId('state').textContent ?? '')
const TravellerHarness = ({ initial = [adult(), adult()] }: { initial?: Traveller[] }) => {
	const [travellers, setTravellers] = useState(initial)
	return <><TravellerEditor layout="fields" travellers={travellers} onChange={setTravellers} /><pre data-testid="people">{JSON.stringify(travellers)}</pre></>
}
const people = (): Traveller[] => JSON.parse(screen.getByTestId('people').textContent ?? '')

describe('complete native traveller fields', () => {
	it.each(SELECTABLE_TRAVELLERS)('edits %s with its permitted personal fields', async type => {
		const user = userEvent.setup()
		render(<TravellerHarness />)
		await user.selectOptions(screen.getByLabelText('Alter / Reisender f\u00fcr Person 1'), type)
		expect(people()[0].type).toBe(type)
		expect(screen.queryByLabelText('BahnCard f\u00fcr Person 1') !== null).toBe(CAN_HOLD_BAHNCARD(type))
		expect(screen.queryByLabelText('D-Ticket vorhanden f\u00fcr Person 1') !== null).toBe(canHoldDeutschlandTicket(people()[0]))
		if (type === 'JUGENDLICHER') {
			await user.type(screen.getByLabelText('Alter f\u00fcr Person 1'), '17')
			expect(people()[0].age).toBe(17)
		}
	})

	it('edits every supported BahnCard and international card without changing the other person', async () => {
		const user = userEvent.setup()
		render(<TravellerHarness />)
		for (const card of [...BAHNCARD_ORDER, ...INTERNATIONAL_CARD_ORDER]) {
			await user.selectOptions(screen.getByLabelText('BahnCard f\u00fcr Person 1'), card)
			expect(people()[0].bahncard).toBe(card)
			expect(people()[1]).toEqual(adult())
		}
		await user.selectOptions(screen.getByLabelText('BahnCard f\u00fcr Person 1'), '')
		expect(people()[0].bahncard).toBeNull()
	})

	it('adds to six, removes the selected person and keeps the last human', async () => {
		const user = userEvent.setup()
		render(<TravellerHarness initial={[adult()]} />)
		for (let count = 1; count < 6; count++) await user.click(screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }))
		expect(people()).toHaveLength(6)
		expect((screen.getByRole('button', { name: 'Person hinzuf\u00fcgen' }) as HTMLButtonElement).disabled).toBe(true)
		await user.click(screen.getByLabelText('D-Ticket vorhanden f\u00fcr Person 2'))
		await user.click(screen.getByRole('button', { name: 'Person 1 entfernen' }))
		expect(people()[0].deutschlandTicket).toBe(true)
		for (let count = 5; count > 1; count--) await user.click(screen.getByRole('button', { name: `Person ${count} entfernen` }))
		expect(screen.queryByRole('button', { name: 'Person 1 entfernen' })).toBeNull()
		const person = screen.getByRole('group', { name: 'Person 1' })
		expect((within(person).getByRole('option', { name: '0 bis 5 Jahre' }) as HTMLOptionElement).disabled).toBe(true)
		expect((within(person).getByRole('option', { name: 'Hund' }) as HTMLOptionElement).disabled).toBe(true)
	})

	it('allows selecting an under-six child alongside a paying traveller and keeps the paying traveller protected', async () => {
		const user = userEvent.setup()
		render(<TravellerHarness initial={[adult(), adult()]} />)
		await user.selectOptions(screen.getByLabelText('Alter / Reisender f\u00fcr Person 2'), 'KLEINKIND')
		expect((screen.getByLabelText('Alter / Reisender f\u00fcr Person 2') as HTMLSelectElement).value).toBe('KLEINKIND')
		expect(screen.queryByLabelText('BahnCard f\u00fcr Person 2')).toBeNull()
		expect(screen.queryByLabelText('D-Ticket vorhanden f\u00fcr Person 2')).toBeNull()
		expect(screen.queryByRole('button', { name: 'Person 1 entfernen' })).toBeNull()
		expect(screen.getByRole('button', { name: 'Person 2 entfernen' })).toBeTruthy()
		const person1 = screen.getByRole('group', { name: 'Person 1' })
		expect((within(person1).getByRole('option', { name: '0 bis 5 Jahre' }) as HTMLOptionElement).disabled).toBe(true)
	})
})

describe('combined connection criteria', () => {
	it('restores personal connection defaults while retaining travellers and tickets', async () => {
		const user = userEvent.setup()
		const party = [{ ...adult(), bahncard: 'BC25_2' as const, deutschlandTicket: true }]
		render(<ConnectionHarness initialOptions={{ travellers: party, bikeCarriage: true, deutschlandTicketOnly: true, products: ['ICE'], maxTransfers: 0, via: [{ id: 'x', name: 'Fulda', dwellMinutes: 90 }], arriveBy: true }} />)
		await user.click(screen.getByRole('button', { name: 'Meine Standards' }))
		expect(connectionState().options).toMatchObject({ products: REGIONAL_PRODUCTS, maxTransfers: 1, minTransferMinutes: 15, via: [], arriveBy: false, travellers: party, bikeCarriage: true, deutschlandTicketOnly: true })
		expect(connectionState().filters).toEqual(personalFilters)
		await user.click(screen.getByRole('button', { name: 'Ohne Einschr\u00e4nkungen' }))
		expect(connectionState().filters).toEqual(noFilters())
		expect(connectionState().options.products).toEqual(defaultFareOptions().products)
		expect(connectionState().options.travellers).toEqual(party)
	})

	it('shows stored non-preset values and preserves them when another filter changes', async () => {
		const user = userEvent.setup()
		render(<ConnectionHarness initialOptions={{ maxTransfers: 3, minTransferMinutes: 7, via: [{ id: 'x', name: 'Fulda', dwellMinutes: 90 }] }} initialFilters={{ maxExtraDurationMinutes: 90, maxDurationHours: 7, minScore: 55, minPunctualPercent: 65, maxTransferWaitMinutes: 45, hiddenOperators: ['unknown'] }} />)
		expect((screen.getByLabelText('Umstiege h\u00f6chstens') as HTMLSelectElement).value).toBe('3')
		expect((screen.getByLabelText('Mindest-Umsteigezeit') as HTMLSelectElement).value).toBe('7')
		expect((screen.getByLabelText('Maximale zus\u00e4tzliche Fahrzeit gegen\u00fcber der schnellsten passenden Verbindung') as HTMLSelectElement).value).toBe('90')
		expect((screen.getByLabelText('Mindestzeit in Fulda') as HTMLSelectElement).value).toBe('90')
		expect((screen.getByLabelText('Zuverl\u00e4ssigkeit mindestens') as HTMLSelectElement).value).toBe('55')
		await user.click(screen.getByRole('checkbox', { name: 'Ohne Bus und SEV' }))
		expect(connectionState()).toMatchObject({ options: { maxTransfers: 3, minTransferMinutes: 7 }, filters: { maxExtraDurationMinutes: 90, maxDurationHours: 7, minScore: 55, minPunctualPercent: 65, maxTransferWaitMinutes: 45, hiddenOperators: ['unknown'], excludeBus: true } })
		expect(screen.getByText('Die Uhrzeiten gelten f\u00fcr Hin- und R\u00fcckfahrt.')).toBeTruthy()
		expect(document.querySelector('details')).toBeNull()
	})
})
