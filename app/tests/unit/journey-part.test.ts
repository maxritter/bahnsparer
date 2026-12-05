import { describe, expect, it } from 'vitest'
import { longDistancePart } from '../../src/lib/journey-part.js'
import type { Connection, Leg, Stopover } from '../../src/lib/types.js'

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 1000', product: 'ICE', category: 'ICE', number: '1000',
	from: 'München Hbf', to: 'Berlin Hbf', fromExtId: '8000261', toExtId: '8011160',
	fromUic: null, toUic: null,
	departure: '2026-09-20T10:04:00', arrival: '2026-09-20T14:02:00',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
	direction: null, amenities: [], occupancy: null, cancelled: false,
	...over,
})

const stop = (name: string, extId: string, x: number, y: number): Stopover => ({
	id: `A=1@O=${name}@X=${x}@Y=${y}@U=80@L=${extId}@`,
	extId,
	name,
	departure: '2026-09-20T10:04:00',
	arrival: '2026-09-20T09:58:00',
})

const connection = (legs: Leg[], stopovers: Stopover[] = []): Connection => ({
	departure: legs[0].departure,
	arrival: legs[legs.length - 1].arrival,
	durationMs: 0,
	changes: legs.filter(one => one.product !== 'WALK').length - 1,
	price: 59.9,
	legs,
	stopovers,
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
})

const regional = leg({
	line: 'RE 71', product: 'REGIONAL', category: 'RE', number: '71',
	from: 'Mindelheim', to: 'München Hbf', fromExtId: '8000244', toExtId: '8000261',
	departure: '2026-09-20T08:30:00', arrival: '2026-09-20T09:58:00',
})
const ice = leg()
const sBahn = leg({
	line: 'S 5', product: 'SBAHN', category: 'S', number: '5',
	from: 'Berlin Hbf', to: 'Berlin Westkreuz', fromExtId: '8011160', toExtId: '8089047',
	departure: '2026-09-20T14:15:00', arrival: '2026-09-20T14:30:00',
})

describe('the long-distance part of a connection', () => {
	it('is the ICE behind a regional feeder, with the feeder as access', () => {
		const part = longDistancePart(connection([regional, ice], [
			stop('München Hbf', '8000261', 11558339, 48140229),
		]))
		expect(part).not.toBeNull()
		expect(part!.legs.map(one => one.line)).toEqual(['ICE 1000'])
		expect(part!.access.map(one => one.line)).toEqual(['RE 71'])
		expect(part!.egress).toEqual([])
		expect(part!.departure).toBe('2026-09-20T10:04:00')
		expect(part!.arrival).toBe('2026-09-20T14:02:00')
	})

	it('reads the part ends as stations with the coordinates DB writes into the stop id', () => {
		const part = longDistancePart(connection([regional, ice, sBahn], [
			stop('München Hbf', '8000261', 11558339, 48140229),
			stop('Berlin Hbf', '8011160', 13369549, 52525589),
		]))
		expect(part!.origin).toMatchObject({
			extId: '8000261', name: 'München Hbf', lat: 48.140229, lon: 11.558339,
		})
		expect(part!.origin.id).toContain('L=8000261')
		expect(part!.destination).toMatchObject({
			extId: '8011160', name: 'Berlin Hbf', lat: 52.525589, lon: 13.369549,
		})
		expect(part!.egress.map(one => one.line)).toEqual(['S 5'])
	})

	it('still names the ends without a stop record, just without coordinates', () => {
		const part = longDistancePart(connection([regional, ice]))
		expect(part!.origin).toEqual({ id: '8000261', extId: '8000261', name: 'München Hbf' })
		expect(part!.destination).toEqual({ id: '8011160', extId: '8011160', name: 'Berlin Hbf' })
	})

	it('spans two long-distance trains and the regional train between them', () => {
		const second = leg({
			line: 'ICE 604', number: '604', from: 'Berlin Hbf', to: 'Hamburg Hbf',
			fromExtId: '8011160', toExtId: '8002549',
			departure: '2026-09-20T14:30:00', arrival: '2026-09-20T16:20:00',
		})
		const part = longDistancePart(connection([regional, ice, second, sBahn]))
		expect(part!.legs.map(one => one.line)).toEqual(['ICE 1000', 'ICE 604'])
		expect(part!.destination.name).toBe('Hamburg Hbf')
	})

	it('is null when the whole connection is long distance - there is no part to name', () => {
		const second = leg({ line: 'ICE 604', number: '604', from: 'Berlin Hbf', to: 'Hamburg Hbf' })
		expect(longDistancePart(connection([ice, second]))).toBeNull()
		expect(longDistancePart(connection([ice]))).toBeNull()
	})

	it('is null without any long-distance train', () => {
		expect(longDistancePart(connection([regional, sBahn]))).toBeNull()
	})

	it('ignores walks when deciding what surrounds the trains', () => {
		const walk = leg({
			line: 'Fußweg', product: 'WALK', category: null, number: null,
			from: 'Berlin Hbf', to: 'Berlin Hbf',
			departure: '2026-09-20T14:02:00', arrival: '2026-09-20T14:10:00',
		})
		expect(longDistancePart(connection([walk, ice]))).toBeNull()
		const part = longDistancePart(connection([regional, walk, ice, walk]))
		expect(part!.access.map(one => one.line)).toEqual(['RE 71'])
		expect(part!.egress).toEqual([])
	})
})
