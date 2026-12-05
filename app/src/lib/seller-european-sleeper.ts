import {
	sellerStationsMatch, type SellerStationIdentity,
} from './seller-match.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'

export const EUROPEAN_SLEEPER_SELLER_ID = 'european-sleeper'
export const EUROPEAN_SLEEPER_SEARCH_ENDPOINT =
	'https://europeansleeperprod-api.azurewebsites.net/api/search/trains'
export const EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT =
	'https://europeansleeperprod-api.azurewebsites.net/api/search/availability'

const BOOKING_ORIGIN = 'https://booking.europeansleeper.eu'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const STATION_ID = /^\d{7}$/
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/
const ROUTE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** A booking-search station plus every actual stop it may map to on the selected date. */
export interface EuropeanSleeperStationRecord {
	searchId: string
	actualIds: readonly string[]
	name: string
}

/** A verified fare-bound handoff prepared by the local European Sleeper flow. */
export interface EuropeanSleeperExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Read-only quote evidence retained for a fresh exact handoff. */
export interface EuropeanSleeperExactBookingContext {
	request: SellerQuoteRequest
	searchRequest: EuropeanSleeperSearchRequest
	routeId: string
	trainNumber: string
	travelDate: string
	departureTime: string
	arrivalTime: string
	actualFromLocationId: string
	actualToLocationId: string
	placeTypeKey: 'seat-second-class'
	fareId: 'easy-night'
	fareName: 'Easy Night'
	totalEur: number
}

export type EuropeanSleeperExactBookingResolver = (
	context: EuropeanSleeperExactBookingContext,
) => Promise<EuropeanSleeperExactBookingLink | null>

/** Dependencies for European Sleeper's anonymous read-only seller API. */
export interface EuropeanSleeperSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): EuropeanSleeperStationRecord | null
	resolveExactBooking: EuropeanSleeperExactBookingResolver
}

export interface EuropeanSleeperSearchRequest {
	fromLocationId: string
	toLocationId: string
	departureDate: string
	passengerTypes: [72]
	bicycleCount: 0
	petsCount: 0
}

interface PreparedRequest {
	origin: EuropeanSleeperStationRecord
	destination: EuropeanSleeperStationRecord
	search: EuropeanSleeperSearchRequest
}

interface ParsedTrip {
	routeId: string
	trainNumber: string
	travelDate: string
	departureTime: string
	arrivalTime: string
	actualFromLocationId: string
	actualToLocationId: string
}

type JsonResult =
	| { ok: true, data: unknown }
	| { ok: false, failure: SellerProviderFailure }

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string | null): value is string =>
	value !== null && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const localMinute = (value: string | null): string | null =>
	value && validInstant(value) ? value.slice(0, 16) : null

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const responseFailure = (status: number, body: string): SellerProviderFailure => {
	if (status === 429) return { code: 'rate-limited', retryable: true, message: null }
	if (status === 401 || status === 403) {
		return {
			code: /captcha|access denied|verify you are human|challenge/i.test(body) ? 'challenge' : 'blocked',
			retryable: false,
			message: null,
		}
	}
	if (status >= 500) return { code: 'network', retryable: true, message: null }
	return { code: 'invalid-response', retryable: false, message: null }
}

const requestJson = async (
	transport: Transport,
	url: string,
	body: object,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en-GB,en;q=0.9',
				'Content-Type': 'application/json',
				Origin: BOOKING_ORIGIN,
				Referer: `${BOOKING_ORIGIN}/`,
				'User-Agent': BROWSER_USER_AGENT,
			},
			body: JSON.stringify(body),
		})
	} catch {
		return { ok: false, failure: { code: 'network', retryable: true, message: null } }
	}
	if (response.status !== 200) return { ok: false, failure: responseFailure(response.status, response.body) }
	try {
		return { ok: true, data: JSON.parse(response.body) as unknown }
	} catch {
		return { ok: false, failure: { code: 'invalid-response', retryable: false, message: null } }
	}
}

