import { resolveProviderStation } from './operator-route.js'
import {
	bookableOnDay, buildTrip, isOvernight, matchesRoute, priceClassesFrom, rawId, REGIOJET_ID,
	routesFrom, selectDetailQuote, type RawPriceClass, type RawRoute, type RegioJetRoute,
} from './operator-regiojet-parse.js'
import {
	REGIOJET_CONNECTIONS, REGIOJET_STATIONS, type RegioJetStationRecord,
} from './operator-regiojet-stations.generated.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Leg, Station, Transport, Traveller, TravellerType } from './types.js'

export { REGIOJET_ID } from './operator-regiojet-parse.js'

const SEARCH_ENDPOINT = 'https://brn-ybus-pubapi.sa.cz/restapi/routes/search/simple'
const DETAIL_BASE = 'https://brn-ybus-pubapi.sa.cz/restapi/routes'
const BOOKING_ORIGIN = 'https://regiojet.com/'
const USER_AGENT = 'Bahnsparer fare comparison (https://bahnsparer.de)'
const ROUTE_DAY = 'route-day'
const ATTENDED_CHILD = 'ATTENDED_CHILD'

const isRoute = (route: OperatorRoute): route is RegioJetRoute => route.providerId === REGIOJET_ID

const FIXED_TARIFFS: Partial<Record<TravellerType, string>> = {
	ERWACHSENER: 'REGULAR',
	SENIOR: 'ISIC',
	KLEINKIND: ATTENDED_CHILD,
}

const youthAge = (age: number): boolean => age >= 15 && age <= 26

const missingYouthAge = (traveller: Traveller): boolean =>
	traveller.type === 'JUGENDLICHER' && (traveller.age === undefined || !youthAge(traveller.age))

const tariff = (traveller: Traveller): string | null => {
	const fixed = FIXED_TARIFFS[traveller.type]
	if (fixed) {
		return fixed
	}
	if (traveller.type !== 'JUGENDLICHER' || traveller.age === undefined || !youthAge(traveller.age)) {
		return null
	}
	return traveller.age <= 17 ? 'CZECH_STUDENT_PASS_15' : 'REGULAR'
}

const pricedConfiguration = (options: FareOptions): boolean =>
	!options.bikeCarriage && options.travellers.length > 0

const tariffs = (options: FareOptions): string[] | null => {
	if (!pricedConfiguration(options)) {
		return null
	}
	const values = options.travellers.map(tariff)
	const known = values.filter((value): value is string => value !== null)
	if (known.length !== values.length || known.every(value => value === ATTENDED_CHILD)) {
		return null
	}
	return known
}

const query = (values: ReadonlyArray<readonly [string, string]>): string => values
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
	.join('&')

const requestQuery = (route: RegioJetRoute, isoDay: string, party: readonly string[]): string =>
	query([
		...party.map(value => ['tariffs', value] as const),
		['fromLocationId', route.from.id],
		['fromLocationType', 'STATION'],
		['toLocationId', route.to.id],
		['toLocationType', 'STATION'],
		['departureDate', isoDay],
	])

const detailQuery = (route: RegioJetRoute, party: readonly string[]): string =>
	query([
		['fromStationId', route.from.id],
		['toStationId', route.to.id],
		...party.map(value => ['tariffs', value] as const),
	])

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

const fetchDetailPriceClasses = async (
	transport: Transport,
	id: string,
	route: RegioJetRoute,
	party: readonly string[],
): Promise<RawPriceClass[]> => {
	const response = await transport({
		url: `${DETAIL_BASE}/${encodeURIComponent(id)}/simple?${detailQuery(route, party)}`,
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'User-Agent': USER_AGENT,
			'X-Currency': 'EUR',
			'X-Lang': 'de',
		},
		body: null,
	})
	if (response.status !== 200) {
		throw new Error(`RegioJet detail -> HTTP ${response.status}`)
	}
	return priceClassesFrom(response.body)
}

interface TripLookup {
	transport: Transport
	item: RawRoute
	route: RegioJetRoute
	isoDay: string
	party: readonly string[]
	firstClass: boolean
}

const tripFrom = async ({
	transport, item, route, isoDay, party, firstClass,
}: TripLookup): Promise<OperatorTrip | null> => {
	const id = rawId(item)
	if (!id || !matchesRoute(item, route) || !bookableOnDay(item, isoDay, party.length)) {
		return null
	}
	if (!firstClass && !isOvernight(item.departureTime, item.arrivalTime)) {
		return buildTrip({ id, item, route, price: item.priceFrom, seatIncluded: true })
	}
	const priceClasses = await fetchDetailPriceClasses(transport, id, route, party)
	const selected = selectDetailQuote(priceClasses, firstClass, party.length)
	if (!selected) {
		return null
	}
	return buildTrip({
		id,
		item,
		route,
		price: selected.price,
		className: selected.className,
		seatIncluded: selected.seatIncluded,
	})
}

