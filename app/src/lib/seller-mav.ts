import {
	sellerItinerariesMatch, sellerStationsMatch, type SellerItinerary, type SellerStationIdentity,
} from './seller-match.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import { mavCodeFromIdentifiers } from './provider-network.js'
import type { Transport } from './types.js'

export const MAV_SELLER_ID = 'mav'
export const MAV_OFFER_ENDPOINT =
	'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest'

const MAV_ORIGIN = 'https://jegy.mav.hu'
const MAV_REFERER = `${MAV_ORIGIN}/`
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STATION_CODE = /^\d{9}$/

/** One exact MAV station code resolved from a stable station identity. */
export interface MavStationRecord {
	code: string
	name: string
}

/** A resolver result proving that a controlled MAV WebView restored this fare. */
export interface MavExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Evidence handed to the controlled same-origin MAV checkout resolver. */
export interface MavExactBookingContext {
	sessionId: string
	request: SellerQuoteRequest
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

/** Restore one exact MAV fare inside the controlled same-origin WebView session. */
export type MavExactBookingResolver = (
	context: MavExactBookingContext,
) => Promise<MavExactBookingLink | null>

/** Dependencies for MAV's anonymous international full-ticket quote flow. */
export interface MavSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): MavStationRecord | null
	resolveExactBooking: MavExactBookingResolver
	randomUuid?: () => string
}

/** The two official price fields retained without substituting ECB conversion. */
export interface MavCheckoutEvidence {
	checkout: { amount: number, currency: 'HUF', field: 'amountInDefaultCurrency' }
	native: { amount: number, currency: 'EUR', field: 'amount' }
}

/** A MAV quote carrying its original checkout-currency evidence. */
export interface MavSellerFareQuote extends SellerFareQuote {
	mavCheckoutEvidence: MavCheckoutEvidence
}

interface JsonSuccess {
	ok: true
	data: unknown
}

interface JsonFailure {
	ok: false
	failure: SellerProviderFailure
}

type JsonResult = JsonSuccess | JsonFailure

interface PreparedLeg {
	origin: MavStationRecord
	destination: MavStationRecord
}

interface PreparedRequest {
	origin: MavStationRecord
	destination: MavStationRecord
	legs: PreparedLeg[]
	departure: string
}

interface PreflightSuccess {
	blocker: null
	prepared: PreparedRequest
}

interface PreflightFailure {
	blocker: SellerProviderBlocker
	prepared: null
}

type Preflight = PreflightSuccess | PreflightFailure

interface ParsedTicket {
	fareId: string
	fareName: string
	serviceId: string
	nativeEur: number
	checkoutHuf: number
	trainDependent: boolean
	refundable: boolean
	placeReservationNeeded: boolean
	validFrom: string
	validTo: string
}

interface ParsedItinerary {
	itinerary: SellerItinerary
	operatorCodes: string[]
}

interface QuoteDraft {
	quote: Omit<MavSellerFareQuote, 'booking'>
	context: MavExactBookingContext
}

type ParseResult =
	| { kind: 'valid', draft: QuoteDraft }
	| { kind: 'unsupported' }
	| { kind: 'invalid' }

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string): boolean => {
	if (!ISO_INSTANT.test(value) || !Number.isFinite(Date.parse(value))) return false
	const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value)
	if (!parts) return false
	const expected = parts.slice(1, 7).map(part => Number(part ?? '0'))
	const local = new Date(Date.UTC(
		expected[0] ?? 0, (expected[1] ?? 1) - 1, expected[2] ?? 0,
		expected[3] ?? 0, expected[4] ?? 0, expected[5] ?? 0,
	))
	return local.getUTCFullYear() === expected[0] && local.getUTCMonth() + 1 === expected[1] &&
		local.getUTCDate() === expected[2] && local.getUTCHours() === expected[3] &&
		local.getUTCMinutes() === expected[4] && local.getUTCSeconds() === expected[5]
}

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const stationRecord = (value: MavStationRecord | null): MavStationRecord | null =>
	value && typeof value.code === 'string' && typeof value.name === 'string' &&
	STATION_CODE.test(value.code) && value.name.trim().length > 0
		? { code: value.code, name: value.name.trim() }
		: null

