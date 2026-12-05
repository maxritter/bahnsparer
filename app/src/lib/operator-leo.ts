import { resolveProviderStation, type ProviderStation } from './operator-route.js'
import { LEO_STATIONS } from './operator-leo-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport, Traveller } from './types.js'

export const LEO_ID = 'leo'

interface LeoRoute extends OperatorRoute {
	from: ProviderStation
	to: ProviderStation
}

interface RawClass {
	id?: string
	short?: string
	name?: string
}

interface RawClassInfo {
	record_id?: string
	total?: number
	capacity?: number
}

interface RawConnection {
	departure?: number
	arrival?: number
	currency?: string
	hash?: string
	origin?: { id?: string, name?: string, type?: string }
	destination?: { id?: string, name?: string, type?: string }
	classes?: RawClass[]
	class_info?: RawClassInfo[]
	lines?: Array<{ type?: string }>
}

const QUERY = `query searchConnections($from: String, $to: String, $date: String, $persons: [RateArgument], $services: [ServiceArgument], $currency: String, $locale: String) {
  searchResults(from: $from, to: $to, date: $date, persons: $persons, services: $services, currency: $currency, locale: $locale) {
    return_code date connections {
      departure arrival currency hash
      origin { id name type }
      destination { id name type }
      classes { id short name }
      class_info { record_id total capacity }
      lines { type }
    }
    error { code message }
  }
}`

const isRoute = (route: OperatorRoute): route is LeoRoute => route.providerId === LEO_ID

const leoType = (traveller: Traveller): string | null => {
	if (traveller.type === 'ERWACHSENER') return 'adult'
	if (traveller.type === 'SENIOR') return 'senior'
	if (traveller.type === 'KIND') return 'child6'
	if (traveller.type !== 'JUGENDLICHER' || traveller.age === undefined) return null
	if (traveller.age >= 15 && traveller.age <= 17) return 'child6'
	if (traveller.age >= 18 && traveller.age <= 25) return 'student'
	return traveller.age === 26 ? 'adult' : null
}

const persons = (options: FareOptions): Array<{ name: string, cards: never[] }> | null => {
	const mapped: Array<{ name: string, cards: never[] }> = []
	for (const traveller of options.travellers) {
		const name = leoType(traveller)
		if (!name) return null
		mapped.push({ name, cards: [] })
	}
	return mapped.length > 0 ? mapped : null
}

const dateParam = (isoDay: string): string => {
	const [year, month, day] = isoDay.split('-')
	return `${day}.${month}.${year}`
}

const queryString = (values: Readonly<Record<string, string>>): string =>
	Object.entries(values)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join('&')

export const createLeoProvider = (transport: Transport): OperatorProvider => ({
	id: LEO_ID,
	name: 'Leo Express',

	serves (origin: Station, destination: Station): OperatorRoute | null {
		const from = resolveProviderStation(origin, LEO_STATIONS)
		const to = resolveProviderStation(destination, LEO_STATIONS)
		if (!from || !to || from.id === to.id) return null
		const route: LeoRoute = { providerId: LEO_ID, from, to }
		return route
	},

	blocks (options: FareOptions): OperatorBlocker | null {
		return persons(options) ? null : 'party'
	},

	blockReason (options) {
		const youth = options.travellers.find(traveller => traveller.type === 'JUGENDLICHER')
		if (youth && (youth.age === undefined || youth.age < 15 || youth.age > 26)) {
			return 'F\u00fcr Reisende von 15 bis 26 Jahren fehlt eine g\u00fcltige Altersangabe.'
		}
		return 'Mindestens ein Reisendentyp kann bei Leo Express nicht vollst\u00e4ndig bepreist werden.'
	},

	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(route)) return []
		const party = persons(options)
		if (!party) return []
		const response = await transport({
			url: 'https://graph.leoexpress.com/le',
			method: 'POST',
			headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
			body: JSON.stringify({
				operationName: 'searchConnections',
				variables: {
					from: route.from.id,
					to: route.to.id,
					date: dateParam(isoDay),
					persons: party,
					services: [{ service_id: '4', count: options.bikeCarriage ? 1 : 0 }],
					currency: 'EUR',
					locale: 'de',
				},
				query: QUERY,
			}),
		})
		if (response.status !== 200) throw new Error(`Leo Express -> HTTP ${response.status}`)
		const raw = JSON.parse(response.body) as {
			data?: { searchResults?: { date?: string, connections?: RawConnection[], error?: unknown } }
		}
		const result = raw.data?.searchResults
		if (!result || result.error || result.date !== isoDay) return []
		const wanted = options.firstClass ? 'BUS' : 'ECO'
		const trips: OperatorTrip[] = []
		for (const item of result.connections ?? []) {
			if (!item.departure || !item.arrival || !item.hash || item.currency !== 'EUR') continue
			if (!item.lines || item.lines.length === 0 || item.lines.some(line => line.type !== 'train')) continue
			const departure = new Date(item.departure * 1000).toISOString()
			const arrival = new Date(item.arrival * 1000).toISOString()
			const classes = (item.classes ?? []).filter(travelClass =>
				travelClass.short === wanted || /sleep|couchette|liege|bed/i.test(travelClass.name ?? ''))
			for (const travelClass of classes) {
				const quote = item.class_info?.find(one => one.record_id === travelClass.id)
				if (!travelClass.id || !travelClass.name || typeof quote?.total !== 'number') continue
				trips.push({
					id: `${item.hash}-${travelClass.id}`,
					providerId: LEO_ID,
					operator: 'Leo Express',
					departure,
					arrival,
					durationMs: Math.max(0, Date.parse(arrival) - Date.parse(departure)),
					price: quote.total,
					changes: Math.max(0, item.lines.length - 1),
					departureStation: item.origin?.name ?? route.from.name,
					arrivalStation: item.destination?.name ?? route.to.name,
					departureStopId: item.origin?.id ?? route.from.id,
					arrivalStopId: item.destination?.id ?? route.to.id,
					className: `${travelClass.name} bei Leo Express`,
				})
			}
		}
		return trips
	},

	bookingLink (route, isoDay, options) {
		if (!isRoute(route)) return { href: '', precision: 'route-day' }
		const counts: Record<string, number> = {}
		for (const traveller of options.travellers) {
			const name = leoType(traveller)
			if (name) counts[name] = (counts[name] ?? 0) + 1
		}
		const encoded = Object.entries(counts).map(([name, count]) => ({
			[name]: [], combine: 1, count, parentTariffs: null,
		}))
		const params = queryString({
			date: dateParam(isoDay),
			from: route.from.id,
			fromName: route.from.name,
			persons: JSON.stringify(encoded),
			returnDate: '',
			services: JSON.stringify([{ service_id: '4', count: options.bikeCarriage ? 1 : 0 }]),
			to: route.to.id,
			toName: route.to.name,
			toggleDiscounts: 'false',
		})
		return {
			href: `https://www.leoexpress.com/de/search-results?${params}`,
			precision: 'route-day',
		}
	},
})
