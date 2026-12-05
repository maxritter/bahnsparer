import { describe, expect, it } from 'vitest'
import { uaVersion } from '../../src/lib/app-version.js'

describe('uaVersion', () => {
	it('reads the desktop version from the Electron user agent', () => {
		expect(uaVersion(
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
			+ 'Bahnsparer/1.20.2 Chrome/150.0.7871.224 Electron/43.4.0 Safari/537.36',
		)).toBe('1.20.2')
	})

	it('returns null for an ordinary browser', () => {
		expect(uaVersion('Mozilla/5.0 Chrome/150.0.7871.224 Safari/537.36')).toBeNull()
		expect(uaVersion('')).toBeNull()
	})
})
