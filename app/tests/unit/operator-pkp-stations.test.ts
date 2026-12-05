import { describe, expect, it } from 'vitest'
import {
	pkpOperatorRouteServed, resolvePkpOperatorRequestStation,
	resolvePkpOperatorReturnedStation,
} from '../../src/lib/operator-pkp-stations.js'
import { dbStationIdentity } from '../../src/lib/provider-network.js'
import type { Station } from '../../src/lib/types.js'

const station = (extId: string, name: string): Station =>
	({ id: `A=1@O=${name}@L=${extId}@`, extId, name })

const identity = (extId: string, name: string) => dbStationIdentity(station(extId, name))

describe('PKP Intercity stations', () => {
	it.each([
		['8011102', 'Berlin Gesundbrunnen'],
		['8010113', 'Frankfurt(Oder)'],
		['5100081', 'Poznan Glowny'],
		['5100065', 'Warszawa Centralna'],
		// None of these four were in the shipped list; PKP speaks the same
		// numbering for all of them.
		['8011160', 'Berlin Hbf'],
		['5100028', 'Krakow Glowny'],
		['5100285', 'Gdansk Glowny'],
		['8000105', 'Frankfurt(Main)Hbf'],
	])('reads %s straight from the DB station id', (extId, name) => {
		expect(resolvePkpOperatorRequestStation(identity(extId, name)))
			.toEqual({ uicCode: Number(extId), name })
	})

	it('refuses an identity that names no station id', () => {
		expect(resolvePkpOperatorRequestStation({ identifiers: [], displayName: 'X' })).toBeNull()
		expect(resolvePkpOperatorRequestStation({
			identifiers: ['eva:99'], displayName: 'X',
		})).toBeNull()
	})

	it('keeps a Polish stop PKP numbers its own way as PKP’s own station', () => {
		// Measured: Warszawa Centralna comes back as 242 and Poznan Glowny as 159.
		expect(resolvePkpOperatorReturnedStation(242)).toEqual({ identifiers: ['pkp:242'] })
		expect(resolvePkpOperatorReturnedStation(159)).toEqual({ identifiers: ['pkp:159'] })
	})

	it('names a stop DB also knows by its DB station id', () => {
		expect(resolvePkpOperatorReturnedStation(8011102)).toEqual({
			identifiers: ['eva:8011102', 'db:8011102', 'pkp:8011102'],
		})
	})

	it('refuses a code that is not a station at all', () => {
		expect(resolvePkpOperatorReturnedStation(0)).toBeNull()
		expect(resolvePkpOperatorReturnedStation(-3)).toBeNull()
	})

	it('sells every pair that touches Poland, in both directions', () => {
		const berlin = resolvePkpOperatorRequestStation(identity('8011160', 'Berlin Hbf'))!
		const gesundbrunnen = resolvePkpOperatorRequestStation(identity('8011102', 'Berlin Gesundbrunnen'))!
		const warsaw = resolvePkpOperatorRequestStation(identity('5100065', 'Warszawa Centralna'))!
		const krakow = resolvePkpOperatorRequestStation(identity('5100028', 'Krakow Glowny'))!

		for (const [from, to] of [[berlin, warsaw], [gesundbrunnen, krakow], [krakow, warsaw]]) {
			expect(pkpOperatorRouteServed(from!, to!)).toBe(true)
			expect(pkpOperatorRouteServed(to!, from!)).toBe(true)
		}
	})

	it('is not asked about a journey that never enters Poland', () => {
		const berlin = resolvePkpOperatorRequestStation(identity('8011160', 'Berlin Hbf'))!
		const frankfurt = resolvePkpOperatorRequestStation(identity('8000105', 'Frankfurt(Main)Hbf'))!
		expect(pkpOperatorRouteServed(berlin, frankfurt)).toBe(false)
		expect(pkpOperatorRouteServed(berlin, berlin)).toBe(false)
	})
})