const stationRecord = (
	value: EuropeanSleeperStationRecord | null,
): EuropeanSleeperStationRecord | null => {
	if (!value || !STATION_ID.test(value.searchId) || !stringValue(value.name) ||
		!Array.isArray(value.actualIds) || value.actualIds.length === 0 ||
		value.actualIds.some(id => !STATION_ID.test(id))) return null
	return {
		searchId: value.searchId,
		actualIds: [...new Set(value.actualIds)],
		name: value.name.trim(),
	}
}

const resolvedStation = (
	resolve: EuropeanSleeperSellerProviderOptions['resolveStation'],
	station: SellerStationIdentity,
): EuropeanSleeperStationRecord | null => {
	try {
		return stationRecord(resolve(station))
	} catch {
		return null
	}
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 12 && traveller.age <= 99)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const prepareRequest = (
	request: SellerQuoteRequest,
	resolve: EuropeanSleeperSellerProviderOptions['resolveStation'],
): { blocker: SellerProviderBlocker | null, prepared: PreparedRequest | null } => {
	if (!validIsoDay(request.isoDay)) return { blocker: { code: 'day', reason: null }, prepared: null }
	if (request.travelClass !== 'second') {
		return { blocker: { code: 'travel-class', reason: null }, prepared: null }
	}
	if (!oneSupportedAdult(request)) return { blocker: { code: 'party', reason: null }, prepared: null }
	if (request.bikeCarriage) return { blocker: { code: 'add-on', reason: null }, prepared: null }
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination || origin.searchId === destination.searchId) {
		return { blocker: { code: 'route', reason: null }, prepared: null }
	}
	if (request.itinerary.legs.length !== 1) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	const leg = request.itinerary.legs[0]
	if (!leg || leg.mode !== 'rail' || !leg.origin || !leg.destination ||
		!validInstant(leg.departure) || !validInstant(leg.arrival) ||
		Date.parse(leg.arrival) <= Date.parse(leg.departure) ||
		leg.departure.slice(0, 10) !== request.isoDay ||
		!stringValue(leg.trainCategory) || !stringValue(leg.trainNumber) ||
		!sellerStationsMatch(leg.origin, request.origin) ||
		!sellerStationsMatch(leg.destination, request.destination)) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	return {
		blocker: null,
		prepared: {
			origin,
			destination,
			search: {
				fromLocationId: origin.searchId,
				toLocationId: destination.searchId,
				departureDate: request.isoDay,
				passengerTypes: [72],
				bicycleCount: 0,
				petsCount: 0,
			},
		},
	}
}

const actualLocation = (
	trip: Record<string, unknown>,
	key: 'alternativeFromId' | 'alternativeToId',
	fallback: string,
): string | null => {
	const detour = objectValue(trip.detourInfo)
	const mapped = detour ? stringValue(detour[key]) : null
	const value = mapped ?? fallback
	return STATION_ID.test(value) ? value : null
}

