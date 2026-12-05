import { describe, expect, it, vi } from 'vitest'
import { openNativeBookingUrl } from '../../src/components/ExternalBookingAction.js'

const href = 'https://www.bahn.de/buchung/fahrplan/suche#sts=true'

describe('native external booking hand-off', () => {
	it('lets the Android system resolver open an installed app link', async () => {
		const launcher = { openUrl: vi.fn(async () => ({ completed: true })) }
		const browser = { open: vi.fn(async () => undefined) }
		expect(await openNativeBookingUrl(href, 'android', launcher, browser)).toBe(true)
		expect(launcher.openUrl).toHaveBeenCalledWith({ url: href })
		expect(browser.open).not.toHaveBeenCalled()
	})

	it('falls back to the browser when Android has no resolver result', async () => {
		const launcher = { openUrl: vi.fn(async () => ({ completed: false })) }
		const browser = { open: vi.fn(async () => undefined) }
		expect(await openNativeBookingUrl(href, 'android', launcher, browser)).toBe(true)
		expect(browser.open).toHaveBeenCalledWith({ url: href })
	})

	it('uses the system browser directly on iOS', async () => {
		const launcher = { openUrl: vi.fn(async () => ({ completed: true })) }
		const browser = { open: vi.fn(async () => undefined) }
		expect(await openNativeBookingUrl(href, 'ios', launcher, browser)).toBe(true)
		expect(launcher.openUrl).not.toHaveBeenCalled()
		expect(browser.open).toHaveBeenCalledWith({ url: href })
	})

	it('fails closed for unsafe or wholly unavailable hand-offs', async () => {
		const launcher = { openUrl: vi.fn(async () => { throw new Error('missing') }) }
		const browser = { open: vi.fn(async () => { throw new Error('missing') }) }
		expect(await openNativeBookingUrl(href, 'android', launcher, browser)).toBe(false)
		expect(await openNativeBookingUrl('javascript:alert(1)', 'android', launcher, browser)).toBe(false)
	})
})
