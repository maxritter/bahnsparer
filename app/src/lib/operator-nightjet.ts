import {
	deduplicateNightjetTrips, NIGHTJET_NAME, parseNightjetOffers, viennaMidnightMs,
} from './operator-nightjet-parse.js'
import {
	NIGHTJET_EN_NUMBERS, NIGHTJET_ID, resolveNightjetRoute, type NightjetRoute,
} from './operator-nightjet-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Leg, Transport } from './types.js'

export { NIGHTJET_ID }

const OFFERS_BASE = 'https://www.nightjet.com/nj-booking-ocp/destinations/offers'
const BOOKING_BASE = 'https://www.nightjet.com/de/ticket-buchen/#/home'
const USER_AGENT = 'Bahnsparer fare comparison (https://bahnsparer.de)'
const ROUTE_DAY = 'route-day'

const isRoute = (route: OperatorRoute): route is NightjetRoute =>
	route.providerId === NIGHTJET_ID &&
	typeof (route as Partial<NightjetRoute>).from?.id === 'string' &&
	typeof (route as Partial<NightjetRoute>).to?.id === 'string' &&
	Array.isArray((route as Partial<NightjetRoute>).trains)

const supportedAdultAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 15 && age <= 99)

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) {
		return false
	}
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' && supportedAdultAge(traveller.age)
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) {
		return 'first-class'
	}
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const blockReason = (options: FareOptions, reason: OperatorBlocker): string => {
	if (reason === 'first-class') {
		return '\u00d6BB Nightjet bietet hier keinen vollst\u00e4ndigen 1.-Klasse-Vergleich.'
	}
	if (options.bikeCarriage) {
		return '\u00d6BB Nightjet liefert in dieser Abfrage keinen vollst\u00e4ndigen Fahrradpreis.'
	}
	return '\u00d6BB Nightjet kann hier nur eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
}

/**
 * Matches DB-listed legs operated by OeBB Nightjet (category NJ, Nightjet
 * operator name, or a verified Nightjet-sold EuroNight number). Unrelated EN
 * trains such as SJ/RDC EuroNight stay untouched.
 */
const matchesLeg = (leg: Leg): boolean => {
	const category = leg.category?.trim().toUpperCase() ?? ''
	if (category === 'NJ' || /nightjet/i.test(leg.operator ?? '')) {
		return true
	}
	const number = leg.number?.trim() ?? ''
	return category === 'EN' && number.length > 0 && NIGHTJET_EN_NUMBERS.has(number)
}

const offerUrl = (trainNumber: string, fromId: string, toId: string, startMs: number): string =>
	`${OFFERS_BASE}/${encodeURIComponent(trainNumber)}/${encodeURIComponent(fromId)}/` +
	`${encodeURIComponent(toId)}/${startMs}?forward=true`

const fetchDayTrips = async (
	transport: Transport,
	route: NightjetRoute,
	isoDay: string,
	startMs: number,
): Promise<OperatorTrip[]> => {
	const trips: OperatorTrip[] = []
	let firstError: unknown = null
	for (const train of route.trains) {
		try {
			const response = await transport({
				url: offerUrl(train.trainNumber, route.from.id, route.to.id, startMs),
				method: 'GET',
				headers: {
					Accept: 'application/json',
					'User-Agent': USER_AGENT,
				},
				body: null,
			})
			if (response.status !== 200) {
				throw new Error(`${NIGHTJET_NAME} -> HTTP ${response.status}`)
			}
			trips.push(...parseNightjetOffers(response.body, train, route, isoDay))
		} catch (error) {
			firstError ??= error
		}
	}
	if (trips.length === 0 && firstError !== null) {
		throw firstError
	}
	return deduplicateNightjetTrips(trips)
}

const bookingLink = (
	rawRoute: OperatorRoute,
	isoDay: string,
	options: FareOptions,
	trip?: OperatorTrip,
): OperatorBookingLink => {
	if (!isRoute(rawRoute) || blocker(options) !== null || viennaMidnightMs(isoDay) === null) {
		return { href: '', precision: ROUTE_DAY }
	}
	const from = trip?.providerId === NIGHTJET_ID && trip.departureStopId
		? trip.departureStopId
		: rawRoute.from.id
	const to = trip?.providerId === NIGHTJET_ID && trip.arrivalStopId
		? trip.arrivalStopId
		: rawRoute.to.id
	return {
		href: `${BOOKING_BASE}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${encodeURIComponent(isoDay)}`,
		precision: ROUTE_DAY,
	}
}

/** OeBB Nightjet's public Best-Price-Finder API, covering direct NJ and Nightjet-sold EN trains. */
export const createNightjetProvider = (transport: Transport): OperatorProvider => ({
	id: NIGHTJET_ID,
	name: NIGHTJET_NAME,
	role: 'operator',
	products: ['EC_IC', 'IR'],
	surfaces: { dayList: true, calendar: true, background: true },
	scanPolicy: { concurrency: 1, spacingMs: 600 },
	matchesLeg,
	serves: resolveNightjetRoute,
	blocks: blocker,
	blockReason,

	async day (rawRoute, isoDay, options): Promise<OperatorTrip[]> {
		if (!isRoute(rawRoute) || blocker(options) !== null) {
			return []
		}
		const startMs = viennaMidnightMs(isoDay)
		if (startMs === null) {
			return []
		}
		return fetchDayTrips(transport, rawRoute, isoDay, startMs)
	},

	bookingLink,
})
