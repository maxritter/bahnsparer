import { describe, expect, it } from 'vitest'
import type { CdSellerRoute, CdSellerStation } from '../../src/lib/seller-cd-types.js'
import { cdConfirmedRoute } from '../../src/lib/seller-cd-stations.js'

const station = (name: string, stationKeys: number[] = []): CdSellerStation => ({
	searchListId: 100003,
	searchName: name,
	stationKeys,
	stationNames: [name],
	identity: { identifiers: [`cd:${name}`], displayName: name },
})

const leg = (from: [number, string], to: [number, string]) => ({
	iStationKey1: from[0], sStationName1: from[1], iStationKey2: to[0], sStationName2: to[1],
})

const BERLIN_TIEF: [number, string] = [8098160, 'Berlin Hbf (tief)']
const DRESDEN: [number, string] = [8010085, 'Dresden Hbf']
const PRAHA: [number, string] = [5457076, 'Praha hl.n.']

const route = (trusted: boolean, stations: CdSellerStation[] = []): CdSellerRoute => ({
	origin: station('Berlin Hbf'),
	destination: station('Praha hl.n.'),
	stations,
	...(trusted ? { trustReturnedStations: true } : {}),
})

describe('CD confirmed route', () => {
	it('pins the keys CD returned for both ends of a trusted direct train', () => {
		const confirmed = cdConfirmedRoute(route(true), { aoTrains: [leg(BERLIN_TIEF, PRAHA)] })
		expect(confirmed.origin).toMatchObject({
			stationKeys: [8098160],
			stationNames: ['Berlin Hbf', 'Berlin Hbf (tief)'],
		})
		expect(confirmed.destination).toMatchObject({ stationKeys: [5457076], stationNames: ['Praha hl.n.'] })
	})

	it('pins only names that match when the route does not trust CD', () => {
		const confirmed = cdConfirmedRoute(route(false), { aoTrains: [leg(BERLIN_TIEF, PRAHA)] })
		expect(confirmed.origin.stationKeys).toEqual([])
		expect(confirmed.destination.stationKeys).toEqual([5457076])
	})

	it('trusts no returned end when the connection has a change', () => {
		const confirmed = cdConfirmedRoute(route(true, [station('Dresden Hbf')]), {
			aoTrains: [leg(BERLIN_TIEF, DRESDEN), leg(DRESDEN, PRAHA)],
		})
		expect(confirmed.origin.stationKeys).toEqual([])
		expect(confirmed.stations[0]?.stationKeys).toEqual([8010085])
		expect(confirmed.destination.stationKeys).toEqual([5457076])
	})

	it('keeps a key that was already pinned and ignores an end CD left without a key', () => {
		const pinned = { ...route(true), origin: station('Berlin Hbf', [8011160]) }
		const confirmed = cdConfirmedRoute(pinned, {
			aoTrains: [{ ...leg(BERLIN_TIEF, PRAHA), iStationKey2: null, sStationName2: 'Praha-Smichov' }],
		})
		expect(confirmed.origin.stationKeys).toEqual([8011160])
		expect(confirmed.destination.stationKeys).toEqual([])
	})

	it('pins nothing when CD returned no train list', () => {
		const confirmed = cdConfirmedRoute(route(true), {})
		expect([confirmed.origin.stationKeys, confirmed.destination.stationKeys]).toEqual([[], []])
	})
})