const resolvedStation = (
	resolveStation: MavSellerProviderOptions['resolveStation'],
	station: SellerStationIdentity,
): MavStationRecord | null => {
	try {
		return stationRecord(resolveStation(station))
	} catch {
		return null
	}
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 27 && traveller.age <= 64)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const prepareRequest = (
	request: SellerQuoteRequest,
	resolveStation: MavSellerProviderOptions['resolveStation'],
): Preflight => {
	if (!validIsoDay(request.isoDay)) {
		return { blocker: { code: 'day', reason: null }, prepared: null }
	}
	if (request.travelClass !== 'second') {
		return { blocker: { code: 'travel-class', reason: null }, prepared: null }
	}
	if (!oneSupportedAdult(request)) {
		return { blocker: { code: 'party', reason: null }, prepared: null }
	}
	if (request.bikeCarriage) {
		return { blocker: { code: 'add-on', reason: null }, prepared: null }
	}
	const origin = resolvedStation(resolveStation, request.origin)
	const destination = resolvedStation(resolveStation, request.destination)
	if (!origin || !destination) {
		return { blocker: { code: 'route', reason: null }, prepared: null }
	}
	if (request.itinerary.legs.length === 0 || request.itinerary.legs.some(leg => leg.mode !== 'rail')) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	const first = request.itinerary.legs[0]
	const last = request.itinerary.legs.at(-1)
	if (!first || !last || !sellerStationsMatch(first.origin, request.origin) ||
		!sellerStationsMatch(last.destination, request.destination)) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}

	const legs: PreparedLeg[] = []
	for (let index = 0; index < request.itinerary.legs.length; index += 1) {
		const leg = request.itinerary.legs[index]
		if (!leg?.origin || !leg.destination || !leg.departure || !validInstant(leg.departure) ||
			!leg.arrival || !validInstant(leg.arrival) || !stringValue(leg.trainCategory) ||
			!stringValue(leg.trainNumber) || !Number.isFinite(Date.parse(leg.departure)) ||
			!Number.isFinite(Date.parse(leg.arrival)) || Date.parse(leg.arrival) <= Date.parse(leg.departure)) {
			return { blocker: { code: 'itinerary', reason: null }, prepared: null }
		}
		const legOrigin = resolvedStation(resolveStation, leg.origin)
		const legDestination = resolvedStation(resolveStation, leg.destination)
		if (!legOrigin || !legDestination) {
			return { blocker: { code: 'itinerary', reason: null }, prepared: null }
		}
		if (index > 0) {
			const previous = request.itinerary.legs[index - 1]
			if (!previous || !sellerStationsMatch(previous.destination, leg.origin) ||
				!previous.arrival || Date.parse(previous.arrival) > Date.parse(leg.departure)) {
				return { blocker: { code: 'itinerary', reason: null }, prepared: null }
			}
		}
		legs.push({ origin: legOrigin, destination: legDestination })
	}

	if (legs[0]?.origin.code !== origin.code || legs.at(-1)?.destination.code !== destination.code) {
		return { blocker: { code: 'route', reason: null }, prepared: null }
	}
	if (!first.departure || first.departure.slice(0, 10) !== request.isoDay) {
		return { blocker: { code: 'day', reason: null }, prepared: null }
	}
	return { blocker: null, prepared: { origin, destination, legs, departure: first.departure } }
}

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

const offsetMinutes = (instant: string): number | null => {
	const match = instant.match(/(Z|([+-])(\d{2}):(\d{2}))$/)
	if (!match) return null
	if (match[1] === 'Z') return 0
	if (!match[2] || !match[3] || !match[4]) return null
	const minutes = Number(match[3]) * 60 + Number(match[4])
	return match[2] === '+' ? minutes : -minutes
}

const shiftedInstant = (instant: string, minutes: number): string | null => {
	if (!validInstant(instant)) return null
	const offset = offsetMinutes(instant)
	const parsed = Date.parse(instant)
	if (offset === null || !Number.isFinite(parsed)) return null
	const local = new Date(parsed + (offset + minutes) * 60_000)
	if (!Number.isFinite(local.getTime())) return null
	const suffix = instant.endsWith('Z') ? 'Z' : instant.slice(-6)
	return `${local.toISOString().slice(0, 19)}${suffix}`
}

