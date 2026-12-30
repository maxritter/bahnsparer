import { describe, expect, it } from 'vitest'
import {
	resolveSnalltagetOperatorStation,
	snalltagetPairRunsOn,
} from '../../src/lib/operator-snalltaget-stations.js'
import type { Station } from '../../src/lib/types.js'

const station = (extId: string, name: string): Station => ({ id: extId, extId, name })

describe('Snalltåget generated operator network', () => {
	it('resolves exact DB stations to the official search and returned UIC identities', () => {
		expect(resolveSnalltagetOperatorStation(station('8011160', 'Berlin Hbf'))).toMatchObject({
			searchValue: 'Berlin', uicCode: '800010100', providerId: '800010100',
		})
		expect(resolveSnalltagetOperatorStation(station('8002549', 'Hamburg Hbf'))).toMatchObject({
			searchValue: 'Hamburg', uicCode: '800020400', providerId: '800020400',
		})
		expect(resolveSnalltagetOperatorStation(station('8011160', 'Berlin Gesundbrunnen')))
			.toBeNull()
	})

	it('covers official night-train pairs with a German endpoint', () => {
		expect(snalltagetPairRunsOn('800001305', '740000003', '2026-09-20')).toBe(true)
		expect(snalltagetPairRunsOn('800010100', '860000783', '2026-09-18')).toBe(true)
		expect(snalltagetPairRunsOn('800020400', '740000001', '2026-09-18')).toBe(true)
		expect(snalltagetPairRunsOn('740000001', '800010100', '2026-09-18')).toBe(true)
		expect(resolveSnalltagetOperatorStation(station('7496001', 'S\u00f6dert\u00e4lje Syd'))?.providerId).toBe('740000055')
		expect(resolveSnalltagetOperatorStation(station('8000271', 'Neum\u00fcnster'))?.providerId).toBe('800024643')
		expect(snalltagetPairRunsOn('800024643', '740000055', '2026-09-18')).toBe(true)
	})

	it('does not turn the route order into foreign-only or off-network coverage', () => {
		expect(snalltagetPairRunsOn('740000003', '740000001', '2026-09-18')).toBe(false)
		expect(snalltagetPairRunsOn('800010100', '760000100', '2026-09-18')).toBe(false)
		expect(snalltagetPairRunsOn('800010100', '740000001', '2026-03-26')).toBe(false)
	})
})
