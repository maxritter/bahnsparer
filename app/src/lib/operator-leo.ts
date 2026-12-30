import { resolveProviderStation, type ProviderStation } from './operator-route.js'
import { LEO_STATIONS } from './operator-leo-stations.js'
import { encodedPersons, persons } from './operator-leo-party.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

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

const QUERY = [
	'query searchConnections($from: String, $to: String, $date: String, $persons: [RateArgument], $services: [ServiceArgument], $currency: String, $locale: String) {',
	'  searchResults(from: $from, to: $to, date: $date, persons: $persons, services: $services, currency: $currency, locale: $locale) {',
	'    return_code date connections {',
	'      departure arrival currency hash',
	'      origin { id name type }',
	'      destination { id name type }',
	'      classes { id short name }',
	'      class_info { record_id total capacity }',
	'      lines { type }',
	'    }',
	'    error { code message }',
	'  }',
	'}',
].join('\n')

const ROUTE_DAY = 'route-day'
const SLEEPER_CLASS = /sleep|couchette|liege|bed/i
const FIRST_CLASS_SHORTS = new Set(['BUS', 'PRE'])
const SECOND_CLASS_SHORTS = new Set(['ECO', 'ECOPLUS'])

const isRoute = (route: OperatorRoute): route is LeoRoute => route.providerId === LEO_ID

const dateParam = (isoDay: string): string => {
	const [year, month, day] = isoDay.split('-')
	return `${day}.${month}.${year}`
}

const queryString = (values: Readonly<Record<string, string>>): string =>
	Object.entries(values)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join('&')

const bikeServices = (options: FareOptions): Array<{ service_id: string, count: number }> =>
	[{ service_id: '4', count: options.bikeCarriage ? 1 : 0 }]

const leoRoute = (origin: Station, destination: Station): OperatorRoute | null => {
	const from = resolveProviderStation(origin, LEO_STATIONS)
	const to = resolveProviderStation(destination, LEO_STATIONS)
	if (!from || !to || from.id === to.id) {
		return null
	}
	const route: LeoRoute = { providerId: LEO_ID, from, to }
	return route
}

const invalidYouthAge = (age: number | undefined): boolean =>
	age === undefined || age < 15 || age > 26

const blockReason = (options: FareOptions): string => {
	const youth = options.travellers.find(traveller => traveller.type === 'JUGENDLICHER')
	if (youth && invalidYouthAge(youth.age)) {
		return 'F\u00fcr Reisende von 15 bis 26 Jahren fehlt eine g\u00fcltige Altersangabe.'
	}
	return 'Mindestens ein Reisendentyp kann bei Leo Express nicht vollst\u00e4ndig bepreist werden.'
}

interface RawSearchResults {
	date?: string
	connections?: RawConnection[]
	error?: unknown
}

const searchResults = async (
	transport: Transport,
	route: LeoRoute,
	isoDay: string,
	party: Array<{ name: string, cards: never[] }>,
	options: FareOptions,
): Promise<RawSearchResults | undefined> => {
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
				services: bikeServices(options),
				currency: 'EUR',
				locale: 'de',
			},
			query: QUERY,
		}),
	})
	if (response.status !== 200) {
		throw new Error(`Leo Express -> HTTP ${response.status}`)
	}
	const raw = JSON.parse(response.body) as { data?: { searchResults?: RawSearchResults } }
	return raw.data?.searchResults
}

interface PricedConnection extends RawConnection {
	departure: number
	arrival: number
	hash: string
	lines: Array<{ type?: string }>
}

const hasEuroTimes = (item: RawConnection): boolean =>
	Boolean(item.departure) && Boolean(item.arrival) && Boolean(item.hash) && item.currency === 'EUR'

const trainOnly = (lines: Array<{ type?: string }> | null | undefined): boolean =>
	Array.isArray(lines) && lines.length > 0 && lines.every(line => line.type === 'train')

const isPricedTrain = (item: RawConnection): item is PricedConnection =>
	hasEuroTimes(item) && trainOnly(item.lines)

const hasBookableCapacity = (capacity: unknown, partySize: number): boolean =>
	capacity === undefined ||
	(typeof capacity === 'number' && Number.isFinite(capacity) && capacity >= partySize && capacity > 0)

const positiveTotal = (total: unknown): total is number =>
	typeof total === 'number' && Number.isFinite(total) && total > 0

const connectionTrips = (
	route: LeoRoute,
	item: PricedConnection,
	wantedShorts: ReadonlySet<string>,
	partySize: number,
): OperatorTrip[] => {
	const departure = new Date(item.departure * 1000).toISOString()
	const arrival = new Date(item.arrival * 1000).toISOString()
	const classes = (item.classes ?? []).filter(travelClass =>
		(typeof travelClass.short === 'string' && wantedShorts.has(travelClass.short)) ||
		SLEEPER_CLASS.test(travelClass.name ?? ''))
	const trips: OperatorTrip[] = []
	for (const travelClass of classes) {
		const quote = item.class_info?.find(one => one.record_id === travelClass.id)
		if (!travelClass.id || !travelClass.name || !positiveTotal(quote?.total) ||
			!hasBookableCapacity(quote.capacity, partySize)) {
			continue
		}
		trips.push({
			id: `${item.hash}-${travelClass.id}`,
			providerId: LEO_ID,
			operator: 'Leo Express',
			departure,
			arrival,
			durationMs: Math.max(0, Date.parse(arrival) - Date.parse(departure)),
			price: Number(quote.total.toFixed(2)),
			changes: Math.max(0, item.lines.length - 1),
			departureStation: item.origin?.name ?? route.from.name,
			arrivalStation: item.destination?.name ?? route.to.name,
			departureStopId: item.origin?.id ?? route.from.id,
			arrivalStopId: item.destination?.id ?? route.to.id,
			className: `${travelClass.name} bei Leo Express`,
		})
	}
	return trips
}

const bookingLink = (route: OperatorRoute, isoDay: string, options: FareOptions): OperatorBookingLink => {
	if (!isRoute(route)) {
		return { href: '', precision: ROUTE_DAY }
	}
	const params = queryString({
		date: dateParam(isoDay),
		from: route.from.id,
		fromName: route.from.name,
		persons: encodedPersons(options),
		returnDate: '',
		services: JSON.stringify(bikeServices(options)),
		to: route.to.id,
		toName: route.to.name,
		toggleDiscounts: 'false',
	})
	return {
		href: `https://www.leoexpress.com/de/search-results?${params}`,
		precision: ROUTE_DAY,
	}
}

export const createLeoProvider = (transport: Transport): OperatorProvider => ({
	id: LEO_ID,
	name: 'Leo Express',
	products: ['EC_IC'],
	serves: leoRoute,

	blocks (options: FareOptions): OperatorBlocker | null {
		return persons(options) ? null : 'party'
	},

	blockReason,

	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(route)) {
			return []
		}
		const party = persons(options)
		if (!party) {
			return []
		}
		const result = await searchResults(transport, route, isoDay, party, options)
		if (!result || result.error || result.date !== isoDay) {
			return []
		}
		const wanted = options.firstClass ? FIRST_CLASS_SHORTS : SECOND_CLASS_SHORTS
		return (result.connections ?? [])
			.filter(isPricedTrain)
			.flatMap(item => connectionTrips(route, item, wanted, party.length))
	},

	bookingLink,
})
