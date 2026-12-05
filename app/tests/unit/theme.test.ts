import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyTheme, readPreference, resolveTheme, savePreference, THEME_KEY } from '../../src/lib/theme.js'

const setStatusBarStyle = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const setNativeTheme = vi.hoisted(() => vi.fn(() => Promise.resolve()))

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
	registerPlugin: () => ({ setTheme: setNativeTheme }),
	SystemBars: { setStyle: setStatusBarStyle },
	SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
}))

const setSystemDark = (dark: boolean) => {
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: dark && query.includes('dark'),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	}))
}

describe('theme preference', () => {
	beforeEach(() => {
		localStorage.clear()
		document.documentElement.removeAttribute('data-theme')
		setStatusBarStyle.mockClear()
		setNativeTheme.mockClear()
		setSystemDark(false)
	})

	it('defaults to following the device', () => {
		expect(readPreference()).toBe('system')
	})

	it('round-trips a stored choice', () => {
		savePreference('dark')
		expect(readPreference()).toBe('dark')
	})

	it('ignores a corrupted stored value', () => {
		localStorage.setItem(THEME_KEY, 'chartreuse')
		expect(readPreference()).toBe('system')
	})

	it('follows the device when set to system', () => {
		setSystemDark(true)
		expect(resolveTheme('system')).toBe('dark')
		setSystemDark(false)
		expect(resolveTheme('system')).toBe('light')
	})

	it('overrides the device in BOTH directions', () => {
		// A media query alone can only ever add dark. An explicit light choice on a
		// dark phone is the case that proves the toggle actually works.
		setSystemDark(true)
		expect(resolveTheme('light')).toBe('light')
		setSystemDark(false)
		expect(resolveTheme('dark')).toBe('dark')
	})

	it('writes the resolved theme to the document root', () => {
		setSystemDark(true)
		expect(applyTheme('system')).toBe('dark')
		expect(document.documentElement.dataset.theme).toBe('dark')

		expect(applyTheme('light')).toBe('light')
		expect(document.documentElement.dataset.theme).toBe('light')
	})

	it('keeps the mobile chrome colour in step', () => {
		const meta = document.createElement('meta')
		meta.setAttribute('name', 'theme-color')
		document.head.append(meta)

		// Both values are the theme's own --surface, because the band under the
		// system chrome is the masthead. The dark one used to be #10151d, which
		// was no token in the palette at all - the chrome was a colour nobody
		// had chosen.
		applyTheme('dark')
		expect(meta.getAttribute('content')).toBe('#171c24')
		applyTheme('light')
		expect(meta.getAttribute('content')).toBe('#ffffff')
		meta.remove()
	})

	it('keeps installed system-bar icons readable', () => {
		applyTheme('dark')
		expect(setStatusBarStyle).toHaveBeenLastCalledWith({ style: 'DARK' })

		applyTheme('light')
		expect(setStatusBarStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' })
	})

	it('keeps Android window chrome in the chosen theme', () => {
		applyTheme('dark')
		expect(setNativeTheme).toHaveBeenLastCalledWith({ theme: 'dark' })

		applyTheme('light')
		expect(setNativeTheme).toHaveBeenLastCalledWith({ theme: 'light' })
	})
})
