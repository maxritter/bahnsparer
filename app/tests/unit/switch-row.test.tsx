import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SwitchRow } from '../../src/components/SearchOptionsParts.js'

/** The text of the elements an aria-describedby list points to: the switch's description. */
const describedText = (element: HTMLElement): string =>
	(element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
		.map(id => document.getElementById(id)?.textContent ?? '').join(' ')

describe('SwitchRow', () => {
	it('names the switch by its label and describes it by the visible reason', () => {
		render(
			<SwitchRow
				checked={false}
				onChange={vi.fn()}
				label="1. Klasse im Vergleich zeigen"
				caption="zeigt den 1.-Klasse-Preis in der Liste"
			/>,
		)
		const toggle = screen.getByRole('checkbox', { name: '1. Klasse im Vergleich zeigen' })
		expect(describedText(toggle)).toBe('zeigt den 1.-Klasse-Preis in der Liste')
		expect(toggle.hasAttribute('aria-description')).toBe(false)
	})

	it('has no description without a reason', () => {
		render(<SwitchRow checked onChange={vi.fn()} label="Fahrrad mitnehmen" />)
		const toggle = screen.getByRole('checkbox', { name: 'Fahrrad mitnehmen' })
		expect(toggle.hasAttribute('aria-describedby')).toBe(false)
	})
})
