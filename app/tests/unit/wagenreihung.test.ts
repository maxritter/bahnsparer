import { describe, expect, it, vi } from 'vitest'
import { createWagenreihungApi, vehicleSequenceUrl } from '../../src/lib/wagenreihung.js'
import type { Transport } from '../../src/lib/types.js'

/**
 * Trimmed from a real 200 for ICE 604 out of Berlin Hbf on 2026-08-17, captured
 * with curl. Shortened to four vehicles; every field kept in its measured shape.
 */
const RAW = {
	departureID: '8098160_D_1',
	departurePlatform: '8',
	departurePlatformSchedule: '6',
	journeyID: '20260817-bd9a5ef7',
	groups: [{
		name: 'ICE9045',
		transport: { category: 'ICE', destination: { name: 'Hamburg Hbf' }, number: 604 },
		vehicles: [
			{
				amenities: [
					{ amount: 0, status: 'UNDEFINED', type: 'AIR_CONDITION' },
					{ amount: 8, status: 'AVAILABLE', type: 'BIKE_SPACE' },
				],
				orientation: 'FORWARDS',
				platformPosition: { start: 7.45, end: 36.05, sector: 'G' },
				status: 'OPEN',
				type: {
					category: 'CONTROLCAR_ECONOMY_CLASS', constructionType: 'I5812',
					hasEconomyClass: true, hasFirstClass: false,
				},
				wagonIdentificationNumber: 1,
			},
			{
				amenities: [{ amount: 0, status: 'AVAILABLE', type: 'ZONE_QUIET' }],
				orientation: 'FORWARDS',
				platformPosition: { start: 36.05, end: 63.95, sector: 'F' },
				status: 'OPEN',
				type: {
					category: 'PASSENGERCARRIAGE_ECONOMY_CLASS', constructionType: 'I',
					hasEconomyClass: true, hasFirstClass: false,
				},
				wagonIdentificationNumber: 4,
			},
			{
				amenities: [],
				orientation: 'FORWARDS',
				platformPosition: { start: 63.95, end: 90, sector: 'D' },
				status: 'OPEN',
				type: {
					category: 'HALFDININGCAR_FIRST_CLASS', constructionType: 'I',
					hasEconomyClass: false, hasFirstClass: true,
				},
				wagonIdentificationNumber: 11,
			},
			{
				amenities: [{ amount: 2, status: 'AVAILABLE', type: 'WHEELCHAIR_SPACE' }],
				orientation: 'BACKWARDS',
				platformPosition: { start: 90, end: 120, sector: 'B' },
				status: 'CLOSED',
				type: {
					category: 'PASSENGERCARRIAGE_FIRST_CLASS', constructionType: 'I',
					hasEconomyClass: false, hasFirstClass: true,
				},
				wagonIdentificationNumber: 14,
			},
		],
	}],
}

const transportOf = (status: number, body: unknown): { transport: Transport, seen: string[] } => {
	const seen: string[] = []
	const transport: Transport = async ({ url }) => {
		seen.push(url)
		return { status, body: typeof body === 'string' ? body : JSON.stringify(body) }
	}
	return { transport, seen }
}

const REQUEST = {
	category: 'ICE',
	number: '604',
	evaNumber: '8098160',
	departure: '2026-08-17T09:37:00+02:00',
}

describe('vehicleSequenceUrl', () => {
	it('sends the travel DAY and the departure instant in UTC, which is what the endpoint takes', () => {
		// Measured: a datetime in `date` (and no `time`) answers 422. The day is
		// local, the instant is Zulu with milliseconds.
		const url = new URL(vehicleSequenceUrl(REQUEST))

		expect(url.origin + url.pathname)
			.toBe('https://www.bahn.de/web/api/reisebegleitung/wagenreihung/vehicle-sequence')
		expect(url.searchParams.get('date')).toBe('2026-08-17')
		expect(url.searchParams.get('time')).toBe('2026-08-17T07:37:00.000Z')
		expect(url.searchParams.get('evaNumber')).toBe('8098160')
		expect(url.searchParams.get('number')).toBe('604')
		expect(url.searchParams.get('category')).toBe('ICE')
		expect(url.searchParams.get('administrationId')).toBe('80')
	})

	it('takes the local day from the departure offset, not from UTC', () => {
		// 00:30+02:00 is still the previous day in UTC. Sending the UTC day would
		// ask about a train that ran 24 hours earlier.
		const url = new URL(vehicleSequenceUrl({ ...REQUEST, departure: '2026-08-17T00:30:00+02:00' }))

		expect(url.searchParams.get('date')).toBe('2026-08-17')
		expect(url.searchParams.get('time')).toBe('2026-08-16T22:30:00.000Z')
	})
})

