import { resolveProviderStation } from './operator-route.js'
import {
	REGIOJET_CONNECTIONS, REGIOJET_STATIONS, type RegioJetStationRecord,
} from './operator-regiojet-stations.generated.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Leg, Station, Transport, Traveller, TravellerType } from './types.js'

export const REGIOJET_ID = 'regiojet'

const SEARCH_ENDPOINT = 'https://brn-ybus-pubapi.sa.cz/restapi/routes/search/simple'
const DETAIL_BASE = 'https://brn-ybus-pubapi.sa.cz/restapi/routes'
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
	bookable?: boolean
}

interface RawPriceClass {
	seatClassKey?: string
	price?: number
	freeSeatsCount?: number
	bookable?: boolean
	tariffs?: unknown[]
}

const ROUTE_DAY = 'route-day'
const ATTENDED_CHILD = 'ATTENDED_CHILD'
const BUSINESS_CLASS_KEYS = new Set(['C2', 'TRAIN_BUSINESS'])
const COUCHETTE_PREFIX = 'TRAIN_COUCHETTE_'
const BUSINESS_CLASS_LABEL = 'Business'
const COUCHETTE_LABEL = 'Liegewagen'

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

const validInstant = (value: unknown): value is string =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

interface CheckedRoute extends RawRoute {
	departureTime: string
	arrivalTime: string
	priceFrom: number
}

const rawId = (item: RawRoute): string =>
	typeof item.id === 'string' || typeof item.id === 'number' ? String(item.id) : ''

const singleTrain = (vehicleTypes: unknown): boolean =>
	Array.isArray(vehicleTypes) && vehicleTypes.length === 1 && vehicleTypes[0] === 'TRAIN'

const servesStations = (item: RawRoute, route: RegioJetRoute): boolean =>
	item.departureStationId === Number(route.from.id) && item.arrivalStationId === Number(route.to.id)

const directTrain = (item: RawRoute): boolean =>
	item.transfersCount === 0 && singleTrain(item.vehicleTypes)

const hasEnoughSeats = (count: unknown, partySize: number): boolean =>
	typeof count === 'number' && Number.isFinite(count) && count >= partySize && count > 0

const positivePrice = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0

const departsOnDay = (item: RawRoute, isoDay: string): boolean =>
	validInstant(item.departureTime) && validInstant(item.arrivalTime) &&
	item.departureTime.slice(0, 10) === isoDay

const matchesRoute = (item: RawRoute, route: RegioJetRoute): boolean =>
	servesStations(item, route) && directTrain(item)

const bookableOnDay = (item: RawRoute, isoDay: string, partySize: number): item is CheckedRoute =>
	item.bookable !== false &&
	hasEnoughSeats(item.freeSeatsCount, partySize) &&
	positivePrice(item.priceFrom) &&
	departsOnDay(item, isoDay)

const isOvernight = (departure: string, arrival: string): boolean =>
	departure.slice(0, 10) !== arrival.slice(0, 10)

const buildTrip = (
	id: string,
	item: CheckedRoute,
	route: RegioJetRoute,
	price: number,
	className: string | undefined,
	seatIncluded: boolean,
): OperatorTrip | null => {
	const durationMs = Date.parse(item.arrivalTime) - Date.parse(item.departureTime)
	if (durationMs <= 0) {
		return null
	}
	return {
		id,
		providerId: REGIOJET_ID,
		operator: 'RegioJet',
		departure: item.departureTime,
		arrival: item.arrivalTime,
		durationMs,
		price: Number(price.toFixed(2)),
		changes: 0,
		departureStation: route.from.name,
		arrivalStation: route.to.name,
		departureStopId: route.from.id,
		arrivalStopId: route.to.id,
		...(className ? { className } : {}),
		...(seatIncluded ? { seatIncluded: true } : {}),
	}
}

const priceClassesFrom = (body: string): RawPriceClass[] => {
	let parsed: { priceClasses?: unknown }
	try {
		parsed = JSON.parse(body) as { priceClasses?: unknown }
	} catch {
		throw new Error('RegioJet -> invalid JSON')
	}
	if (!Array.isArray(parsed.priceClasses)) {
		throw new TypeError('RegioJet -> invalid detail response')
	}
	return parsed.priceClasses as RawPriceClass[]
}

