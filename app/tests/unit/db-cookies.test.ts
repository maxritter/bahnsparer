import { afterEach, describe, expect, it, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
import { clearDbCookies, createBlockRecovery } from '../../src/lib/db-cookies.js'

describe('createBlockRecovery', () => {
	it('clears once and reports it, so the request earns a retry', async () => {
		let cleared = 0
		const recover = createBlockRecovery(async () => { cleared++; return true })

		expect(await recover()).toBe(true)
		expect(cleared).toBe(1)
	})

	it('refuses a second session recovery, so a blocked search cannot double its requests', async () => {
		let cleared = 0
		const recover = createBlockRecovery(async () => { cleared++; return true })

		await recover()
		expect(await recover()).toBe(false)
		expect(await recover()).toBe(false)
		expect(cleared).toBe(1)
	})

	it('shares one clear between the requests already in flight', async () => {
		// The real case: eight pooled requests all come back blocked at once.
		let cleared = 0
		let release = (): void => {}
		const gate = new Promise<void>(resolve => { release = resolve })
		const recover = createBlockRecovery(async () => { cleared++; await gate; return true })

		const inFlight = Array.from({ length: 8 }, () => recover())
		release()
		const results = await Promise.all(inFlight)

		expect(cleared).toBe(1)
		expect(results).toEqual(Array.from({ length: 8 }, () => true))
		// And the next one, which arrived after the recovery settled, gets nothing.
		expect(await recover()).toBe(false)
	})

	it('reports false when the jar cannot be cleared, so the block error stays the one raised', async () => {
		const recover = createBlockRecovery(async () => { throw new Error('no cookie plugin here') })

		await expect(recover()).resolves.toBe(false)
	})

	it('reports false when the runtime has no jar to clear', async () => {
		const recover = createBlockRecovery(async () => false)

		expect(await recover()).toBe(false)
	})
})

describe('clearDbCookies', () => {
	afterEach(() => {
		delete window.bahnsparerDesktop
		vi.restoreAllMocks()
	})

	it('clears through the Electron bridge when the desktop app provides one', async () => {
		const clearCookies = vi.fn().mockResolvedValue(undefined)
		window.bahnsparerDesktop = { request: vi.fn(), clearCookies }

		await expect(clearDbCookies()).resolves.toBe(true)
		expect(clearCookies).toHaveBeenCalledOnce()
	})

	it('clears both WebView cookies and the Cronet session on Android', async () => {
		vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
		vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
		const clearNativeCookies = vi.fn().mockResolvedValue(undefined)
		const resetAndroidSession = vi.fn().mockResolvedValue(true)

		await expect(clearDbCookies({ clearNativeCookies, resetAndroidSession })).resolves.toBe(true)
		expect(clearNativeCookies).toHaveBeenCalledOnce()
		expect(resetAndroidSession).toHaveBeenCalledOnce()
	})

	it('clears only Capacitor cookies on iOS without calling the Android Cronet reset', async () => {
		vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
		vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios')
		const clearNativeCookies = vi.fn().mockResolvedValue(undefined)
		const resetAndroidSession = vi.fn().mockResolvedValue(false)

		await expect(clearDbCookies({ clearNativeCookies, resetAndroidSession })).resolves.toBe(true)
		expect(clearNativeCookies).toHaveBeenCalledOnce()
		expect(resetAndroidSession).not.toHaveBeenCalled()
	})

	it('reports nothing cleared in a plain browser, which owns no native jar', async () => {
		await expect(clearDbCookies()).resolves.toBe(false)
	})

	it('reports nothing cleared on a desktop build too old to expose the reset', async () => {
		window.bahnsparerDesktop = { request: vi.fn() }

		await expect(clearDbCookies()).resolves.toBe(false)
	})
})
