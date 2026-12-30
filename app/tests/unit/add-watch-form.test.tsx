import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AddWatchForm } from '../../src/components/AddWatchForm.js'
import { addDays, MAX_RANGE_DAYS, todayInBerlin } from '../../src/lib/calendar.js'
import { defaultFareOptions, noFilters, type Station } from '../../src/lib/types.js'
import { roundTripShopLink } from '../../src/lib/shop-link.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { VendoApi } from '../../src/lib/db-vendo.js'

const KOELN: Station = { id: 'A=1@O=Koeln Hbf@', extId: '8000207', name: 'Koeln Hbf' }
const HAMBURG: Station = { id: 'A=1@O=Hamburg Hbf@', extId: '8002549', name: 'Hamburg Hbf' }

const api = (): DbApi => ({
	locations: vi.fn(async (query: string) =>
		(query.toLowerCase().includes('koel') ? [KOELN] : [HAMBURG])),
	bestPriceForDay: vi.fn(),
	journeysAt: vi.fn(),
	fareLadder: vi.fn(),
	journeyFromShare: vi.fn(),
})

const vendo = (): VendoApi => ({ locations: vi.fn(async () => []) } as unknown as VendoApi)

const pick = async (
	user: ReturnType<typeof userEvent.setup>,
	label: string,
	typed: string,
	name: string,
): Promise<void> => {
	await user.click(screen.getByLabelText(label))
	await user.paste(typed)
	await user.click(await screen.findByText(name))
}

