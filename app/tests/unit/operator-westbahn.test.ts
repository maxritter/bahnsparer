import { describe, expect, it, vi } from 'vitest'
import { createWestbahnProvider } from '../../src/lib/operator-westbahn.js'
import { defaultFareOptions, type Station, type Transport } from '../../src/lib/types.js'

const station = (name: string, lat: number, lon: number): Station =>
	({ id: `id-${name}`, extId: '', name, lat, lon })

const MUNICH = station('M\u00fcnchen Hbf', 48.140531, 11.560026)
const VIENNA_WEST = station('Wien Westbahnhof', 48.1965, 16.33654)

const transportOf = (data: unknown[]): Transport => vi.fn(async () => ({
	status: 200,
	body: JSON.stringify({ data }),
}))

describe('Westbahn availability, tariff metadata and fail-closed guards', () => {
	it('surfaces 1st-class fares, WESTSuperpreis vs WESTFlexpreis and honest >3h online seat metadata', async () => {
		const farDeparture = new Date(Date.now() + 24 * 3600_000).toISOString().slice(0, 19)
		const farArrival = new Date(Date.now() + 28 * 3600_000).toISOString().slice(0, 19)
		const nearDeparture = new Date(Date.now() + 3600_000).toISOString().slice(0, 19)
		const nearArrival = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 19)
		const provider = createWestbahnProvider(transportOf([
			{
				trid: 1,
				trainnr: '961',
				departure: farDeparture,
				arrival: farArrival,
				departed: false,
				sev: false,
				seatsAvailable: null,
				occupancy: 'low',
				prices: [
					{ class: 'standard', tariff: 'standard', name: 'WESTFlexpreis', price: 11490, available: true, auth_only: false },
					{ class: 'standard', tariff: 'superpreis', name: 'WESTSuperpreis', price: 3399, available: true, auth_only: false },
					{ class: 'first', tariff: 'standard', name: 'WESTFlexpreis', price: 17980, available: true, auth_only: false },
					{ class: 'first', tariff: 'superpreis', name: 'WESTSuperpreis', price: 9889, available: true, auth_only: false },
				],
			},
			{
				trid: 2,
				trainnr: '963',
				departure: nearDeparture,
				arrival: nearArrival,
				departed: false,
				sev: false,
				seatsAvailable: 12,
				occupancy: 'medium',
				prices: [
					{ class: 'first', tariff: 'standard', name: 'WESTFlexpreis', price: 17980, available: true, auth_only: false },
					{ class: 'first', tariff: 'superpreis', name: 'WESTSuperpreis', price: 9889, available: false, auth_only: false },
				],
			},
		]))
		const route = provider.serves(MUNICH, VIENNA_WEST)!

		const second = await provider.day(route, farDeparture.slice(0, 10), defaultFareOptions())
		expect(second).toEqual([expect.objectContaining({
			id: '1-standard',
			price: 33.99,
			className: 'Standard bei Westbahn \u00b7 WESTSuperpreis \u00b7 Sitzplatz online inkl.',
		})])

		const first = await provider.day(route, farDeparture.slice(0, 10), { ...defaultFareOptions(), firstClass: true })
		expect(first).toEqual([
			expect.objectContaining({
				id: '1-first',
				price: 98.89,
				className: 'First bei Westbahn \u00b7 WESTSuperpreis \u00b7 Sitzplatz online inkl.',
			}),
			expect.objectContaining({
				id: '2-first',
				price: 179.8,
				className: 'First bei Westbahn \u00b7 WESTFlexpreis',
			}),
		])
	})

	it('fails closed when seatsAvailable is 0 or below party size, train departed, SEV, auth_only or no bike spots', async () => {
		const provider = createWestbahnProvider(transportOf([
			{
				trid: 10,
				departure: '2027-01-14T07:45:00',
				arrival: '2027-01-14T11:52:00',
				seatsAvailable: 0,
				prices: [{ class: 'standard', tariff: 'superpreis', price: 3399, available: true }],
			},
			{
				trid: 11,
				departure: '2027-01-14T09:45:00',
				arrival: '2027-01-14T13:52:00',
				seatsAvailable: 1,
				prices: [{ class: 'standard', tariff: 'superpreis', price: 3399, available: true }],
			},
			{
				trid: 12,
				departure: '2027-01-14T11:45:00',
				arrival: '2027-01-14T15:52:00',
				departed: true,
				prices: [{ class: 'standard', tariff: 'superpreis', price: 3399, available: true }],
			},
			{
				trid: 13,
				departure: '2027-01-14T13:45:00',
				arrival: '2027-01-14T17:52:00',
				sev: true,
				prices: [{ class: 'standard', tariff: 'superpreis', price: 3399, available: true }],
			},
			{
				trid: 14,
				departure: '2027-01-14T15:45:00',
				arrival: '2027-01-14T19:52:00',
				prices: [
					{ class: 'standard', tariff: 'superpreis', price: 2999, available: true, auth_only: true },
					{ class: 'standard', tariff: 'bike', price: 990, available: true, quantity: 0 },
				],
			},
		]))
		const route = provider.serves(MUNICH, VIENNA_WEST)!
		const twoAdultsWithBike = {
			...defaultFareOptions(),
			bikeCarriage: true,
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'ERWACHSENER' as const, bahncard: null },
			],
		}
		expect(await provider.day(route, '2027-01-14', twoAdultsWithBike)).toEqual([])
	})
})
