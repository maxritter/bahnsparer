import { resolveProviderStation } from './operator-route.js'
import {
	REGIOJET_CONNECTIONS, REGIOJET_STATIONS, type RegioJetStationRecord,
} from './operator-regiojet-stations.generated.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Leg, Station, Transport, Traveller } from './types.js'

export const REGIOJET_ID = 'regiojet'

const SEARCH_ENDPOINT = 'https://brn-ybus-pubapi.sa.cz/restapi/routes/search/simple'
const BOOKING_ORIGIN = 'https://regiojet.com/'
const USER_AGENT = 'Bahnsparer fare comparison (https://bahnsparer.de)'

interface RegioJetRoute extends OperatorRoute {
	from: RegioJetStationRecord
	to: RegioJetStationRecord
}

interface RawRoute {
	id?: string | number
	departureStationId?: number
	arrivalStationId?: number
	departureTime?: string
	arrivalTime?: string
	freeSeatsCount?: number
	priceFrom?: number
	vehicleTypes?: string[]
	transfersCount?: number
}

const isRoute = (route: OperatorRoute): route is RegioJetRoute => route.providerId === REGIOJET_ID

const tariff = (traveller: Traveller): string | null => {
	if (traveller.type === 'ERWACHSENER') return 'REGULAR'
	if (traveller.type === 'SENIOR') return 'ISIC'
	if (traveller.type === 'KLEINKIND') return 'ATTENDED_CHILD'
	if (traveller.type !== 'JUGENDLICHER' || traveller.age === undefined ||
		traveller.age < 15 || traveller.age > 26) return null
	return traveller.age <= 17 ? 'CZECH_STUDENT_PASS_15' : 'REGULAR'
}

const tariffs = (options: FareOptions): string[] | null => {
	if (options.firstClass || options.bikeCarriage || options.travellers.length === 0) return null
	const values = options.travellers.map(tariff)
	if (values.some(value => value === null) || values.every(value => value === 'ATTENDED_CHILD')) return null
	return values as string[]
}

const query = (values: ReadonlyArray<readonly [string, string]>): string => values
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
	.join('&')

const requestQuery = (route: RegioJetRoute, isoDay: string, fareOptions: FareOptions): string | null => {
	const party = tariffs(fareOptions)
	if (!party) return null
	return query([
		...party.map(value => ['tariffs', value] as const),
		['fromLocationId', route.from.id],
		['fromLocationType', 'STATION'],
		['toLocationId', route.to.id],
		['toLocationType', 'STATION'],
		['departureDate', isoDay],
	])
}

const bookingHref = (route: RegioJetRoute, isoDay: string, options: FareOptions): string => {
	const party = tariffs(options) ?? []
	return `${BOOKING_ORIGIN}?${query([
		['departureDate', isoDay],
		...party.map(value => ['tariffs', value] as const),
		['fromLocationId', route.from.id],
		['fromLocationType', 'STATION'],
		['toLocationId', route.to.id],
		['toLocationType', 'STATION'],
	])}`
}

const validInstant = (value: unknown): value is string =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

const tripFrom = (
	item: RawRoute,
	route: RegioJetRoute,
	isoDay: string,
): OperatorTrip | null => {
	const id = typeof item.id === 'string' || typeof item.id === 'number' ? String(item.id) : ''
	if (!id || item.departureStationId !== Number(route.from.id) ||
		item.arrivalStationId !== Number(route.to.id) || item.transfersCount !== 0 ||
		!Array.isArray(item.vehicleTypes) || item.vehicleTypes.length !== 1 ||
		item.vehicleTypes[0] !== 'TRAIN' || typeof item.freeSeatsCount !== 'number' ||
		item.freeSeatsCount <= 0 || typeof item.priceFrom !== 'number' ||
		!Number.isFinite(item.priceFrom) || item.priceFrom <= 0 ||
		!validInstant(item.departureTime) || !validInstant(item.arrivalTime) ||
		item.departureTime.slice(0, 10) !== isoDay) return null
	const departure = item.departureTime
	const arrival = item.arrivalTime
	const durationMs = Date.parse(arrival) - Date.parse(departure)
	if (durationMs <= 0) return null
	return {
		id,
		providerId: REGIOJET_ID,
		operator: 'RegioJet',
		departure,
		arrival,
		durationMs,
		price: Number(item.priceFrom.toFixed(2)),
		changes: 0,
		departureStation: route.from.name,
		arrivalStation: route.to.name,
		departureStopId: route.from.id,
		arrivalStopId: route.to.id,
	}
}

