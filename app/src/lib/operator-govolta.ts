import { resolveProviderStation } from './operator-route.js'
import {
	GOVOLTA_CONNECTIONS, GOVOLTA_STATIONS, type GoVoltaStationRecord,
} from './operator-govolta-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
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
	if (options.bikeCarriage || options.travellers.some(traveller => traveller.type === 'HUND')) return null
	return options.travellers.length > 0 ? options.travellers.length : null
}

const collectDays = (value: unknown, target: RawDay[]): void => {
	if (Array.isArray(value)) {
		for (const entry of value) collectDays(entry, target)
		return
	}
	if (typeof value !== 'object' || value === null) return
	const record = value as Record<string, unknown>
	if (typeof record.day === 'string') target.push(record as RawDay)
}

const utcInstant = (value: string): string => value.replace(' UTC', 'Z').replace(' ', 'T')

export const createGoVoltaProvider = (transport: Transport): OperatorProvider => {
	const horizon = new Map<string, Promise<RawDay[]>>()
	return {
		id: GOVOLTA_ID,
		name: 'GoVolta',

		serves (origin: Station, destination: Station): OperatorRoute | null {
			const from = resolveProviderStation(origin, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
			const to = resolveProviderStation(destination, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
			if (!from || !to || from.id === to.id) return null
			if (!GOVOLTA_CONNECTIONS[from.id]?.includes(to.id)) return null
			const route: GoVoltaRoute = { providerId: GOVOLTA_ID, from, to }
			return route
		},

		blocks (options: FareOptions): OperatorBlocker | null {
			return passengerCount(options) === null ? 'party' : null
		},

		blockReason (options) {
			if (options.bikeCarriage) return 'GoVolta liefert in diesem Formular keinen Fahrradpreis.'
			if (options.travellers.some(traveller => traveller.type === 'HUND')) {
				return 'GoVolta liefert in diesem Formular keinen Hundepreis.'
			}
			return 'Diese Reisegruppe kann bei GoVolta nicht vollst\u00e4ndig bepreist werden.'
		},

		async day (route, isoDay, options): Promise<OperatorTrip[]> {
			if (!isRoute(route)) return []
			const passengers = passengerCount(options)
			if (passengers === null) return []
			const key = `${route.from.id}|${route.to.id}|${passengers}`
			let request = horizon.get(key)
			if (!request) {
				const query = [
					`passengers_count=${passengers}`,
					`departures%5B%5D=${encodeURIComponent(route.from.id)}`,
					`destination=${encodeURIComponent(route.to.id)}`,
					'product=beschikbaarheid', 'country_code=nl', 'trip_length=3', 'order_sum=0',
				].join('&')
				request = transport({
					url: `https://govolta.nl/api/live_calendar?${query}`,
					method: 'GET', headers: { Accept: 'application/json' }, body: null,
				}).then(response => {
					if (response.status !== 200) throw new Error(`GoVolta -> HTTP ${response.status}`)
					const days: RawDay[] = []
					collectDays(JSON.parse(response.body) as unknown, days)
					return days
				}).catch(error => {
					horizon.delete(key)
					throw error
				})
				horizon.set(key, request)
			}

			const found = (await request).find(entry => entry.day === isoDay)
			if (!found || found.enabled !== true || found.present !== true || found.sold_out === true ||
				!found.departure_at || !found.arrive_at || found.train_price === null ||
				found.train_price === undefined) return []
			const wanted = options.firstClass ? 'gv_premium' : 'gv_economy'
			const travelClass = found.train_prices?.find(one =>
				one.comfort_class === wanted && one.available === true)
			if (!travelClass) return []
			const base = Number(found.train_price)
			const supplement = Number(travelClass.price ?? 0)
			if (!Number.isFinite(base) || !Number.isFinite(supplement)) return []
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
		},

		bookingLink (route) {
			if (!isRoute(route)) return { href: '', precision: 'destination' }
			return {
				href: `https://govolta.nl/nl/package/${route.to.packageSlug}`,
				precision: 'destination',
			}
		},
	}
}
