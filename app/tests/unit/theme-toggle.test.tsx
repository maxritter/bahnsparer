import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { choosePreference, THEME_KEY } from '../../src/lib/theme.js'
import { ThemeToggle } from '../../src/components/ThemeToggle.js'

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
	registerPlugin: () => ({
		setTheme: vi.fn(async () => undefined),
		getSystemTheme: vi.fn(async () => ({ theme: 'light' })),
		addListener: vi.fn(async () => ({ remove: vi.fn() })),
	}),
	SystemBars: { setStyle: vi.fn(async () => undefined) },
	SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
}))

const pressed = (group: HTMLElement): string[] =>
	within(group).getAllByRole('button').filter(button => button.getAttribute('aria-pressed') === 'true')
		.map(button => button.textContent ?? '')

describe('the design control', () => {
	beforeEach(() => {
		localStorage.clear()
		document.documentElement.removeAttribute('data-theme')
	})

	/*
	 * The way back to "System" is the point.
	 *
	 * With only hell and dunkel, the first tap turned a device-following app
	 * into a pinned one for good - which is exactly how the reported dark-mode
	 * bug became permanent for anyone who had already set it by hand.
	 */
	it('offers all three states the setting names, and the way back to the device', async () => {
		const user = userEvent.setup()
		render(<ThemeToggle />)

		const group = screen.getByRole('group', { name: 'Farbschema' })
		expect(pressed(group)).toEqual(['System'])

		await user.click(within(group).getByRole('button', { name: 'Hell' }))
		expect(pressed(group)).toEqual(['Hell'])
		expect(localStorage.getItem(THEME_KEY)).toBe('light')

		await user.click(within(group).getByRole('button', { name: 'Dunkel' }))
		expect(pressed(group)).toEqual(['Dunkel'])
		expect(localStorage.getItem(THEME_KEY)).toBe('dark')

		await user.click(within(group).getByRole('button', { name: 'System' }))
		expect(pressed(group)).toEqual(['System'])
		expect(localStorage.getItem(THEME_KEY)).toBe('system')
	})

	it('opens on the stored choice rather than on the device', () => {
		localStorage.setItem(THEME_KEY, 'dark')
		render(<ThemeToggle />)

		expect(pressed(screen.getByRole('group', { name: 'Farbschema' }))).toEqual(['Dunkel'])
	})

	it('follows preference changes made outside the mounted control', () => {
		render(<ThemeToggle />)
		act(() => choosePreference('dark'))
		expect(pressed(screen.getByRole('group', { name: 'Farbschema' }))).toEqual(['Dunkel'])
		act(() => choosePreference('system'))
		expect(pressed(screen.getByRole('group', { name: 'Farbschema' }))).toEqual(['System'])
	})

	it('applies the chosen theme to the document', async () => {
		const user = userEvent.setup()
		render(<ThemeToggle />)

		await user.click(screen.getByRole('button', { name: 'Hell' }))
		expect(document.documentElement.dataset.theme).toBe('light')

		await user.click(screen.getByRole('button', { name: 'Dunkel' }))
		expect(document.documentElement.dataset.theme).toBe('dark')
	})
})