const requestBody = (prepared: PreparedRequest): Record<string, unknown> | null => {
	const travelReturnDate = shiftedInstant(prepared.departure, 30)
	if (!travelReturnDate) return null
	return {
		offerkind: '4',
		startStationCode: prepared.origin.code,
		innerStationsCodes: prepared.legs.slice(0, -1).map(leg => leg.destination.code),
		endStationCode: prepared.destination.code,
		modalities: [100],
		passangers: [{
			passengerCount: 1,
			passengerId: 0,
			customerTypeKey: '44',
			customerDiscountsKeys: [],
		}],
		isOneWayTicket: true,
		isTravelEndTime: false,
		isSupplementaryTicketsOnly: false,
		hasHungaryPass: false,
		travelStartDate: prepared.departure,
		travelReturnDate,
		selectedServices: [50],
		selectedSearchServices: ['BUDAPESTI_HELYI_KOZLEKEDESSEL'],
		eszkozSzamok: [],
		isOfDetailedSearch: false,
		isFromTimeTable: false,
	}
}

const looksLikeAccessBlock = (body: string): boolean =>
	/access (?:was )?denied|access policy|session could not be established|hozz\u00e1f\u00e9r\u00e9si szab\u00e1lyzat/i.test(body)

const looksLikeChallenge = (body: string): boolean =>
	/captcha|recaptcha|verify you are human|cloudflare|akamai/i.test(body)