const isBookableClass = (entry: RawPriceClass, partySize: number): entry is RawPriceClass & {
	seatClassKey: string
	price: number
} =>
	typeof entry.seatClassKey === 'string' &&
	entry.seatClassKey.length > 0 &&
	entry.bookable === true &&
	hasEnoughSeats(entry.freeSeatsCount, partySize) &&
	positivePrice(entry.price) &&
	(!Array.isArray(entry.tariffs) || entry.tariffs.length === partySize)

const cheapestPriceClass = (
	classes: ReadonlyArray<RawPriceClass & { seatClassKey: string, price: number }>,
): { price: number, seatClassKey: string } | null => {
	let best: { price: number, seatClassKey: string } | null = null
	for (const entry of classes) {
		if (best === null || entry.price < best.price) {
			best = { price: entry.price, seatClassKey: entry.seatClassKey }
		}
	}
	return best
}

const isWomenOnlyClass = (key: string): boolean => /FOR_WOMEN/i.test(key)
const isCouchetteClass = (key: string): boolean => key.startsWith(COUCHETTE_PREFIX)
const isBusinessClass = (key: string): boolean => BUSINESS_CLASS_KEYS.has(key)

const selectDetailQuote = (
	priceClasses: readonly RawPriceClass[],
	firstClass: boolean,
	partySize: number,
): { price: number, className?: string, seatIncluded: boolean } | null => {
	const available = priceClasses.filter(entry => isBookableClass(entry, partySize))
	if (firstClass) {
		const business = cheapestPriceClass(available.filter(entry => isBusinessClass(entry.seatClassKey)))
		return business ? { price: business.price, className: BUSINESS_CLASS_LABEL, seatIncluded: true } : null
	}
	const seats = available.filter(entry =>
		!isBusinessClass(entry.seatClassKey) &&
		!isCouchetteClass(entry.seatClassKey) &&
		!isWomenOnlyClass(entry.seatClassKey))
	const cheapestSeat = cheapestPriceClass(seats)
	if (cheapestSeat) {
		return { price: cheapestSeat.price, seatIncluded: true }
	}
	const couchettes = available.filter(entry =>
		isCouchetteClass(entry.seatClassKey) && !isWomenOnlyClass(entry.seatClassKey))
	const cheapestCouchette = cheapestPriceClass(couchettes)
	return cheapestCouchette ? { price: cheapestCouchette.price, className: COUCHETTE_LABEL, seatIncluded: false } : null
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

const tripFrom = async (
	transport: Transport,
	item: RawRoute,
	route: RegioJetRoute,
	isoDay: string,
	party: readonly string[],
	firstClass: boolean,
): Promise<OperatorTrip | null> => {
	const id = rawId(item)
	if (!id || !matchesRoute(item, route) || !bookableOnDay(item, isoDay, party.length)) {
		return null
	}
	if (!firstClass && !isOvernight(item.departureTime, item.arrivalTime)) {
		return buildTrip(id, item, route, item.priceFrom, undefined, true)
	}
	const priceClasses = await fetchDetailPriceClasses(transport, id, route, party)
	const selected = selectDetailQuote(priceClasses, firstClass, party.length)
	if (!selected) {
		return null
	}
	return buildTrip(id, item, route, selected.price, selected.className, selected.seatIncluded)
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

const routesFrom = (body: string): RawRoute[] => {
	let parsed: { routes?: RawRoute[] }
	try {
		parsed = JSON.parse(body) as { routes?: RawRoute[] }
	} catch {
		throw new Error('RegioJet -> invalid JSON')
	}
	if (!Array.isArray(parsed.routes)) {
		throw new TypeError('RegioJet -> invalid response')
	}
	return parsed.routes
}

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

	async day (rawRoute, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(rawRoute)) {
			return []
		}
		const party = tariffs(options)
		if (!party) {
			return []
		}
		const response = await transport({
			url: `${SEARCH_ENDPOINT}?${requestQuery(rawRoute, isoDay, party)}`,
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
		const trips: OperatorTrip[] = []
		let firstError: unknown = null
		for (const item of routesFrom(response.body)) {
			try {
				const trip = await tripFrom(transport, item, rawRoute, isoDay, party, options.firstClass)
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
	},

	bookingLink,
})