const matchesLeg = (leg: Leg): boolean => /regio\s*jet/i.test(leg.operator ?? '')

/** RegioJet's anonymous official-web search, limited to exact direct train trips. */
export const createRegioJetProvider = (transport: Transport): OperatorProvider => ({
	id: REGIOJET_ID,
	name: 'RegioJet',
	role: 'operator',
	surfaces: { dayList: true, calendar: true, background: true },
	scanPolicy: { concurrency: 1, spacingMs: 1_000 },
	matchesLeg,

	serves (origin: Station, destination: Station): OperatorRoute | null {
		const from = resolveProviderStation(origin, REGIOJET_STATIONS) as RegioJetStationRecord | null
		const to = resolveProviderStation(destination, REGIOJET_STATIONS) as RegioJetStationRecord | null
		if (!from || !to || from.id === to.id || !REGIOJET_CONNECTIONS[from.cityId]?.includes(to.cityId)) return null
		const route: RegioJetRoute = { providerId: REGIOJET_ID, from, to }
		return route
	},

	blocks (options: FareOptions): OperatorBlocker | null {
		if (options.firstClass) return 'first-class'
		return tariffs(options) ? null : 'party'
	},

	blockReason (options) {
		if (options.firstClass) return 'RegioJet kann hier derzeit nur die 2. Klasse vollst\u00e4ndig bepreisen.'
		if (options.bikeCarriage) return 'RegioJet liefert in dieser Abfrage keinen vollst\u00e4ndigen Fahrradpreis.'
		if (options.travellers.some(traveller => traveller.type === 'KIND')) {
			return 'RegioJet trennt Kinder von 6 bis 14 Jahren in zwei Altersgruppen, die hier nicht eindeutig bepreist werden k\u00f6nnen.'
		}
		if (options.travellers.some(traveller => traveller.type === 'HUND')) {
			return 'RegioJet liefert in dieser Abfrage keinen vollst\u00e4ndigen Hundepreis.'
		}
		if (options.travellers.some(traveller => traveller.type === 'JUGENDLICHER' &&
			(traveller.age === undefined || traveller.age < 15 || traveller.age > 26))) {
			return 'F\u00fcr Reisende von 15 bis 26 Jahren fehlt eine g\u00fcltige Altersangabe.'
		}
		return 'Diese Reisegruppe kann bei RegioJet nicht vollst\u00e4ndig bepreist werden.'
	},

	async day (rawRoute, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(rawRoute)) return []
		const params = requestQuery(rawRoute, isoDay, options)
		if (!params) return []
		const response = await transport({
			url: `${SEARCH_ENDPOINT}?${params}`,
			method: 'GET',
			headers: {
				Accept: 'application/1.2.0+json',
				'User-Agent': USER_AGENT,
				'X-Currency': 'EUR',
				'X-Lang': 'de',
			},
			body: null,
		})
		if (response.status !== 200) throw new Error(`RegioJet -> HTTP ${response.status}`)
		let parsed: { routes?: RawRoute[] }
		try {
			parsed = JSON.parse(response.body) as { routes?: RawRoute[] }
		} catch {
			throw new Error('RegioJet -> invalid JSON')
		}
		if (!Array.isArray(parsed.routes)) throw new Error('RegioJet -> invalid response')
		return parsed.routes
			.map(item => tripFrom(item, rawRoute, isoDay))
			.filter((trip): trip is OperatorTrip => trip !== null)
	},

	bookingLink (rawRoute, isoDay, options) {
		if (!isRoute(rawRoute) || !tariffs(options)) return { href: '', precision: 'route-day' }
		return { href: bookingHref(rawRoute, isoDay, options), precision: 'route-day' }
	},
})
