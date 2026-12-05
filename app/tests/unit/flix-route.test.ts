import { describe, expect, it } from 'vitest'
import { distanceKm, nameTokens, resolveCorridor, resolveFlixCity } from '../../src/lib/flix-route.js'
import type { Station } from '../../src/lib/types.js'

/**
 * Coordinates are the real ones DB returns for these stations, so the gate is
 * exercised against the same numbers it will see in the app.
 */
const station = (name: string, lat: number, lon: number): Station =>
	({ id: `id-${name}`, extId: '', name, lat, lon })

const BERLIN_HBF = station('Berlin Hbf', 52.525589, 13.369549)
const MUENCHEN_HBF = station('München Hbf', 48.140229, 11.558339)

describe('nameTokens', () => {
	it('drops the station qualifiers that are not part of the town name', () => {
		expect(nameTokens('Berlin Hbf')).toEqual(['berlin'])
		expect(nameTokens('Frankfurt (Main) Hbf')).toEqual(['frankfurt'])
		expect(nameTokens('Ludwigshafen (Rhein) Mitte')).toEqual(['ludwigshafen'])
	})

	it('folds umlauts so a DB name and a Flix name compare equal', () => {
		expect(nameTokens('Köln Hbf')).toEqual(nameTokens('Koeln'))
		expect(nameTokens('München Hbf')).toEqual(['muenchen'])
	})

	it('ignores fragments too short to be evidence', () => {
		expect(nameTokens('Bad Tölz')).toEqual(['bad', 'toelz'])
		expect(nameTokens('Ulm Hbf')).toEqual(['ulm'])
	})
})

describe('distanceKm', () => {
	it('measures a known separation', () => {
		// Berlin Hbf to Muenchen Hbf is about 504 km great-circle.
		const km = distanceKm(52.525589, 13.369549, 48.140229, 11.558339)
		expect(km).toBeGreaterThan(495)
		expect(km).toBeLessThan(515)
	})

	it('is zero for the same point', () => {
		expect(distanceKm(52.5, 13.4, 52.5, 13.4)).toBe(0)
	})
})

describe('resolveFlixCity', () => {
	it('resolves a served station to its own city', () => {
		const city = resolveFlixCity(BERLIN_HBF)
		expect(city?.name).toBe('Berlin')
	})

	it('returns null where Flix sells no train, which is the common case', () => {
		// Measured: Muenchen carries has_train_station false, so it is absent
		// from the shipped list entirely.
		expect(resolveFlixCity(MUENCHEN_HBF)).toBeNull()
	})

	it('does not fall back to a neighbouring town', () => {
		// Bad Toelz has no Flix train city; the nearest candidate measured 271 km
		// away. Matching it would price a train from the wrong end of Bavaria.
		expect(resolveFlixCity(station('Bad Tölz', 47.760, 11.556))).toBeNull()
	})

	it('needs coordinates, and says so by returning null', () => {
		expect(resolveFlixCity({ id: 'x', extId: '', name: 'Berlin Hbf' })).toBeNull()
	})

	it('rejects a near city whose name shares nothing, however close', () => {
		// A fictional station sitting on Berlin's coordinates but belonging to
		// somewhere else must not inherit Berlin's FlixTrain service.
		const impostor = station('Kleinkleckersdorf', 52.525589, 13.369549)
		expect(resolveFlixCity(impostor)).toBeNull()
	})
})

describe('resolveCorridor', () => {
	it('resolves a corridor Flix serves at both ends', () => {
		const corridor = resolveCorridor(BERLIN_HBF, station('Hamburg Hbf', 53.552736, 10.006909))
		expect(corridor?.from.name).toBe('Berlin')
		expect(corridor?.to.name).toBe('Hamburg')
	})

	it('is null when either end is unserved, spending nothing to find out', () => {
		const outbound = resolveCorridor(BERLIN_HBF, MUENCHEN_HBF)
		const inbound = resolveCorridor(MUENCHEN_HBF, BERLIN_HBF)
		expect(outbound).toBeNull()
		expect(inbound).toBeNull()
	})

	it('is null when both stations land in the same Flix city', () => {
		const spandau = station('Berlin-Spandau', 52.534, 13.197)
		expect(resolveCorridor(BERLIN_HBF, spandau)).toBeNull()
	})
})
