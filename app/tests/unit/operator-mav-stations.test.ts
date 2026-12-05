import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
	MAV_HOME_COUNTRY, mavOperatorRouteServed, mavStationNetworkSize,
	resolveMavOperatorStation,
} from '../../src/lib/operator-mav-stations.js'
import { dbStationIdentity } from '../../src/lib/provider-network.js'
import type { Station } from '../../src/lib/types.js'

const station = (extId: string, name: string, uic: string): Station =>
	({ id: `A=1@O=${name}@L=${extId}@`, extId, name, uic })

const identity = (extId: string, name: string, uic: string) =>
	dbStationIdentity(station(extId, name, uic))

// Every code below is what DB itself writes on that station and what MAV's own
// station list calls it - checked against both on 2026-09-02.
const FRANKFURT = identity('8000105', 'Frankfurt(Main)Hbf', '008011068')
const MUNICH = identity('8000261', 'M\u00fcnchen Hbf', '008020347')
const VIENNA = identity('8103000', 'Wien Hbf', '008101003')
const SALZBURG = identity('8100002', 'Salzburg Hbf', '008101114')
const BUDAPEST = identity('5500003', 'Budapest-Keleti', '005510017')
const BERLIN = identity('8011160', 'Berlin Hbf', '008065969')

describe('M\u00c1V stations', () => {
	it('is refreshed by the standard operator station command', () => {
		const source = readFileSync(join(process.cwd(), 'scripts', 'fetch-operator-stations.mjs'), 'utf8')
		expect(source).toContain("import { refreshMav } from './stations/mav.mjs'")
		expect(source).toMatch(/refreshMav\(\)/)
	})

	it.each([
		['Frankfurt(Main)Hbf', FRANKFURT, '008011068'],
		['M\u00fcnchen Hbf', MUNICH, '008020347'],
		['Wien Hbf', VIENNA, '008101003'],
		['Budapest-Keleti', BUDAPEST, '005510017'],
	])('reads %s straight from the code DB puts on it', (name, one, code) => {
		expect(resolveMavOperatorStation(one)).toEqual({ code, name })
	})

	it('accepts an identity that already carries the M\u00c1V code', () => {
		expect(resolveMavOperatorStation({
			identifiers: ['mav:008101003'], displayName: 'Wien Hbf',
		})).toEqual({ code: '008101003', name: 'Wien Hbf' })
	})

	it('serves the whole network M\u00c1V sells from, not a shortlist', () => {
		// The hand-typed asset this replaced held eight stations.
		expect(mavStationNetworkSize()).toBeGreaterThan(3000)
	})

	it('refuses a station M\u00c1V does not sell from', () => {
		// Stockholm C is a real DB station with a real code, and MAV's own list
		// does not contain it - Sweden is not their product.
		expect(resolveMavOperatorStation(identity('7400002', 'Stockholm Central', '007403751')))
			.toBeNull()
		expect(resolveMavOperatorStation(identity('8000123', 'Nirgendwo', '008012345'))).toBeNull()
	})

	it('refuses a station DB gave no international code for', () => {
		expect(resolveMavOperatorStation({
			identifiers: ['eva:8000261', 'db:8000261'], displayName: 'M\u00fcnchen Hbf',
		})).toBeNull()
	})

	it('sells every journey that touches Hungary, in both directions', () => {
		const budapest = resolveMavOperatorStation(BUDAPEST)!
		for (const one of [MUNICH, VIENNA, FRANKFURT, BERLIN, SALZBURG]) {
			const other = resolveMavOperatorStation(one)!
			expect(mavOperatorRouteServed(other, budapest)).toBe(true)
			expect(mavOperatorRouteServed(budapest, other)).toBe(true)
		}
	})

	it('is not asked about a journey that never enters Hungary', () => {
		const munich = resolveMavOperatorStation(MUNICH)!
		const vienna = resolveMavOperatorStation(VIENNA)!
		expect(mavOperatorRouteServed(munich, vienna)).toBe(false)
		expect(mavOperatorRouteServed(munich, munich)).toBe(false)
		expect(MAV_HOME_COUNTRY).toBe('HU')
	})
})