const parseTrip = (
	data: unknown,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): { valid: boolean, trip: ParsedTrip | null } => {
	const root = objectValue(data)
	if (!root || !Array.isArray(root.routeSearchResults)) return { valid: false, trip: null }
	const leg = request.itinerary.legs[0]
	if (!leg) return { valid: false, trip: null }
	const matches: ParsedTrip[] = []
	for (const groupValue of root.routeSearchResults) {
		const group = objectValue(groupValue)
		if (!group || !Array.isArray(group.searchResultOutward) ||
			!Array.isArray(group.searchResultReturn)) return { valid: false, trip: null }
		for (const resultValue of group.searchResultOutward) {
			const result = objectValue(resultValue)
			if (!result) return { valid: false, trip: null }
			if (result.trip === null) continue
			const trip = objectValue(result.trip)
			const routeId = stringValue(result.routeId)
			const departureTime = stringValue(result.departureDateTime)
			const trainNumber = trip && stringValue(trip.trainNumber)
			const travelDate = trip && stringValue(trip.travelDate)
			const arrivalTime = trip && stringValue(trip.arrivalTime)
			const fromLocationId = trip && stringValue(trip.fromLocationId)
			const toLocationId = trip && stringValue(trip.toLocationId)
			const bookable = trip && booleanValue(trip.bookable)
			if (!trip || !routeId || !ROUTE_ID.test(routeId) || !departureTime ||
				!LOCAL_DATE_TIME.test(departureTime) || !trainNumber || !travelDate ||
				!validIsoDay(travelDate) || !arrivalTime || !LOCAL_DATE_TIME.test(arrivalTime) ||
				!fromLocationId || !toLocationId || bookable === null ||
				!Array.isArray(trip.passengerTypes) || trip.passengerTypes.length !== 1 ||
				trip.passengerTypes[0] !== 72 || finiteNumber(trip.bicycleCount) !== 0) {
				return { valid: false, trip: null }
			}
			const actualFromLocationId = actualLocation(trip, 'alternativeFromId', fromLocationId)
			const actualToLocationId = actualLocation(trip, 'alternativeToId', toLocationId)
			if (!bookable || travelDate !== request.isoDay ||
				fromLocationId !== prepared.origin.searchId || toLocationId !== prepared.destination.searchId ||
				!actualFromLocationId || !actualToLocationId ||
				!prepared.origin.actualIds.includes(actualFromLocationId) ||
				!prepared.destination.actualIds.includes(actualToLocationId) ||
				departureTime.slice(0, 16) !== localMinute(leg.departure) ||
				arrivalTime.slice(0, 16) !== localMinute(leg.arrival) ||
				trainNumber.replace(/^0+/, '') !== leg.trainNumber?.trim().replace(/^0+/, '')) continue
			matches.push({
				routeId,
				trainNumber,
				travelDate,
				departureTime,
				arrivalTime,
				actualFromLocationId,
				actualToLocationId,
			})
		}
	}
	return { valid: true, trip: matches.length === 1 ? matches[0] ?? null : null }
}

const fareTerms = (): SellerFareTerms => ({
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'included',
	localTransit: 'not-included',
})

const availabilityFare = (
	data: unknown,
	prepared: PreparedRequest,
	trip: ParsedTrip,
): number | null => {
	const root = objectValue(data)
	const result = root && objectValue(root.availabilityResult)
	const availability = result && objectValue(result.availability)
	if (!availability || !Array.isArray(availability.priceClasses) ||
		!Array.isArray(availability.sections)) return null
	const requestedOrigin = stringValue(availability.requestedDepartureStationId)
	const requestedDestination = stringValue(availability.requestedArrivalStationId)
	const actualOrigin = stringValue(availability.departureStationId)
	const actualDestination = stringValue(availability.arrivalStationId)
	const departure = stringValue(availability.departureTime)
	const arrival = stringValue(availability.arrivalTime)
	if (requestedOrigin !== prepared.origin.searchId || requestedDestination !== prepared.destination.searchId ||
		actualOrigin !== trip.actualFromLocationId || actualDestination !== trip.actualToLocationId ||
		!departure || !arrival || !LOCAL_DATE_TIME.test(departure) || !LOCAL_DATE_TIME.test(arrival) ||
		departure.slice(0, 16) !== trip.departureTime.slice(0, 16) ||
		arrival.slice(0, 16) !== trip.arrivalTime.slice(0, 16)) return null
	const classes = availability.priceClasses.map(objectValue)
	if (classes.some(value => value === null)) return null
	const matching = classes.filter(value => stringValue(value?.placeTypeKey) === 'seat-second-class')
	if (matching.length !== 1) return null
	const priceClass = matching[0]
	if (!priceClass || booleanValue(priceClass.bookable) !== true || !Array.isArray(priceClass.fareTypes)) {
		return null
	}
	const fares = priceClass.fareTypes.map(objectValue)
	if (fares.some(value => value === null)) return null
	const easy = fares.filter(value => stringValue(value?.id) === 'easy-night')
	if (easy.length !== 1) return null
	const fare = easy[0]
	const prices = fare && objectValue(fare.prices)
	const amount = prices && finiteNumber(prices.eur)
	const classPrices = objectValue(priceClass.prices)
	const classAmount = classPrices && finiteNumber(classPrices.eur)
	const seats = fare && finiteNumber(fare.availableSeats)
	if (!fare || booleanValue(fare.bookable) !== true || amount === null || amount <= 0 ||
		amount > 10_000 || classAmount !== amount || seats === null || seats < 1) return null
	return Number(amount.toFixed(2))
}

const quotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	options: EuropeanSleeperSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const search = await requestJson(options.transport, EUROPEAN_SLEEPER_SEARCH_ENDPOINT, prepared.search)
	if (!search.ok) return { kind: 'failure', failure: search.failure }
	const parsed = parseTrip(search.data, request, prepared)
	if (!parsed.valid) return failure('invalid-response', false)
	if (!parsed.trip) return { kind: 'success', quotes: [] }
	const availabilityRequest = {
		trainRouteId: parsed.trip.routeId,
		fromLocationId: prepared.search.fromLocationId,
		toLocationId: prepared.search.toLocationId,
		passengerTypes: prepared.search.passengerTypes,
		trainNumber: parsed.trip.trainNumber,
		travelDate: parsed.trip.travelDate,
		bicycleCount: 0,
	}
	const availability = await requestJson(
		options.transport,
		EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT,
		availabilityRequest,
	)
	if (!availability.ok) return { kind: 'failure', failure: availability.failure }
	const totalEur = availabilityFare(availability.data, prepared, parsed.trip)
	if (totalEur === null) return { kind: 'success', quotes: [] }
	const context: EuropeanSleeperExactBookingContext = {
		request,
		searchRequest: prepared.search,
		routeId: parsed.trip.routeId,
		trainNumber: parsed.trip.trainNumber,
		travelDate: parsed.trip.travelDate,
		departureTime: parsed.trip.departureTime,
		arrivalTime: parsed.trip.arrivalTime,
		actualFromLocationId: parsed.trip.actualFromLocationId,
		actualToLocationId: parsed.trip.actualToLocationId,
		placeTypeKey: 'seat-second-class',
		fareId: 'easy-night',
		fareName: 'Easy Night',
		totalEur,
	}
	let booking: EuropeanSleeperExactBookingLink | null
	try {
		booking = await options.resolveExactBooking(context)
	} catch {
		booking = null
	}
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return { kind: 'success', quotes: [] }
	}
	const quote: SellerFareQuote = {
		id: `${EUROPEAN_SLEEPER_SELLER_ID}:${parsed.trip.routeId}:seat-second-class:easy-night`,
		providerId: EUROPEAN_SLEEPER_SELLER_ID,
		seller: { id: EUROPEAN_SLEEPER_SELLER_ID, name: 'European Sleeper' },
		operators: [{ id: EUROPEAN_SLEEPER_SELLER_ID, name: 'European Sleeper' }],
		fareName: 'Easy Night - Sitzplatz',
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: request.itinerary,
		total: { amount: totalEur, currency: 'EUR' },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: 'included',
			requiredAddOns: 'included',
		},
		terms: fareTerms(),
		discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applied' },
		booking,
	}
	return { kind: 'success', quotes: [quote] }
}

/** Create European Sleeper's read-only exact-fare quote provider. */
export const createEuropeanSleeperSellerProvider = (
	options: EuropeanSleeperSellerProviderOptions,
): SellerQuoteProvider => ({
	id: EUROPEAN_SLEEPER_SELLER_ID,
	name: 'European Sleeper',
	blocks (request) {
		return prepareRequest(request, options.resolveStation).blocker
	},
	async quotes (request) {
		const preflight = prepareRequest(request, options.resolveStation)
		if (!preflight.prepared) {
			return failure('unsupported-response', false)
		}
		return quotes(request, preflight.prepared, options)
	},
})