const postOffer = async (
	transport: Transport,
	sessionId: string,
	body: Record<string, unknown>,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: MAV_OFFER_ENDPOINT,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/plain, */*',
				'Content-Type': 'application/json; charset=UTF-8',
				Language: 'en',
				Origin: MAV_ORIGIN,
				Referer: MAV_REFERER,
				'User-Agent': BROWSER_USER_AGENT,
				UserSessionId: JSON.stringify(sessionId),
			},
			body: JSON.stringify(body),
		})
	} catch {
		return { ok: false, failure: { code: 'network', retryable: true, message: null } }
	}
	if (response.status === 429) {
		return { ok: false, failure: { code: 'rate-limited', retryable: true, message: null } }
	}
	if (looksLikeAccessBlock(response.body)) {
		return { ok: false, failure: { code: 'blocked', retryable: false, message: null } }
	}
	if (looksLikeChallenge(response.body)) {
		return { ok: false, failure: { code: 'challenge', retryable: false, message: null } }
	}
	if (response.status === 401 || response.status === 403) {
		return { ok: false, failure: { code: 'blocked', retryable: false, message: null } }
	}
	if (response.status >= 500) {
		return { ok: false, failure: { code: 'network', retryable: true, message: null } }
	}
	if (response.status !== 200) {
		return { ok: false, failure: { code: 'invalid-response', retryable: false, message: null } }
	}
	let data: unknown
	try {
		data = JSON.parse(response.body) as unknown
	} catch {
		return { ok: false, failure: { code: 'invalid-response', retryable: false, message: null } }
	}
	return { ok: true, data }
}

const stringArray = (value: unknown): string[] | null => {
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return null
	return value as string[]
}

const currencyIs = (value: unknown, expected: 'EUR' | 'HUF'): boolean => {
	const currency = objectValue(value)
	if (!currency) return false
	const codes = [currency.key, currency.name, currency.uicCode]
		.filter((code): code is string => typeof code === 'string' && code.trim().length > 0)
		.map(code => code.trim())
	return codes.length > 0 && codes.every(code => code === expected)
}

const pricesEqual = (left: number, right: number): boolean => Math.abs(left - right) < 0.005

const ticketPrice = (
	value: unknown,
): { nativeEur: number, checkoutHuf: number } | null => {
	const price = objectValue(value)
	const nativeEur = finiteNumber(price?.amount)
	const checkoutHuf = integer(price?.amountInDefaultCurrency)
	if (nativeEur === null || nativeEur <= 0 || checkoutHuf === null || checkoutHuf <= 0 ||
		!currencyIs(price?.currency, 'EUR')) return null
	return { nativeEur, checkoutHuf }
}

const exchangedPrice = (value: unknown): number | null => {
	const price = objectValue(value)
	const amount = integer(price?.amount)
	const amountInDefaultCurrency = integer(price?.amountInDefaultCurrency)
	return amount !== null && amount > 0 && amount === amountInDefaultCurrency &&
		currencyIs(price?.currency, 'HUF')
		? amount
		: null
}

/**
 * Whether M\u00c1V's passenger label names an adult.
 *
 * The label is localized per product - "Adult" on START Europa DE and
 * "FELN\u0150TT/ADULT" on START Europa AT, measured 2026-09-02 - so it is matched
 * on M\u00c1V's own word for it rather than on one exact spelling. Dropping the
 * check altogether would accept a child or senior total as an adult fare.
 */
const adultLabel = (value: unknown): boolean => {
	const label = stringValue(value)
	return label !== null && /^(?:adult|feln\u0151tt\/adult)$/i.test(label)
}

/**
 * One ticket of an offer, or null when it is not a full-fare adult single.
 *
 * The passenger label is localized per product, so the parser accepts the two
 * measured adult words rather than one exact spelling. The numeric passenger,
 * amount and empty discount fields still have to prove one undiscounted adult.
 */
const parsedTicket = (value: unknown, sameOfferId: number): ParsedTicket | null => {
	const raw = objectValue(value)
	if (!raw || integer(raw.sameOfferId) !== sameOfferId || integer(raw.passengerId) !== 0 ||
		integer(raw.amount) !== 1 || stringValue(raw.carClassNumber) !== '2' ||
		booleanValue(raw.requiredPassCard) !== false || booleanValue(raw.seasonTicket) !== false ||
		booleanValue(raw.isInternational) !== true || stringValue(raw.direction) !== 'OneWay' ||
		raw.discountName !== '' || !adultLabel(raw.customerTypeDiscountName) ||
		!Array.isArray(raw.clientDiscounts) ||
		raw.clientDiscounts.length !== 0 || !Array.isArray(raw.clientDiscount) || raw.clientDiscount.length !== 0) {
		return null
	}
	const fareId = stringValue(raw.offerId)
	const fareName = stringValue(raw.name)
	const serviceId = stringValue(raw.serviceId)
	const serverServiceInformation = stringValue(raw.serverServiceInformation)
	const takeover = stringArray(raw.takeOverModes)
	const gross = ticketPrice(raw.grossPrice)
	const discounted = ticketPrice(raw.discountedGrossPrice)
	const unit = ticketPrice(raw.grossUnitPrice)
	const checkout = exchangedPrice(raw.grossPriceExchanged)
	const checkoutUnit = exchangedPrice(raw.grossUnitPriceExchanged)
	const trainDependent = booleanValue(raw.trainDependent)
	const refundable = booleanValue(raw.refundable)
	const placeReservationNeeded = booleanValue(raw.placeReservationNeeded)
	const validFrom = stringValue(raw.offerValidFrom)
	const validTo = stringValue(raw.offerValidTo)
	if (!fareId || !fareName || !serviceId || !serverServiceInformation || !takeover ||
		!takeover.some(mode => mode === 'Mobile' || mode === 'HomePrinted') || !gross || !discounted || !unit ||
		checkout === null || checkoutUnit === null || trainDependent === null || refundable === null ||
		placeReservationNeeded === null || !validFrom || !validTo || !validInstant(validFrom) ||
		!validInstant(validTo) || !pricesEqual(gross.nativeEur, discounted.nativeEur) ||
		!pricesEqual(gross.nativeEur, unit.nativeEur) || gross.checkoutHuf !== discounted.checkoutHuf ||
		gross.checkoutHuf !== unit.checkoutHuf || gross.checkoutHuf !== checkout || checkout !== checkoutUnit) {
		return null
	}
	return {
		fareId,
		fareName,
		serviceId,
		nativeEur: gross.nativeEur,
		checkoutHuf: checkout,
		trainDependent,
		refundable,
		placeReservationNeeded,
		validFrom,
		validTo,
	}
}

const returnedStationCode = (value: unknown): string | null => {
	const station = objectValue(value)
	const code = stringValue(station?.code)
	return code && STATION_CODE.test(code) ? code : null
}

/**
 * The train kind M\u00c1V shows for a leg.
 *
 * Measured 2026-09-02 on Berlin Hbf -> Budapest-Keleti: the German ICE leg
 * carries `name: "ICE"` and no `sortName`, while the EC and railjet legs carry
 * both. Requiring the short name dropped every offer that crosses Germany.
 */
const trainKindName = (trainKind: Record<string, unknown> | null): string | null =>
	stringValue(trainKind?.sortName) ?? stringValue(trainKind?.name)

const routeItinerary = (
	raw: Record<string, unknown>,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): { kind: 'valid', parsed: ParsedItinerary } | { kind: 'unsupported' | 'invalid' } => {
	const details = objectValue(raw.details)
	if (!details || !Array.isArray(details.routes) || details.routes.length === 0) return { kind: 'invalid' }
	interface ReturnedRoute {
		originCode: string
		destinationCode: string
		departure: string
		arrival: string
		category: string | null
		number: string | null
		trainId: string | null
		operatorCode: string | null
		modalityCode: number | null
	}
	const routes: ReturnedRoute[] = []
	for (const value of details.routes) {
		const route = objectValue(value)
		const train = objectValue(route?.trainDetails)
		const trainKind = objectValue(train?.trainKind)
		const modality = objectValue(train?.modality)
		const originCode = returnedStationCode(route?.startStation)
		const destinationCode = returnedStationCode(route?.destionationStation)
		const departure = stringValue(objectValue(route?.departure)?.time)
		const arrival = stringValue(objectValue(route?.arrival)?.time)
		if (!route || !train || !originCode || !destinationCode || !departure || !arrival ||
			!validInstant(departure) || !validInstant(arrival) || Date.parse(arrival) < Date.parse(departure)) {
			return { kind: 'invalid' }
		}
		routes.push({
			originCode,
			destinationCode,
			departure,
			arrival,
			category: trainKindName(trainKind),
			number: stringValue(train.trainNumber),
			trainId: stringValue(train.trainId),
			operatorCode: stringValue(train.kozlekedesiTarsasagKod),
			modalityCode: integer(modality?.code),
		})
	}
	if (routes[0]?.originCode !== prepared.origin.code ||
		routes.at(-1)?.destinationCode !== prepared.destination.code) return { kind: 'unsupported' }
	for (let index = 1; index < routes.length; index += 1) {
		const previous = routes[index - 1]
		const current = routes[index]
		if (!previous || !current || previous.destinationCode !== current.originCode ||
			Date.parse(current.departure) < Date.parse(previous.arrival)) return { kind: 'invalid' }
	}
	const railIndexes: number[] = []
	for (let index = 0; index < routes.length; index += 1) {
		const route = routes[index]
		if (!route) return { kind: 'invalid' }
		const trainFields = [route.category, route.number, route.trainId]
		const actualTrain = trainFields.every(field => field !== null)
		// The link M\u00c1V runs no train on, named by the absence of every train
		// identity rather than by a duration - see operator-mav.ts.
		const pseudoSegment = trainFields.every(field => field === null) &&
			route.operatorCode === null && route.modalityCode === null
		if (!actualTrain && !pseudoSegment) return { kind: 'invalid' }
		if (actualTrain) {
			if (route.modalityCode !== 100 || !route.operatorCode) return { kind: 'unsupported' }
			railIndexes.push(index)
		}
	}
	if (railIndexes.length !== request.itinerary.legs.length ||
		railIndexes.length !== prepared.legs.length) return { kind: 'invalid' }
	const legs: SellerItinerary['legs'][number][] = []
	const operatorCodes: string[] = []
	for (let index = 0; index < railIndexes.length; index += 1) {
		const rawIndex = railIndexes[index]
		const route = rawIndex === undefined ? null : routes[rawIndex]
		const requested = request.itinerary.legs[index]
		const resolved = prepared.legs[index]
		if (!route || !requested || !resolved || !route.category || !route.number ||
			!route.operatorCode) return { kind: 'invalid' }
		const previousRail = index === 0 ? -1 : railIndexes[index - 1] ?? -1
		const nextRail = index + 1 < railIndexes.length ? railIndexes[index + 1] ?? routes.length : routes.length
		const originBoundary = routes.slice(previousRail + 1, rawIndex + 1)
			.some(segment => segment.originCode === resolved.origin.code ||
				segment.destinationCode === resolved.origin.code)
		const destinationBoundary = routes.slice(rawIndex, nextRail)
			.some(segment => segment.originCode === resolved.destination.code ||
				segment.destinationCode === resolved.destination.code)
		if (!originBoundary || !destinationBoundary) return { kind: 'unsupported' }
		legs.push({
			mode: 'rail',
			origin: requested.origin,
			destination: requested.destination,
			departure: route.departure,
			arrival: route.arrival,
			trainCategory: route.category,
			trainNumber: route.number,
		})
		operatorCodes.push(route.operatorCode)
	}

	const itinerary = { legs }
	return sellerItinerariesMatch(itinerary, request.itinerary)
		? { kind: 'valid', parsed: { itinerary, operatorCodes } }
		: { kind: 'unsupported' }
}

const inclusiveValidity = (
	from: string,
	to: string,
): SellerFareTerms['validity'] | null => {
	const fromDay = from.slice(0, 10)
	const toDay = to.slice(0, 10)
	if (!validIsoDay(fromDay) || !validIsoDay(toDay)) return null
	const fromMs = Date.parse(`${fromDay}T00:00:00Z`)
	const toMs = Date.parse(`${toDay}T00:00:00Z`)
	if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return null
	const days = Math.round((toMs - fromMs) / 86_400_000) + 1
	return days === 1 ? { kind: 'day' } : { kind: 'period', days }
}

const termsForTickets = (tickets: ParsedTicket[]): SellerFareTerms | null => {
	const binding = new Set(tickets.map(ticket => ticket.trainDependent))
	const refunds = new Set(tickets.map(ticket => ticket.refundable))
	if (binding.size !== 1 || refunds.size !== 1) return null
	const trainDependent = tickets[0]?.trainDependent
	const refundable = tickets[0]?.refundable
	const primary = tickets.find(ticket => ticket.serviceId === '50')
	if (trainDependent === undefined || refundable === undefined || !primary) return null
	const validity = trainDependent
		? { kind: 'itinerary' as const }
		: inclusiveValidity(primary.validFrom, primary.validTo)
	if (!validity) return null
	const hasReservation = tickets.some(ticket => ticket.serviceId === '62')
	const needsReservation = tickets.some(ticket => ticket.placeReservationNeeded)
	if (hasReservation !== needsReservation) return null
	return {
		trainBinding: trainDependent ? 'bound' : 'unbound',
		validity,
		refund: refundable ? 'permitted-with-fee' : 'not-permitted',
		exchange: refundable ? 'permitted-with-fee' : 'not-permitted',
		seatReservation: hasReservation ? 'included' : 'not-included',
		localTransit: 'not-included',
	}
}

const finalRoutePrice = (
	raw: Record<string, unknown>,
): { nativeEur: number, checkoutHuf: number } | null => {
	if (!Array.isArray(raw.travelClasses)) return null
	const second = raw.travelClasses.filter(value => stringValue(objectValue(value)?.name) === '2')
	if (second.length !== 1) return null
	return ticketPrice(objectValue(second[0])?.price)
}

const parseRoute = (
	value: unknown,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	sessionId: string,
): ParseResult => {
	const raw = objectValue(value)
	if (!raw) return { kind: 'invalid' }
	const itinerary = routeItinerary(raw, request, prepared)
	if (itinerary.kind !== 'valid') return itinerary
	const topDeparture = stringValue(objectValue(raw.departure)?.time)
	const topArrival = stringValue(objectValue(raw.arrival)?.time)
	const requestedLastArrival = request.itinerary.legs.at(-1)?.arrival
	if (!topDeparture || !topArrival || !requestedLastArrival || !validInstant(topDeparture) ||
		!validInstant(topArrival)) return { kind: 'invalid' }
	if (Date.parse(topDeparture) !== Date.parse(prepared.departure) ||
		Date.parse(topArrival) !== Date.parse(requestedLastArrival)) return { kind: 'unsupported' }
	if (integer(raw.transfersCount) !== request.itinerary.legs.length - 1 ||
		booleanValue(raw.domesticSeasonTicket) !== false || booleanValue(raw.hungaryPass) !== false ||
		booleanValue(raw.onlyForRegisteredUser) !== false || booleanValue(raw.orderDisabled) !== false ||
		booleanValue(raw.pricingFailed) !== false || stringValue(raw.direction) !== 'OneWay') {
		return { kind: 'unsupported' }
	}

	const sameOfferId = integer(raw.sameOfferId)
	const offerIdentity = stringValue(raw.offerIdentity)
	const serializedOfferData = stringValue(raw.serializedOfferData)
	const details = objectValue(raw.details)
	const finalPrice = finalRoutePrice(raw)
	if (sameOfferId === null || !offerIdentity || !serializedOfferData || !details ||
		!Array.isArray(details.tickets) || details.tickets.length === 0 || !finalPrice) return { kind: 'invalid' }
	// An offer that carries no ticket is a different M\u00c1V product, not a broken
	// response. Measured 2026-09-02 on Wien Hbf -> Budapest-Keleti: two of seven
	// offers were reservation-only (serviceId 62) for the very train whose
	// 13 EUR ticket was another offer, and reading them as broken failed the
	// whole day for a corridor M\u00c1V genuinely sells. Past this point the offer
	// IS a ticket, so anything that then fails to add up stays a hard failure.
	const serviceIds = details.tickets.map(ticket => stringValue(objectValue(ticket)?.serviceId))
	if (serviceIds.some(id => id === null)) return { kind: 'invalid' }
	if (serviceIds.some(id => id !== '50' && id !== '62')) return { kind: 'unsupported' }
	if (serviceIds.filter(id => id === '50').length !== 1) {
		// No ticket at all is a reservation-only offer; more than one is a shape
		// this parser has never seen and must not price.
		return serviceIds.some(id => id === '50') ? { kind: 'invalid' } : { kind: 'unsupported' }
	}
	const tickets = details.tickets.map(ticket => parsedTicket(ticket, sameOfferId))
	if (tickets.some(ticket => ticket === null)) return { kind: 'invalid' }
	const completeTickets = tickets as ParsedTicket[]
	const primary = completeTickets.filter(ticket => ticket.serviceId === '50')
	if (primary.length !== 1) return { kind: 'invalid' }
	const nativeTotal = completeTickets.reduce((sum, ticket) => sum + ticket.nativeEur, 0)
	const checkoutTotal = completeTickets.reduce((sum, ticket) => sum + ticket.checkoutHuf, 0)
	if (!pricesEqual(nativeTotal, finalPrice.nativeEur) || checkoutTotal !== finalPrice.checkoutHuf) {
		return { kind: 'invalid' }
	}
	const terms = termsForTickets(completeTickets)
	if (!terms) return { kind: 'invalid' }
	const fare = primary[0]
	if (!fare) return { kind: 'invalid' }
	const operators = [...new Set(itinerary.parsed.operatorCodes)].map(code => ({
		id: `mav-company:${code}`,
		name: code,
	}))
	const evidence: MavCheckoutEvidence = {
		checkout: { amount: finalPrice.checkoutHuf, currency: 'HUF', field: 'amountInDefaultCurrency' },
		native: { amount: finalPrice.nativeEur, currency: 'EUR', field: 'amount' },
	}
	const quote: Omit<MavSellerFareQuote, 'booking'> = {
		id: `${MAV_SELLER_ID}-${sameOfferId}-${fare.fareId}`,
		providerId: MAV_SELLER_ID,
		seller: { id: MAV_SELLER_ID, name: 'M\u00c1V' },
		operators,
		fareName: fare.fareName,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: itinerary.parsed.itinerary,
		total: { amount: finalPrice.checkoutHuf, currency: 'HUF' },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: 'included',
			requiredAddOns: terms.seatReservation === 'included' ? 'included' : 'none',
		},
		terms,
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
		mavCheckoutEvidence: evidence,
	}
	return {
		kind: 'valid',
		draft: {
			quote,
			context: {
				sessionId,
				request,
				offerIdentity,
				serializedOfferData,
				fareId: fare.fareId,
				checkoutHuf: finalPrice.checkoutHuf,
				nativeEur: finalPrice.nativeEur,
				rawRoute: raw,
			},
		},
	}
}

