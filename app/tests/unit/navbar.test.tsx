import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NavBar } from '../../src/components/NavBar.js'

describe('NavBar', () => {
	it('badges Fahrten the same way it badges Preise', () => {
		render(
			<NavBar
				tab="search"
				watchCount={2}
				journeyCount={3}
				onChange={vi.fn()}
			/>,
		)
		expect(screen.getByRole('tab', { name: 'Preise, 2' })).toBeTruthy()
		expect(screen.getByRole('tab', { name: 'Fahrten, 3' })).toBeTruthy()
		expect(screen.getByRole('tab', { name: 'Suche' })).toBeTruthy()
	})

	it('leaves the active onboarding dialog as the only accessible surface', () => {
		const view = render(
			<NavBar
				tab="search"
				watchCount={0}
				journeyCount={0}
				accessibilityHidden
				onChange={vi.fn()}
			/>,
		)
		const nav = view.container.querySelector('nav')
		expect(nav?.getAttribute('aria-hidden')).toBe('true')
		expect(nav?.hasAttribute('inert')).toBe(true)
	})
})
