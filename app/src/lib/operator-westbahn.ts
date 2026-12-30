import { resolveProviderStation } from './operator-route.js'
import { party, total, type RawPrice } from './operator-westbahn-pricing.js'
import {
	WESTBAHN_CONNECTIONS, WESTBAHN_STATIONS, type WestbahnStationRecord,
} from './operator-westbahn-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport, TravellerType } from './types.js'

export const WESTBAHN_ID = 'westbahn'

interface WestbahnRoute extends OperatorRoute {
	from: WestbahnStationRecord
	to: WestbahnStationRecord
}

interface RawTrip {
	trid?: number
	trainnr?: string
	departure?: string
	arrival?: string
	prices?: RawPrice[]
}

const isRoute = (route: OperatorRoute): route is WestbahnRoute => route.providerId === WESTBAHN_ID

const WESTBAHN_NAME = 'Westbahn'

const servedRoute = (origin: Station, destination: Station): OperatorRoute | null => {
	const from = resolveProviderStation(origin, WESTBAHN_STATIONS) as WestbahnStationRecord | null
	const to = resolveProviderStation(destination, WESTBAHN_STATIONS) as WestbahnStationRecord | null
	if (!from || !to || from.id === to.id) {
		return null
	}
	if (!WESTBAHN_CONNECTIONS[from.id]?.includes(to.id)) {
		return null
	}
	const route: WestbahnRoute = { providerId: WESTBAHN_ID, from, to }
	return route
}

/** The plural the price message names for a traveller type Westbahn cannot price. */
const UNSUPPORTED_TRAVELLERS: Partial<Record<TravellerType, string>> = {
	JUGENDLICHER: 'Jugendliche',
	SENIOR: 'Senioren',
	KLEINKIND: 'Kleinkinder',
	HUND: 'Hunde',
}

const blockReason = (options: FareOptions): string => {
	const unsupported = options.travellers.find(traveller =>
		traveller.type !== 'ERWACHSENER' && traveller.type !== 'KIND')
	if (!unsupported) {
		return 'Diese Reisegruppe kann nicht vollst\u00e4ndig bepreist werden.'
	}
	const travellers = UNSUPPORTED_TRAVELLERS[unsupported.type] ?? 'diesen Reisendentyp'
	return `F\u00fcr ${travellers} liegt kein vollst\u00e4ndig pr\u00fcfbarer Gesamtpreis vor.`
}

const timetableQuery = (
	route: WestbahnRoute,
	isoDay: string,
	travellers: { adults: number, children: number },
	options: FareOptions,
): string => [
	`type=booking`, `stid1=${route.from.id}`, `stid2=${route.to.id}`, `date=${isoDay}`,
	`qa=${travellers.adults}`, `qc=${travellers.children}`,
	`qb=${options.bikeCarriage ? 1 : 0}`, 'qw=0', 'qp=0', 'qe=0',
].join('&')

const FIRST_CLASSES = [{ key: 'first', label: 'First' }]
const SECOND_CLASSES = [{ key: 'standard', label: 'Standard' }, { key: 'comfort', label: 'Comfort' }]

type PricedRawTrip = RawTrip & { departure: string, arrival: string, prices: RawPrice[] }

const isPricedTrip = (item: RawTrip): item is PricedRawTrip =>
	Boolean(item.departure && item.arrival && item.prices)

/** One trip per class Westbahn prices completely for this party. */
const classTrips = (item: PricedRawTrip, route: WestbahnRoute, options: FareOptions): OperatorTrip[] => {
	const trips: OperatorTrip[] = []
	const baseId = String(item.trid ?? `${item.trainnr ?? 'westbahn'}-${item.departure}`)
	for (const travelClass of options.firstClass ? FIRST_CLASSES : SECOND_CLASSES) {
		const price = total(item.prices, options, travelClass.key)
		if (price === null) {
			continue
		}
		trips.push({
			id: `${baseId}-${travelClass.key}`,
			providerId: WESTBAHN_ID,
			operator: WESTBAHN_NAME,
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
			seatIncluded: true,
		})
	}
	return trips
}

const dayTrips = async (
	transport: Transport,
	route: WestbahnRoute,
	isoDay: string,
	options: FareOptions,
): Promise<OperatorTrip[]> => {
	const travellers = party(options)
	if (!travellers) {
		return []
	}
	const response = await transport({
		url: `https://westbahn.at/timetable/get-timetable?${timetableQuery(route, isoDay, travellers, options)}`,
		method: 'POST',
		headers: { Accept: 'application/json' },
		body: null,
	})
	if (response.status !== 200) {
		throw new Error(`Westbahn -> HTTP ${response.status}`)
	}
	const raw = JSON.parse(response.body) as { data?: RawTrip[] }
	return (raw.data ?? []).filter(isPricedTrip).flatMap(item => classTrips(item, route, options))
}

const bookingLink = (route: OperatorRoute, isoDay: string): OperatorBookingLink => {
	if (!isRoute(route)) {
		return { href: '', precision: 'route-day' }
	}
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
}

export const createWestbahnProvider = (transport: Transport): OperatorProvider => ({
	id: WESTBAHN_ID,
	name: WESTBAHN_NAME,
	serves: servedRoute,
	blocks (options: FareOptions): OperatorBlocker | null {
		return party(options) ? null : 'party'
	},
	blockReason,
	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		return isRoute(route) ? dayTrips(transport, route, isoDay, options) : []
	},
	bookingLink,
})
