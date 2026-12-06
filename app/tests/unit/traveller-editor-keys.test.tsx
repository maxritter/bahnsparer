import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TravellerEditor } from '../../src/components/TravellerEditor.js'
import type { Traveller } from '../../src/lib/types.js'

const youth = (age: number): Traveller => ({ type: 'JUGENDLICHER', age, bahncard: null, deutschlandTicket: false })

const Harness = ({ layout }: { layout: 'fields' | 'compact' }) => {
	const [travellers, setTravellers] = useState([youth(16), youth(20), youth(24)])
	return <TravellerEditor layout={layout} travellers={travellers} onChange={setTravellers} />
}

// "f.r" stands in for the umlaut so the source stays ASCII-only.
const ageName = (person: number): RegExp => new RegExp(`^Alter f.r Person ${person}$`)

const ageInput = (person: number): HTMLInputElement =>
	screen.getByRole('spinbutton', { name: ageName(person) })

// Rows are keyed by position: removing a middle traveller keeps keyboard and
// screen-reader focus on the remove button of the row that moves up.
describe('traveller rows are positional', () => {
	it('keeps focus on a remove button and the remaining values after removing a middle traveller (fields)', async () => {
		const user = userEvent.setup()
		render(<Harness layout="fields" />)
		expect(ageInput(1).value).toBe('16')
		expect(ageInput(2).value).toBe('20')
		expect(ageInput(3).value).toBe('24')

		await user.click(screen.getByRole('button', { name: 'Person 2 entfernen' }))

		expect(screen.queryByRole('spinbutton', { name: ageName(3) })).toBeNull()
		expect(ageInput(1).value).toBe('16')
		expect(ageInput(2).value).toBe('24')
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Person 2 entfernen' }))
	})

	it('keeps focus on a remove button after removing a middle traveller (chips)', async () => {
		const user = userEvent.setup()
		render(<Harness layout="compact" />)
		expect(screen.getAllByRole('group', { name: /^Person \d$/ })).toHaveLength(3)

		await user.click(screen.getByRole('button', { name: 'Person 2 entfernen' }))

		expect(screen.getAllByRole('group', { name: /^Person \d$/ })).toHaveLength(2)
		expect(screen.getByText('16 Jahre')).toBeTruthy()
		expect(screen.getByText('24 Jahre')).toBeTruthy()
		expect(screen.queryByText('20 Jahre')).toBeNull()
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Person 2 entfernen' }))
	})
})
