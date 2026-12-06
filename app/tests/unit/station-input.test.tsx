import { createRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StationInput, type StationInputHandle } from '../../src/components/StationInput.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { Station } from '../../src/lib/types.js'
import { makeDbApi, required, type DbApiStub } from '../support/factories.js'

const BERLIN: Station = { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' }
const BERLIN_ALL: Station = { id: 'A=1@O=BERLIN@', extId: '8096003', name: 'BERLIN' }

const api = (): DbApiStub => makeDbApi({
	locations: vi.fn<DbApi['locations']>(async () => [BERLIN, BERLIN_ALL]),
})

/** Mirrors App.tsx: the picked station is owned by the parent. */
const Harness = ({ initial }: { initial: Station | null }) => {
	const [value, setValue] = useState<Station | null>(initial)
	return (
		<>
			<StationInput api={api()} label="Startbahnhof" placeholder="Von" value={value} onChange={setValue} />
			<button type="button" onClick={() => setValue(BERLIN)}>Zuletzt gesucht</button>
		</>
	)
}

const field = () => screen.getByLabelText('Startbahnhof') as HTMLInputElement

describe('StationInput', () => {
	it('fills the field from an externally chosen station without opening the list', async () => {
		// The bug: picking a recent route opened the suggestion list on top of the
		// rest of the form, so the next tap hit a suggestion instead of the
		// control the user aimed at.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.click(screen.getByText('Zuletzt gesucht'))
		expect(field().value).toBe('Berlin Hbf')
		expect(screen.queryByRole('listbox')).toBeNull()
		expect(field().getAttribute('aria-expanded')).toBe('false')
	})

	it('keeps what is typed over an already-picked station', async () => {
		// The first keystroke clears the parent's selection; syncing that null
		// back into the field would erase the characters as they are typed.
		const user = userEvent.setup()
		render(<Harness initial={BERLIN} />)
		expect(field().value).toBe('Berlin Hbf')
		await user.clear(field())
		await user.type(field(), 'Ham')
		expect(field().value).toBe('Ham')
	})

	it('keeps the suggestion in place until the tap completes', async () => {
		// iOS finishes a native tap after pointer-down. Removing the list during
		// pointer-down exposes the date controls underneath, so the same tap can
		// select a station and change the search mode or enable a return trip.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		const berlin = await screen.findByRole('option', { name: 'Berlin Hbf' })

		fireEvent.pointerDown(berlin)
		expect(field().value).toBe('Ber')
		expect(screen.getByRole('listbox')).toBeTruthy()

		fireEvent.click(berlin)
		expect(field().value).toBe('Berlin Hbf')
		expect(screen.queryByRole('listbox')).toBeNull()
	})

	it('settles on the top match when the traveller leaves the field without tapping a row', async () => {
		// Max, 2026-09-17: people typed "Bad Woerishofen" and "Muenchen", never
		// tapped the list, saw both names in the fields and a button that did
		// nothing. Leaving the field with a matched list is the choice.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		await screen.findByRole('option', { name: 'Berlin Hbf' })
		await user.tab()
		expect(field().value).toBe('Berlin Hbf')
		expect(screen.queryByRole('listbox')).toBeNull()
	})

	it('settles when the list lands after the field was already left', async () => {
		// Typing and tapping the button inside the debounce window: the lookup
		// arrives with the field blurred, and must resolve rather than pop a
		// list open over a field nobody is in.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		await user.tab()
		expect(field().value).toBe('Ber')
		await screen.findByDisplayValue('Berlin Hbf')
		expect(screen.queryByRole('listbox')).toBeNull()
	})

	it('lets a tapped row win over the top match', async () => {
		// The finger is on the second row; the blur that tap causes must not
		// settle on the first one underneath it.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		const all = await screen.findByRole('option', { name: 'BERLIN' })
		fireEvent.pointerDown(all)
		// React's onBlur listens to focusout.
		fireEvent.focusOut(field())
		expect(field().value).toBe('Ber')
		fireEvent.click(all)
		expect(field().value).toBe('BERLIN')
	})

	it('keeps the field focused through a touch tap on a row', async () => {
		// Touch order: pointerup comes before the mousedown that would move focus.
		// That mousedown must not blur the field, or the blur settles on the top row.
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		const all = await screen.findByRole('option', { name: 'BERLIN' })
		fireEvent.pointerDown(all)
		fireEvent.pointerUp(all)
		expect(fireEvent.mouseDown(all)).toBe(false)
		expect(field().value).toBe('Ber')
		fireEvent.click(all)
		expect(field().value).toBe('BERLIN')
	})

	it('settles again after a list press that never became a row tap', async () => {
		const user = userEvent.setup()
		render(<Harness initial={null} />)
		await user.type(field(), 'Ber')
		fireEvent.pointerDown(await screen.findByRole('option', { name: 'BERLIN' }))
		// The finger slid off; the next press lands elsewhere and leaves the field.
		fireEvent.pointerDown(document.body)
		fireEvent.focusOut(field())
		expect(field().value).toBe('Berlin Hbf')
	})

	it('asks once more when a lookup fails, so the list still appears', async () => {
		// Report, 2026-09-21: no suggestions appeared at all.
		const flaky: DbApi = {
			...api(),
			locations: vi.fn()
				.mockRejectedValueOnce(new Error('offline'))
				.mockResolvedValue([BERLIN, BERLIN_ALL]),
		}
		const user = userEvent.setup()
		render(<StationInput api={flaky} label="Startbahnhof" placeholder="Von" value={null} onChange={vi.fn()} />)
		await user.type(field(), 'Ber')
		expect(await screen.findByRole('option', { name: 'Berlin Hbf' }, { timeout: 3_000 })).toBeTruthy()
	})

	it('resolves typed text on request when no list ever arrived', async () => {
		let online = false
		const lookups = vi.fn(async () => {
			if (!online) throw new Error('offline')
			return [BERLIN, BERLIN_ALL]
		})
		const onChange = vi.fn()
		const handle = createRef<StationInputHandle>()
		const user = userEvent.setup()
		render(<StationInput api={{ ...api(), locations: lookups }} label="Startbahnhof" placeholder="Von" value={null} onChange={onChange} ref={handle} />)
		await user.type(field(), 'Ber')
		await waitFor(() => expect(lookups).toHaveBeenCalledTimes(2), { timeout: 3_000 })
		expect(screen.queryByRole('listbox')).toBeNull()

		online = true
		let resolved: Station | null = null
		await act(async () => { resolved = await required(handle.current, 'station input handle').resolve() })
		expect(resolved).toEqual(BERLIN)
		expect(onChange).toHaveBeenLastCalledWith(BERLIN)
		expect(field().value).toBe('Berlin Hbf')
	})

	it('tells a form at once when there is nothing to resolve', async () => {
		// Native E2E, 2026-09-29: an empty search must fail in the same tick,
		// without a request, as it did before submit learned to resolve.
		const handle = createRef<StationInputHandle>()
		const locations = vi.fn(async () => [BERLIN])
		const user = userEvent.setup()
		render(<StationInput api={{ ...api(), locations }} label="Startbahnhof" placeholder="Von" value={null} onChange={vi.fn()} ref={handle} />)
		expect(required(handle.current, 'station input handle').canResolve()).toBe(false)
		await user.type(field(), 'B')
		expect(required(handle.current, 'station input handle').canResolve()).toBe(false)
		await user.type(field(), 'e')
		expect(required(handle.current, 'station input handle').canResolve()).toBe(true)
	})

	it('resolves to nothing when the lookup keeps failing', async () => {
		const handle = createRef<StationInputHandle>()
		const down: DbApi = { ...api(), locations: vi.fn(async () => { throw new Error('offline') }) }
		const user = userEvent.setup()
		render(<StationInput api={down} label="Startbahnhof" placeholder="Von" value={null} onChange={vi.fn()} ref={handle} />)
		await user.type(field(), 'Ber')
		let resolved: Station | null = BERLIN
		await act(async () => { resolved = await required(handle.current, 'station input handle').resolve() })
		expect(resolved).toBeNull()
		expect(field().value).toBe('Ber')
	})

	it('stays unresolved and can be marked when DB matches nothing', async () => {
		const empty: DbApi = { ...api(), locations: vi.fn(async () => []) }
		const user = userEvent.setup()
		render(<StationInput api={empty} label="Startbahnhof" placeholder="Von" value={null} onChange={vi.fn()} invalid />)
		await user.type(field(), 'Nirgendwo')
		await user.tab()
		expect(field().value).toBe('Nirgendwo')
		expect(field().getAttribute('aria-invalid')).toBe('true')
	})

	it('exposes its label to assistive technology as text, not as an escape sequence', () => {
		render(<Harness initial={null} />)
		expect(field().getAttribute('aria-label')).toBe('Startbahnhof')
		expect(field().getAttribute('aria-label')).not.toMatch(/\\u[0-9a-f]{4}/)
	})
})