const fetchSearchRoutes = async (
	transport: Transport,
	route: RegioJetRoute,
	isoDay: string,
	party: readonly string[],
): Promise<RawRoute[]> => {
	const response = await transport({
		url: `${SEARCH_ENDPOINT}?${requestQuery(route, isoDay, party)}`,
		method: 'GET',
		headers: {
			Accept: 'application/1.2.0+json',
			'User-Agent': USER_AGENT,
			'X-Currency': 'EUR',
			'X-Lang': 'de',
		},
		body: null,
	})
	if (response.status !== 200) {
		throw new Error(`RegioJet -> HTTP ${response.status}`)
	}
	return routesFrom(response.body)
}

const dayTrips = async (
	transport: Transport,
	rawRoute: OperatorRoute,
	isoDay: string,
	options: FareOptions,
): Promise<OperatorTrip[]> => {
	if (!isRoute(rawRoute)) {
		return []
	}
	const party = tariffs(options)
	if (!party) {
		return []
	}
	const trips: OperatorTrip[] = []
	let firstError: unknown = null
	for (const item of await fetchSearchRoutes(transport, rawRoute, isoDay, party)) {
		try {
			const trip = await tripFrom({
				transport, item, route: rawRoute, isoDay, party, firstClass: options.firstClass,
			})
			if (trip) {
				trips.push(trip)
			}
		} catch (error) {
			firstError ??= error
		}
	}
	if (trips.length === 0 && firstError !== null) {
		throw firstError
	}
	return trips
}

const matchesLeg = (leg: Leg): boolean => /regio\s*jet/i.test(leg.operator ?? '')

const regioJetRoute = (origin: Station, destination: Station): OperatorRoute | null => {
	const from = resolveProviderStation(origin, REGIOJET_STATIONS) as RegioJetStationRecord | null
	const to = resolveProviderStation(destination, REGIOJET_STATIONS) as RegioJetStationRecord | null
	if (!from || !to || from.id === to.id || !REGIOJET_CONNECTIONS[from.cityId]?.includes(to.cityId)) {
		return null
	}
	const route: RegioJetRoute = { providerId: REGIOJET_ID, from, to }
	return route
}

const hasTraveller = (options: FareOptions, type: TravellerType): boolean =>
	options.travellers.some(traveller => traveller.type === type)

// Checked in order; the first matching rule names why the party is blocked.
const BLOCK_REASONS: ReadonlyArray<{ applies: (options: FareOptions) => boolean, reason: string }> = [
	{
		applies: options => options.bikeCarriage,
		reason: 'RegioJet liefert in dieser Abfrage keinen vollst\u00e4ndigen Fahrradpreis.',
	},
	{
		applies: options => hasTraveller(options, 'KIND'),
		reason: 'RegioJet trennt Kinder von 6 bis 14 Jahren in zwei Altersgruppen, die hier nicht eindeutig bepreist werden k\u00f6nnen.',
	},
	{
		applies: options => hasTraveller(options, 'HUND'),
		reason: 'RegioJet liefert in dieser Abfrage keinen vollst\u00e4ndigen Hundepreis.',
	},
	{
		applies: options => options.travellers.some(missingYouthAge),
		reason: 'F\u00fcr Reisende von 15 bis 26 Jahren fehlt eine g\u00fcltige Altersangabe.',
	},
]

const blockReason = (options: FareOptions): string =>
	BLOCK_REASONS.find(rule => rule.applies(options))?.reason ??
	'Diese Reisegruppe kann bei RegioJet nicht vollst\u00e4ndig bepreist werden.'

const bookingLink = (rawRoute: OperatorRoute, isoDay: string, options: FareOptions): OperatorBookingLink => {
	if (!isRoute(rawRoute) || !tariffs(options)) {
		return { href: '', precision: ROUTE_DAY }
	}
	return { href: bookingHref(rawRoute, isoDay, options), precision: ROUTE_DAY }
}

/** RegioJet's anonymous official-web search, limited to exact direct train trips. */
export const createRegioJetProvider = (transport: Transport): OperatorProvider => ({
	id: REGIOJET_ID,
	name: 'RegioJet',
	role: 'operator',
	products: ['EC_IC'],
	surfaces: { dayList: true, calendar: true, background: true },
	scanPolicy: { concurrency: 1, spacingMs: 1000 },
	matchesLeg,
	serves: regioJetRoute,

	blocks (options: FareOptions): OperatorBlocker | null {
		return tariffs(options) ? null : 'party'
	},

	blockReason,

	day: (rawRoute, isoDay, options) => dayTrips(transport, rawRoute, isoDay, options),

	bookingLink,
})
