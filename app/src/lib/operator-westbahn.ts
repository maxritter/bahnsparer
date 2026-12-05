import { resolveProviderStation } from './operator-route.js'
import {
	WESTBAHN_CONNECTIONS, WESTBAHN_STATIONS, type WestbahnStationRecord,
} from './operator-westbahn-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export const WESTBAHN_ID = 'westbahn'

interface WestbahnRoute extends OperatorRoute {
	from: WestbahnStationRecord
	to: WestbahnStationRecord
}

interface RawPrice {
	price?: number
	class?: string
	tariff?: string
	available?: boolean
}

interface RawTrip {
	trid?: number
	trainnr?: string
	departure?: string
	arrival?: string
	prices?: RawPrice[]
}

const isRoute = (route: OperatorRoute): route is WestbahnRoute => route.providerId === WESTBAHN_ID

const party = (options: FareOptions): { adults: number, children: number } | null => {
	let adults = 0
	let children = 0
	for (const traveller of options.travellers) {
		if (traveller.type === 'ERWACHSENER') adults++
		else if (traveller.type === 'KIND') children++
		else return null
	}
	return adults > 0 ? { adults, children } : null
}

const cents = (prices: RawPrice[], tariff: string, travelClass: string): number | null => {
	const found = prices
		.filter(price => price.available === true && price.class === travelClass && price.tariff === tariff)
		.map(price => price.price)
		.filter((price): price is number => typeof price === 'number')
	return found.length > 0 ? Math.min(...found) : null
}

const total = (prices: RawPrice[], options: FareOptions, travelClass: string): number | null => {
	const travellers = party(options)
	if (!travellers) return null
	const adult = [cents(prices, 'superpreis', travelClass), cents(prices, 'standard', travelClass)]
		.filter((price): price is number => price !== null)
	const base = adult.length > 0 ? Math.min(...adult) : null
	if (base === null) return null
	const child = travellers.children > 0 ? cents(prices, 'child', travelClass) : 0
	const bike = options.bikeCarriage ? cents(prices, 'bike', travelClass) : 0
	if (child === null || bike === null) return null
	return Number(((base * travellers.adults + child * travellers.children + bike) / 100).toFixed(2))
}

export const createWestbahnProvider = (transport: Transport): OperatorProvider => ({
	id: WESTBAHN_ID,
	name: 'Westbahn',

	serves (origin: Station, destination: Station): OperatorRoute | null {
		const from = resolveProviderStation(origin, WESTBAHN_STATIONS) as WestbahnStationRecord | null
		const to = resolveProviderStation(destination, WESTBAHN_STATIONS) as WestbahnStationRecord | null
		if (!from || !to || from.id === to.id) return null
		if (!WESTBAHN_CONNECTIONS[from.id]?.includes(to.id)) return null
		const route: WestbahnRoute = { providerId: WESTBAHN_ID, from, to }
		return route
	},

	blocks (options: FareOptions): OperatorBlocker | null {
		return party(options) ? null : 'party'
	},

	blockReason (options) {
		const unsupported = options.travellers.find(traveller =>
			traveller.type !== 'ERWACHSENER' && traveller.type !== 'KIND')
		return unsupported
			? `F\u00fcr ${unsupported.type === 'JUGENDLICHER' ? 'Jugendliche' :
				unsupported.type === 'SENIOR' ? 'Senioren' :
				unsupported.type === 'HUND' ? 'Hunde' : 'diesen Reisendentyp'} liegt kein vollst\u00e4ndig pr\u00fcfbarer Gesamtpreis vor.`
			: 'Diese Reisegruppe kann nicht vollst\u00e4ndig bepreist werden.'
	},

	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(route)) return []
		const travellers = party(options)
		if (!travellers) return []
		const query = [
			`type=booking`, `stid1=${route.from.id}`, `stid2=${route.to.id}`, `date=${isoDay}`,
			`qa=${travellers.adults}`, `qc=${travellers.children}`,
			`qb=${options.bikeCarriage ? 1 : 0}`, 'qw=0', 'qp=0', 'qe=0',
		].join('&')
		const response = await transport({
			url: `https://westbahn.at/timetable/get-timetable?${query}`,
			method: 'POST',
			headers: { Accept: 'application/json' },
			body: null,
		})
		if (response.status !== 200) throw new Error(`Westbahn -> HTTP ${response.status}`)
		const raw = JSON.parse(response.body) as { data?: RawTrip[] }
		const trips: OperatorTrip[] = []
		for (const item of raw.data ?? []) {
			if (!item.departure || !item.arrival || !item.prices) continue
			const classes = options.firstClass
				? [{ key: 'first', label: 'First' }]
				: [{ key: 'standard', label: 'Standard' }, { key: 'comfort', label: 'Comfort' }]
			for (const travelClass of classes) {
				const price = total(item.prices, options, travelClass.key)
				if (price === null) continue
				const baseId = String(item.trid ?? `${item.trainnr ?? 'westbahn'}-${item.departure}`)
				trips.push({
					id: `${baseId}-${travelClass.key}`,
					providerId: WESTBAHN_ID,
					operator: 'Westbahn',
					departure: item.departure,
					arrival: item.arrival,
					durationMs: Math.max(0, Date.parse(item.arrival) - Date.parse(item.departure)),
					price,
					changes: 0,
					departureStation: route.from.name,
					arrivalStation: route.to.name,
					departureStopId: route.from.id,
					arrivalStopId: route.to.id,
					className: `${travelClass.label} bei Westbahn`,
				})
			}
		}
		return trips
	},

	bookingLink (route, isoDay) {
		if (!isRoute(route)) return { href: '', precision: 'route-day' }
		const params = [
			'tv=a',
			`sf=${encodeURIComponent(route.from.symbol)}`,
			`st=${encodeURIComponent(route.to.symbol)}`,
			`do=${encodeURIComponent(isoDay)}`,
		].join('&')
		return {
			href: `https://westbahn.at/ticketshop/ticket-buchen/?${params}`,
			precision: 'route-day',
		}
	},
})