const mavIdentifier = (station: SellerStationIdentity | null): string | null => {
	return station ? mavCodeFromIdentifiers(station.identifiers) : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const automatedBookingMatches = (
	href: string,
	context: MavExactBookingContext,
): boolean => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (!state || state.providerId !== MAV_SELLER_ID || !state.handoffToken ||
		state.isoDay !== context.request.isoDay || state.travelClass !== context.request.travelClass ||
		state.fareId !== context.fareId || state.originId !== mavIdentifier(context.request.origin) ||
		state.destinationId !== mavIdentifier(context.request.destination)) return false
	const expected = context.request.itinerary.legs.filter(leg => leg.mode === 'rail')
	if (state.legs.length !== expected.length || expected.length === 0) return false
	return state.legs.every((leg, index) => {
		const requestLeg = expected[index]
		return Boolean(requestLeg && leg.originId === mavIdentifier(requestLeg.origin) &&
			leg.destinationId === mavIdentifier(requestLeg.destination) &&
			leg.departure === requestLeg.departure && leg.arrival === requestLeg.arrival &&
			requestLeg.trainCategory && requestLeg.trainNumber &&
			normalizedTrain(leg.trainCategory) === normalizedTrain(requestLeg.trainCategory) &&
			leg.trainNumber === requestLeg.trainNumber)
	})
}

