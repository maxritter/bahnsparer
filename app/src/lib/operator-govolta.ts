import { resolveProviderStation } from './operator-route.js'
import {
	GOVOLTA_CONNECTIONS, GOVOLTA_STATIONS, type GoVoltaStationRecord,
} from './operator-govolta-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export const GOVOLTA_ID = 'govolta'

interface GoVoltaRoute extends OperatorRoute {
	from: GoVoltaStationRecord
	to: GoVoltaStationRecord
}

interface RawClass {
	comfort_class?: string
	price?: number
	available?: boolean
}

interface RawDay {
	day?: string
	enabled?: boolean
	present?: boolean
	sold_out?: boolean
	train_price?: string | number | null
	train_prices?: RawClass[]
	departure_at?: string | null
	arrive_at?: string | null
	departure_station?: string | null
	arrival_station?: string | null
	train?: { uid?: string } | null
}

const isRoute = (route: OperatorRoute): route is GoVoltaRoute => route.providerId === GOVOLTA_ID

const passengerCount = (options: FareOptions): number | null => {
	if (
		options.bikeCarriage ||
		options.travellers.some(traveller => traveller.type === 'HUND' || traveller.type === 'KLEINKIND')
	) {
		return null
	}
	return options.travellers.length > 0 ? options.travellers.length : null
}

const collectDays = (value: unknown, target: RawDay[]): void => {
	if (Array.isArray(value)) {
		for (const entry of value) {
			collectDays(entry, target)
		}
		return
	}
	if (typeof value !== 'object' || value === null) {
		return
	}
	const record = value as Record<string, unknown>
	if (typeof record.day === 'string') {
		target.push(record)
	}
}

const utcInstant = (value: string): string => value.replace(' UTC', 'Z').replace(' ', 'T')

interface BookableDay extends RawDay {
	departure_at: string
	arrive_at: string
	train_price: string | number
}

const isOpenDay = (day: RawDay): boolean =>
	day.enabled === true && day.present === true && day.sold_out !== true

const hasTimesAndPrice = (day: RawDay): boolean =>
	Boolean(day.departure_at) && Boolean(day.arrive_at) &&
	day.train_price !== null && day.train_price !== undefined

const isBookableDay = (day: RawDay | undefined): day is BookableDay =>
	day !== undefined && isOpenDay(day) && hasTimesAndPrice(day)

const availableClass = (day: RawDay, firstClass: boolean): RawClass | undefined => {
	const wanted = firstClass ? 'gv_premium' : 'gv_economy'
	return day.train_prices?.find(one => one.comfort_class === wanted && one.available === true)
}

const goVoltaRoute = (origin: Station, destination: Station): OperatorRoute | null => {
	const from = resolveProviderStation(origin, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
	const to = resolveProviderStation(destination, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
	if (!from || !to || from.id === to.id) {
		return null
	}
	if (!GOVOLTA_CONNECTIONS[from.id]?.includes(to.id)) {
		return null
	}
	const route: GoVoltaRoute = { providerId: GOVOLTA_ID, from, to }
	return route
}

const blockReason = (options: FareOptions): string => {
	if (options.bikeCarriage) {
		return 'GoVolta liefert in diesem Formular keinen Fahrradpreis.'
	}
	if (options.travellers.some(traveller => traveller.type === 'HUND')) {
		return 'GoVolta liefert in diesem Formular keinen Hundepreis.'
	}
	if (options.travellers.some(traveller => traveller.type === 'KLEINKIND')) {
		return 'GoVolta liefert in diesem Formular keinen Kleinkindpreis.'
	}
	return 'Diese Reisegruppe kann bei GoVolta nicht vollst\u00e4ndig bepreist werden.'
}

const loadHorizon = async (
	transport: Transport,
	route: GoVoltaRoute,
	passengers: number,
): Promise<RawDay[]> => {
	const query = [
		`passengers_count=${passengers}`,
		`departures%5B%5D=${encodeURIComponent(route.from.id)}`,
		`destination=${encodeURIComponent(route.to.id)}`,
		'product=beschikbaarheid', 'country_code=nl', 'trip_length=3', 'order_sum=0',
	].join('&')
	const response = await transport({
		url: `https://govolta.nl/api/live_calendar?${query}`,
		method: 'GET', headers: { Accept: 'application/json' }, body: null,
	})
	if (response.status !== 200) {
		throw new Error(`GoVolta -> HTTP ${response.status}`)
	}
	const days: RawDay[] = []
	collectDays(JSON.parse(response.body) as unknown, days)
	return days
}

const dayTrips = (
	route: GoVoltaRoute,
	isoDay: string,
	options: FareOptions,
	passengers: number,
	found: RawDay | undefined,
): OperatorTrip[] => {
	if (!isBookableDay(found)) {
		return []
	}
	const travelClass = availableClass(found, options.firstClass)
	if (!travelClass) {
		return []
	}
	const base = Number(found.train_price)
	const supplement = Number(travelClass.price ?? 0)
	if (!Number.isFinite(base) || !Number.isFinite(supplement)) {
		return []
	}
	const departure = utcInstant(found.departure_at)
	const arrival = utcInstant(found.arrive_at)
	return [{
		id: found.train?.uid ?? `${route.from.id}-${route.to.id}-${isoDay}`,
		providerId: GOVOLTA_ID,
		operator: 'GoVolta',
		departure,
		arrival,
		durationMs: Math.max(0, Date.parse(arrival) - Date.parse(departure)),
		price: Number(((base + supplement) * passengers).toFixed(2)),
		changes: 0,
		departureStation: found.departure_station ?? route.from.name,
		arrivalStation: found.arrival_station ?? route.to.name,
		departureStopId: route.from.id,
		arrivalStopId: route.to.id,
		className: options.firstClass ? 'Premium bei GoVolta' : 'Economy bei GoVolta',
	}]
}

const bookingLink = (route: OperatorRoute): OperatorBookingLink => ({
	href: isRoute(route) ? `https://govolta.nl/nl/package/${route.to.packageSlug}` : '',
	precision: 'destination',
})

export const createGoVoltaProvider = (transport: Transport): OperatorProvider => {
	const horizon = new Map<string, Promise<RawDay[]>>()
	const horizonDays = (route: GoVoltaRoute, passengers: number): Promise<RawDay[]> => {
		const key = `${route.from.id}|${route.to.id}|${passengers}`
		const cached = horizon.get(key)
		if (cached !== undefined) {
			return cached
		}
		const request = loadHorizon(transport, route, passengers).catch(error => {
			horizon.delete(key)
			throw error
		})
		horizon.set(key, request)
		return request
	}
	return {
		id: GOVOLTA_ID,
		name: 'GoVolta',
		serves: goVoltaRoute,

		blocks (options: FareOptions): OperatorBlocker | null {
			return passengerCount(options) === null ? 'party' : null
		},

		blockReason,

		async day (route, isoDay, options): Promise<OperatorTrip[]> {
			if (!isRoute(route)) {
				return []
			}
			const passengers = passengerCount(options)
			if (passengers === null) {
				return []
			}
			const found = (await horizonDays(route, passengers)).find(entry => entry.day === isoDay)
			return dayTrips(route, isoDay, options, passengers, found)
		},

		bookingLink,
	}
}
