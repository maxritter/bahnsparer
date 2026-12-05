import { beforeEach, describe, expect, it, vi } from 'vitest'

const render = vi.hoisted(() => vi.fn())
const startThemeSync = vi.hoisted(() => vi.fn())

vi.mock('react-dom/client', () => ({
	createRoot: () => ({ render }),
}))

vi.mock('../../src/App.js', () => ({ App: () => null }))

vi.mock('../../src/lib/theme.js', () => ({ startThemeSync }))

describe('app bootstrap', () => {
	beforeEach(() => {
		document.body.innerHTML = '<div id="root"></div>'
		startThemeSync.mockClear()
		render.mockClear()
	})

	/*
	 * Start-up owns the theme, not a screen.
	 *
	 * It used to be ThemeToggle, which only mounts on Profil - so the app
	 * followed the device only while that one screen was open, and everywhere
	 * else a switch to dark mode did nothing until the traveller set it by hand.
	 */
	it('starts theme handling before rendering any tab', async () => {
		await import('../../src/main.js')

		expect(startThemeSync).toHaveBeenCalledOnce()
		expect(render).toHaveBeenCalledOnce()
		expect(startThemeSync.mock.invocationCallOrder[0])
			.toBeLessThan(render.mock.invocationCallOrder[0])
	})
})