const exactInternalBooking = (
	value: MavExactBookingLink | null,
	context: MavExactBookingContext,
): value is MavExactBookingLink => {
	if (!value || typeof value.href !== 'string' || value.precision !== 'fare' ||
		value.automation !== 'same-origin-webview') return false
	const href = value.href.trim()
	return automatedBookingMatches(href, context)
}

/** MAV's fail-closed exact international full-ticket seller. */
export const createMavSellerProvider = (options: MavSellerProviderOptions): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		prepareRequest(request, options.resolveStation).blocker

	return {
		id: MAV_SELLER_ID,
		name: 'M\u00c1V',
		blocks,

		async quotes (request): Promise<SellerQuoteResult> {
			const checked = prepareRequest(request, options.resolveStation)
			if (checked.blocker) return { kind: 'success', quotes: [] }
			let sessionId: string
			try {
				sessionId = (options.randomUuid ?? defaultRandomUuid)()
			} catch {
				return failure('unsupported-response', false)
			}
			if (!UUID_V4.test(sessionId)) return failure('unsupported-response', false)
			const body = requestBody(checked.prepared)
			if (!body) return failure('unsupported-response', false)
			const response = await postOffer(options.transport, sessionId, body)
			if (!response.ok) return { kind: 'failure', failure: response.failure }
			const root = objectValue(response.data)
			if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
				return failure('invalid-response', false)
			}
			if (root.warningMessages.length > 0) return failure('incomplete-response', false)
			if (root.route.length === 0) return { kind: 'success', quotes: [] }

			const parsed = root.route.map(route => parseRoute(route, request, checked.prepared, sessionId))
			const valid = parsed.filter((result): result is Extract<ParseResult, { kind: 'valid' }> =>
				result.kind === 'valid')
			if (valid.length === 0) {
				return parsed.some(result => result.kind === 'invalid')
					? failure('incomplete-response', false)
					: { kind: 'success', quotes: [] }
			}

			const seen = new Set<string>()
			const drafts = valid.filter(result => {
				const key = result.draft.quote.id
				if (seen.has(key)) return false
				seen.add(key)
				return true
			})
			const quotes: MavSellerFareQuote[] = []
			for (const { draft } of drafts) {
				let booking: MavExactBookingLink | null
				try {
					booking = await options.resolveExactBooking(draft.context)
				} catch {
					return failure('network', true)
				}
				if (!exactInternalBooking(booking, draft.context)) return failure('unsupported-response', false)
				quotes.push({
					...draft.quote,
					booking: { href: booking.href.trim(), precision: booking.precision },
				})
			}
			return { kind: 'success', quotes }
		},
	}
}