describe('createWagenreihungApi', () => {
	it('reads the carriages in platform order with their sector and class', async () => {
		const { transport } = transportOf(200, RAW)
		const sequence = await createWagenreihungApi({ transport }).sequence(REQUEST)

		expect(sequence).not.toBeNull()
		expect(sequence?.wagons.map(w => w.number)).toEqual([1, 4, 11, 14])
		expect(sequence?.wagons.map(w => w.sector)).toEqual(['G', 'F', 'D', 'B'])
		expect(sequence?.wagons.map(w => w.firstClass)).toEqual([false, false, true, true])
	})

	it('reports the platform change the sequence knows about', async () => {
		const { transport } = transportOf(200, RAW)
		const sequence = await createWagenreihungApi({ transport }).sequence(REQUEST)

		expect(sequence?.platform).toBe('8')
		expect(sequence?.plannedPlatform).toBe('6')
		expect(sequence?.platformChanged).toBe(true)
	})

	it('does not claim a platform change when both agree', async () => {
		const same = { ...RAW, departurePlatformSchedule: '8' }
		const { transport } = transportOf(200, same)

		expect((await createWagenreihungApi({ transport }).sequence(REQUEST))?.platformChanged).toBe(false)
	})

	it('keeps only amenities the response marks AVAILABLE', async () => {
		// Every vehicle carries AIR_CONDITION with status UNDEFINED and amount 0.
		// Rendering that as "Klimaanlage" would promise a fact nobody stated.
		const { transport } = transportOf(200, RAW)
		const sequence = await createWagenreihungApi({ transport }).sequence(REQUEST)

		expect(sequence?.wagons[0].amenities).toEqual(['bike'])
		expect(sequence?.wagons[1].amenities).toEqual(['quiet'])
		expect(sequence?.wagons[2].amenities).toEqual([])
	})

	it('names the carriage kind, and marks one that is not boardable', async () => {
		const { transport } = transportOf(200, RAW)
		const wagons = (await createWagenreihungApi({ transport }).sequence(REQUEST))?.wagons ?? []

		expect(wagons[0].kind).toBe('controlcar')
		expect(wagons[2].kind).toBe('dining')
		expect(wagons[0].closed).toBe(false)
		expect(wagons[3].closed).toBe(true)
	})

	it('reports both class flags separately, so a car with neither says neither', async () => {
		// A dining car or a locomotive carries no class at all. Collapsing that to
		// "not first, therefore second" would offer a seat that does not exist.
		const withDiner = structuredClone(RAW) as typeof RAW
		withDiner.groups[0].vehicles[2].type = {
			category: 'DININGCAR', constructionType: 'I',
			hasEconomyClass: false, hasFirstClass: false,
		}
		const { transport } = transportOf(200, withDiner)
		const wagons = (await createWagenreihungApi({ transport }).sequence(REQUEST))?.wagons ?? []

		expect(wagons[0]).toMatchObject({ firstClass: false, economyClass: true })
		expect(wagons[2]).toMatchObject({ firstClass: false, economyClass: false })
		expect(wagons[3]).toMatchObject({ firstClass: true, economyClass: false })
	})

	it('returns the carriages in platform order even when the units are listed reversed', async () => {
		// `groups` is one entry per coupled unit and DB does not promise platform
		// order across them; the strip and the sector row are read left to right.
		const reversed = structuredClone(RAW) as typeof RAW
		reversed.groups[0].vehicles = [...reversed.groups[0].vehicles].reverse()
		const { transport } = transportOf(200, reversed)
		const wagons = (await createWagenreihungApi({ transport }).sequence(REQUEST))?.wagons ?? []

		expect(wagons.map(w => w.start)).toEqual([7.45, 36.05, 63.95, 90])
		expect(wagons.map(w => w.sector)).toEqual(['G', 'F', 'D', 'B'])
	})

	it('returns null rather than throwing when DB has no sequence for the train', async () => {
		// A 404 here is routine - most regional trains have no carriage order.
		// The companion has to render the journey regardless.
		const { transport } = transportOf(404, '')

		expect(await createWagenreihungApi({ transport }).sequence(REQUEST)).toBeNull()
	})

	it('returns null on a body that is not the shape we measured', async () => {
		const { transport } = transportOf(200, { groups: 'nope' })

		expect(await createWagenreihungApi({ transport }).sequence(REQUEST)).toBeNull()
	})

	it('asks once per departure and serves the rest from memory', async () => {
		// One request per platform visit. The companion re-renders on a 30 s poll
		// and must not re-ask each time.
		const { transport, seen } = transportOf(200, RAW)
		const spy = vi.fn(transport)
		const api = createWagenreihungApi({ transport: spy })

		await api.sequence(REQUEST)
		await api.sequence(REQUEST)

		expect(spy).toHaveBeenCalledTimes(1)
		expect(seen).toHaveLength(1)
	})

	it('parses sequence deviation, exact bike-slot capacity and known ICE train series', async () => {
		const deviated = {
			...structuredClone(RAW),
			sequenceStatus: 'DIFFERS_FROM_SCHEDULE',
		}
		const { transport } = transportOf(200, deviated)
		const sequence = await createWagenreihungApi({ transport }).sequence(REQUEST)

		expect(sequence?.differsFromSchedule).toBe(true)
		expect(sequence?.trainSeries).toBe('ICE 4')
		expect(sequence?.wagons[0].bikeSlots).toBe(8)
		expect(sequence?.wagons[1].bikeSlots).toBeUndefined()
	})

	it('omits trainSeries for unrecognised group codes rather than guessing', async () => {
		const unknown = structuredClone(RAW)
		unknown.groups[0].name = 'RE9999'
		const { transport } = transportOf(200, unknown)
		const sequence = await createWagenreihungApi({ transport }).sequence(REQUEST)

		expect(sequence?.trainSeries).toBeUndefined()
		expect(sequence?.differsFromSchedule).toBeUndefined()
	})
})
