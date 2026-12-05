import { describe, expect, it } from 'vitest'
import { normalizeDistribution } from '../../src/lib/app-distribution.js'

describe('normalizeDistribution', () => {
	it('keeps the known native update channels', () => {
		for (const value of ['android-apk', 'android-play', 'ios-appstore', 'ios-testflight']) {
			expect(normalizeDistribution(value), value).toBe(value)
		}
	})

	it('fails closed to the generic update destination', () => {
		for (const value of [null, undefined, '', 'apk', 'play', 'web', 7]) {
			expect(normalizeDistribution(value), String(value)).toBe('unknown')
		}
	})
})
