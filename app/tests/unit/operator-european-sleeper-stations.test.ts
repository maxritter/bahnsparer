import { describe, expect, it } from 'vitest'
import {
	europeanSleeperPairRunsOn,
	resolveEuropeanSleeperOperatorStation,
} from '../../src/lib/operator-european-sleeper-stations.js'
import type { Station } from '../../src/lib/types.js'

const station = (extId: string, name: string): Station => ({ id: extId, extId, name })

describe('European Sleeper generated operator network', () => {
	it('resolves exact DB station identities without accepting a same-city detour', () => {
		expect(resolveEuropeanSleeperOperatorStation(station('8011160', 'Berlin Hbf')))
			.toMatchObject({ providerId: '8010100', searchId: '8010100', actualIds: ['8010100'] })
		expect(resolveEuropeanSleeperOperatorStation(station('8011102', 'Berlin Gesundbrunnen')))
			.toBeNull()
		expect(resolveEuropeanSleeperOperatorStation(station('8011160', 'Berlin Gesundbrunnen')))
			.toBeNull()
	})

	it('covers exact Germany-relevant pairs on the official dated route order', () => {
		expect(europeanSleeperPairRunsOn('8010100', '5457076', '2026-09-18')).toBe(true)
		expect(europeanSleeperPairRunsOn('8020401', '8700015', '2026-09-18')).toBe(true)
		expect(europeanSleeperPairRunsOn('8052101', '8300112', '2026-09-08')).toBe(false)
		expect(europeanSleeperPairRunsOn('8052101', '8300112', '2026-09-09')).toBe(true)
		expect(resolveEuropeanSleeperOperatorStation(station('8502113', 'Aarau'))?.providerId).toBe('8500375')
		expect(resolveEuropeanSleeperOperatorStation(station('8800016', 'Verviers Central'))?.providerId).toBe('8800440')
		expect(resolveEuropeanSleeperOperatorStation(station('8700176', 'St-Quentin(Aisne)'))?.providerId).toBe('8700433')
		expect(europeanSleeperPairRunsOn('8050500', '8500375', '2027-01-14')).toBe(true)
		expect(europeanSleeperPairRunsOn('8010100', '8700433', '2026-12-12')).toBe(false)
		expect(europeanSleeperPairRunsOn('8010100', '8700433', '2026-12-13')).toBe(true)
	})

	it('does not invent foreign-only, cross-route or mapped-station pairs', () => {
		expect(europeanSleeperPairRunsOn('8800104', '5457076', '2026-09-18')).toBe(false)
		expect(europeanSleeperPairRunsOn('8700015', '5457076', '2026-09-18')).toBe(false)
		expect(europeanSleeperPairRunsOn('8052101', '8500200', '2026-09-18')).toBe(false)
		expect(europeanSleeperPairRunsOn('8052101', '8400526', '2026-12-13')).toBe(false)
	})
})
