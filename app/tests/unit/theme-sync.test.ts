import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
	platform: 'web',
	systemTheme: 'light' as 'light' | 'dark',
	setTheme: vi.fn(async () => undefined),
	getSystemTheme: vi.fn(async () => ({ theme: native.systemTheme })),
	addListener: vi.fn(async (_event: string, listener: () => void) => {
		native.listener = listener
		return { remove: native.removeListener }
	}),
	listener: null as (() => void) | null,
	removeListener: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => native.platform !== 'web',
		getPlatform: () => native.platform,
	},
	registerPlugin: () => ({
		setTheme: native.setTheme,
		getSystemTheme: native.getSystemTheme,
		addListener: native.addListener,
	}),
	SystemBars: { setStyle: vi.fn(async () => undefined) },
	SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
}))

interface MediaController {
	dark: boolean
	emit: () => void
}

const media: MediaController = {
	dark: false,
	emit: () => undefined,
}

beforeEach(() => {
	vi.resetModules()
	localStorage.clear()
	document.documentElement.removeAttribute('data-theme')
	native.platform = 'web'
	native.systemTheme = 'light'
	native.listener = null
	native.setTheme.mockClear()
	native.getSystemTheme.mockClear()
	native.addListener.mockClear()
	native.removeListener.mockClear()
	media.dark = false

	const listeners = new Set<() => void>()
	media.emit = () => { for (const listener of listeners) listener() }
	vi.stubGlobal('matchMedia', () => ({
		get matches () { return media.dark },
		addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
	}))
})

describe('app-wide system theme sync', () => {
	it('follows media-query changes while the preference is system', async () => {
		const { startThemeSync } = await import('../../src/lib/theme.js')

		startThemeSync()
		expect(document.documentElement.dataset.theme).toBe('light')

		media.dark = true
		media.emit()

		await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
	})

	it('uses Android native theme changes instead of the frozen WebView query', async () => {
		native.platform = 'android'
		native.systemTheme = 'dark'
		media.dark = false
		const { startThemeSync } = await import('../../src/lib/theme.js')

		startThemeSync()

		await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
		expect(native.setTheme).toHaveBeenCalledWith({ theme: 'system' })
		expect(native.addListener).toHaveBeenCalledWith('systemThemeChanged', expect.any(Function))

		native.systemTheme = 'light'
		native.listener?.()

		await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
	})

	it('stops following the system after an explicit choice', async () => {
		const { choosePreference, startThemeSync } = await import('../../src/lib/theme.js')

		startThemeSync()
		choosePreference('light')
		media.dark = true
		media.emit()

		await Promise.resolve()
		expect(document.documentElement.dataset.theme).toBe('light')
	})
})