describe('AddWatchForm', () => {
	it('imports route, days and fare options from a bahn.de link', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const day = addDays(todayInBerlin(), 10)
		const returnDay = addDays(day, 3)
		const importedOptions = {
			...defaultFareOptions(),
			firstClass: true,
			maxTransfers: 0,
			travellers: [{ type: 'SENIOR' as const, bahncard: 'BC25_1' as const }],
		}
		const link = roundTripShopLink({ origin: KOELN, destination: HAMBURG }, day, returnDay, importedOptions)
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-link'}
				onCreate={onCreate}
			/>,
		)

		await user.click(screen.getByText('bahn.de-Link \u00fcbernehmen', { exact: true }))
		fireEvent.change(screen.getByLabelText('bahn.de-Suchlink f\u00fcr Preisalarm'), {
			target: { value: link },
		})
		await user.click(screen.getByRole('button', { name: '\u00dcbernehmen' }))

		expect((screen.getByLabelText('Startbahnhof') as HTMLInputElement).value).toBe('Koeln Hbf')
		expect((screen.getByLabelText('Zielbahnhof') as HTMLInputElement).value).toBe('Hamburg Hbf')
		expect((screen.getByLabelText('Reisetag') as HTMLInputElement).value).toBe(day)
		expect((screen.getByRole('checkbox', { name: /R\u00fcckfahrt mitbeobachten/ }) as HTMLInputElement).checked)
			.toBe(true)
		expect((screen.getByLabelText('R\u00fcckfahrt am') as HTMLInputElement).value).toBe(returnDay)
		expect(screen.getByRole('status').textContent).toBe('Strecke und Reisetage \u00fcbernommen.')

		await user.click(screen.getByRole('button', { name: 'Beide Richtungen beobachten' }))
		const created = onCreate.mock.calls[0][0]
		expect(created[0].options).toMatchObject({
			firstClass: true,
			maxTransfers: 0,
			travellers: [{ type: 'SENIOR', bahncard: 'BC25_1' }],
		})
	})

	it('allows today as a named day and as the start of a range', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const today = todayInBerlin()
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={today}
				latestDay={null}
				defaultOpen
				newId={() => 'w-today'}
				onCreate={onCreate}
			/>,
		)

		await pick(user, 'Startbahnhof', 'Koeln', 'Koeln Hbf')
		await pick(user, 'Zielbahnhof', 'Hamburg', 'Hamburg Hbf')
		expect(screen.getByLabelText('Reisetag').getAttribute('min')).toBe(today)
		await user.click(screen.getByRole('button', { name: 'Zeitraum' }))
		fireEvent.change(screen.getByLabelText('Fr\u00fchestens'), { target: { value: today } })
		fireEvent.change(screen.getByLabelText('Sp\u00e4testens'), { target: { value: addDays(today, 1) } })
		await user.click(screen.getByRole('button', { name: 'Preisalarm anlegen' }))

		expect(onCreate).toHaveBeenCalledOnce()
		expect(onCreate.mock.calls[0][0][0].dates).toEqual([today, addDays(today, 1)])
	})

	it('creates a dated watch on the named day, and a second one for the return', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const day = addDays(todayInBerlin(), 10)
		const returnDay = addDays(day, 3)
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-test'}
				onCreate={onCreate}
			/>,
		)

		await pick(user, 'Startbahnhof', 'Koeln', 'Koeln Hbf')
		await pick(user, 'Zielbahnhof', 'Hamburg', 'Hamburg Hbf')
		fireEvent.change(screen.getByLabelText('Reisetag'), { target: { value: day } })

		await user.click(screen.getByRole('checkbox', { name: /R\u00fcckfahrt mitbeobachten/ }))
		fireEvent.change(screen.getByLabelText('R\u00fcckfahrt am'), { target: { value: returnDay } })
		await user.click(screen.getByRole('button', { name: 'Beide Richtungen beobachten' }))

		expect(onCreate).toHaveBeenCalledOnce()
		const added = onCreate.mock.calls[0][0]
		expect(added).toHaveLength(2)
		expect(added[0].origin.name).toBe('Koeln Hbf')
		expect(added[0].destination.name).toBe('Hamburg Hbf')
		expect(added[0].dates).toEqual([day])
		expect(added[0].threshold).toBeNull()
		expect(added[1].origin.name).toBe('Hamburg Hbf')
		expect(added[1].destination.name).toBe('Koeln Hbf')
		expect(added[1].dates).toEqual([returnDay])
	})

	it('opens as a focused dialog and closes without changing the page', async () => {
		const user = userEvent.setup()
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				newId={() => 'w-test'}
				onCreate={vi.fn()}
			/>,
		)

		expect(screen.queryByRole('dialog')).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Preisalarm hinzuf\u00fcgen' }))
		expect(screen.getByRole('dialog', { name: 'Preisalarm hinzuf\u00fcgen' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	/*
	 * The search's scan budget is not the watch's horizon.
	 *
	 * A traveller in Duesseldorf could not watch 18 September on 19 August: the
	 * Reisetag field carried max = today + MAX_RANGE_DAYS and the browser
	 * refused with "Wert muss kleiner oder gleich <heute+14> sein". A named
	 * date costs ONE request per run whenever it is; only a range's length is
	 * a budget.
	 */
	it('watches a named day far past the search range, with no date ceiling before a search', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const day = addDays(todayInBerlin(), MAX_RANGE_DAYS + 30)
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-test'}
				onCreate={onCreate}
			/>,
		)

		expect(screen.getByLabelText('Reisetag').getAttribute('max')).toBeNull()

		await pick(user, 'Startbahnhof', 'Koeln', 'Koeln Hbf')
		await pick(user, 'Zielbahnhof', 'Hamburg', 'Hamburg Hbf')
		fireEvent.change(screen.getByLabelText('Reisetag'), { target: { value: day } })
		await user.click(screen.getByRole('button', { name: 'Preisalarm anlegen' }))

		expect(onCreate).toHaveBeenCalledOnce()
		expect(onCreate.mock.calls[0][0][0].dates).toEqual([day])
	})

	it('stops at the day DB last reported selling, and says so', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const horizon = addDays(todayInBerlin(), 60)
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={horizon}
				defaultOpen
				newId={() => 'w-test'}
				onCreate={onCreate}
			/>,
		)

		expect(screen.getByLabelText('Reisetag').getAttribute('max')).toBe(horizon)

		await pick(user, 'Startbahnhof', 'Koeln', 'Koeln Hbf')
		await pick(user, 'Zielbahnhof', 'Hamburg', 'Hamburg Hbf')
		fireEvent.change(screen.getByLabelText('Reisetag'), { target: { value: addDays(horizon, 1) } })
		// Submitted past the browser's own `max` check on purpose. That check is
		// the first line and the one the traveller sees; the guard behind it is
		// what catches a value the input never validated - a day chosen before a
		// search reported the horizon, or a picker that hands back an out-of-range
		// date. Clicking here would simply be swallowed by jsdom's validation.
		fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement)

		expect(onCreate).not.toHaveBeenCalled()
		expect(screen.getByRole('alert').textContent).toMatch(/noch nicht im Verkauf/)
	})

	it('still caps a RANGE at the scan budget, because that one is one request per day', async () => {
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-test'}
				onCreate={vi.fn()}
			/>,
		)

		fireEvent.click(screen.getByRole('button', { name: 'Zeitraum' }))
		const from = screen.getByLabelText('Frühestens') as HTMLInputElement
		fireEvent.change(from, { target: { value: addDays(todayInBerlin(), 40) } })
		expect(screen.getByLabelText('Spätestens').getAttribute('max'))
			.toBe(addDays(from.value, MAX_RANGE_DAYS - 1))
	})

	it('asks for stations instead of guessing from free text', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-test'}
				onCreate={onCreate}
			/>,
		)
		await user.click(screen.getByRole('button', { name: 'Preisalarm anlegen' }))
		expect(onCreate).not.toHaveBeenCalled()
		expect(screen.getByRole('alert').textContent).toMatch(/aus der Liste/)
	})

	it('stores daily departure and arrival time windows on a range watch and blocks reversed windows', async () => {
		const user = userEvent.setup()
		const onCreate = vi.fn()
		const fromDay = addDays(todayInBerlin(), 10)
		const untilDay = addDays(fromDay, 4)
		render(
			<AddWatchForm
				api={api()}
				vendoApi={vendo()}
				options={defaultFareOptions()}
				filters={noFilters()}
				earliestDay={addDays(todayInBerlin(), 1)}
				latestDay={null}
				defaultOpen
				newId={() => 'w-time'}
				onCreate={onCreate}
			/>,
		)

		await pick(user, 'Startbahnhof', 'Koeln', 'Koeln Hbf')
		await pick(user, 'Zielbahnhof', 'Hamburg', 'Hamburg Hbf')
		await user.click(screen.getByRole('button', { name: 'Zeitraum' }))
		expect(screen.getByText('Gilt f\u00fcr jeden Tag im Zeitraum.')).toBeTruthy()
		fireEvent.change(screen.getByLabelText('Fr\u00fchestens'), { target: { value: fromDay } })
		fireEvent.change(screen.getByLabelText('Sp\u00e4testens'), { target: { value: untilDay } })

		fireEvent.change(screen.getByLabelText('Abfahrt fr\u00fchestens'), { target: { value: '16:00' } })
		fireEvent.change(screen.getByLabelText('Abfahrt sp\u00e4testens'), { target: { value: '15:00' } })
		expect((screen.getByRole('button', { name: 'Preisalarm anlegen' }) as HTMLButtonElement).disabled).toBe(true)

		fireEvent.change(screen.getByLabelText('Abfahrt fr\u00fchestens'), { target: { value: '09:00' } })
		fireEvent.change(screen.getByLabelText('Ankunft sp\u00e4testens'), { target: { value: '19:30' } })
		expect((screen.getByRole('button', { name: 'Preisalarm anlegen' }) as HTMLButtonElement).disabled).toBe(false)

		await user.click(screen.getByRole('button', { name: 'Preisalarm anlegen' }))
		expect(onCreate).toHaveBeenCalledOnce()
		expect(onCreate.mock.calls[0][0][0].filters).toMatchObject({
			departureAfterMinutes: 9 * 60,
			departureBeforeMinutes: 15 * 60,
			arrivalAfterMinutes: null,
			arrivalBeforeMinutes: 19 * 60 + 30,
		})
	})
})
