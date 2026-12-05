import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
	platform: 'ios',
	status: vi.fn(),
	open: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => native.platform !== 'web',
		getPlatform: () => native.platform,
	},
	registerPlugin: vi.fn(() => ({
		status: native.status,
		openSettings: native.open,
	})),
}))

import {
	backgroundPlatform,
	getBackgroundStatus,
	openBackgroundSettings,
} from '../../src/lib/background-settings.js'

describe('native background settings bridge', () => {
	beforeEach(() => {
		native.platform = 'ios'
		native.status.mockReset()
		native.open.mockReset()
	})

	it.each(['ios', 'android'])('reads and opens the system settings on %s', async platform => {
		native.platform = platform
		native.status.mockResolvedValue({ state: 'available', powerSaveMode: false })
		native.open.mockResolvedValue(undefined)

		expect(backgroundPlatform()).toBe(platform)
		await expect(getBackgroundStatus()).resolves.toEqual({
			platform,
			state: 'available',
			powerSaveMode: false,
		})
		await expect(openBackgroundSettings()).resolves.toBe(true)
		expect(native.open).toHaveBeenCalledOnce()
	})

	it('stays usable when an older native bundle has no bridge', async () => {
		native.status.mockRejectedValue(new Error('not implemented'))
		native.open.mockRejectedValue(new Error('not implemented'))

		await expect(getBackgroundStatus()).resolves.toEqual({
			platform: 'ios',
			state: 'unknown',
			powerSaveMode: false,
		})
		await expect(openBackgroundSettings()).resolves.toBe(false)
	})

	it('does not call the native plugin in a browser', async () => {
		native.platform = 'web'

		expect(backgroundPlatform()).toBe('unsupported')
		await expect(getBackgroundStatus()).resolves.toEqual({
			platform: 'unsupported',
			state: 'unsupported',
			powerSaveMode: false,
		})
		await expect(openBackgroundSettings()).resolves.toBe(false)
		expect(native.status).not.toHaveBeenCalled()
		expect(native.open).not.toHaveBeenCalled()
	})
})
