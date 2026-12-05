import { describe, expect, it, vi } from 'vitest'
import { verifyInstalledApkSha256 } from '../../scripts/android-local.mjs'

describe('installed Android artifact verification', () => {
	it('retries a transient adb byte mismatch but still requires the exact APK hash', () => {
		const readSha256 = vi.fn()
			.mockReturnValueOnce('transient-read')
			.mockReturnValueOnce('expected-hash')

		expect(verifyInstalledApkSha256({
			expectedSha256: 'expected-hash',
			readSha256,
		})).toBe('expected-hash')
		expect(readSha256).toHaveBeenCalledTimes(2)
	})

	it('retries when the USB device disappears during the first installed-byte read', () => {
		const readSha256 = vi.fn()
			.mockImplementationOnce(() => {
				throw new Error('device not found')
			})
			.mockReturnValueOnce('expected-hash')
		const waitBeforeRetry = vi.fn()

		expect(verifyInstalledApkSha256({
			expectedSha256: 'expected-hash',
			readSha256,
			waitBeforeRetry,
		})).toBe('expected-hash')
		expect(waitBeforeRetry).toHaveBeenCalledTimes(1)
	})

	it('fails closed after three different installed reads', () => {
		const readSha256 = vi.fn()
			.mockReturnValueOnce('first')
			.mockReturnValueOnce('second')
			.mockReturnValueOnce('third')

		expect(() => verifyInstalledApkSha256({
			expectedSha256: 'expected-hash',
			readSha256,
		})).toThrow('observed first, second, third')
	})
})
