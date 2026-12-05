import {
	sellerStationsMatch, type SellerStationIdentity,
} from './seller-match.js'
import {
	parseAutomatedSellerCheckoutLink,
} from './seller-checkout-link.js'
import type {
	ReservationBooking, ReservationProvider, ReservationRequest,
} from './reservation-providers.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'

export const OEBB_SELLER_ID = 'oebb'

const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const SAFE_TEXT = /^[^<>\u0000-\u001f]{1,180}$/
const CONNECTION_ID = /^[a-f0-9]{64}$/i
const FARE_ID = /^[a-f0-9]{32}$/i
const OEBB_API_ORIGIN = 'https://shop.oebbtickets.at'
const TOKEN_ENDPOINT = `${OEBB_API_ORIGIN}/api/domain/v1/anonymousToken`
const INIT_ENDPOINT = `${OEBB_API_ORIGIN}/api/domain/v1/initUserData`
const TRAVEL_ACTIONS_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v2/travelActions`
const TIMETABLE_ENDPOINT = `${OEBB_API_ORIGIN}/api/hafas/v4/timetable`
const PRICES_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v1/prices`
const OFFERS_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v6/offers`

/** Exact station data measured in the official OEBB shop. */
export interface OebbStationRecord {
	/** Number submitted to the shop search (a stop or a meta station). */
	searchNumber: number
	/** Exact EVA returned on the priced connection endpoint. */
	eva: number
	name: string
	meta: string
	latitude: number
	longitude: number
}

/** One direct rail leg proven independently by the OEBB timetable and offer APIs. */
export interface OebbExactLegEvidence {
	originEva: number
	destinationEva: number
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** One separately bookable seat reservation proven in the final offer payload. */
export interface OebbReservationOnlyEvidence {
	offerId: string
	travelClass: 'second'
	amountEur: number
}

/** Sanitized final-fare evidence. Tokens, cookies and raw API payloads never leave the resolver. */
export interface OebbExactFareEvidence {
	connectionId: string
	fareId: string
	fareName: string
	flexibility: 'NON-FLEX' | 'FLEX'
	total: { amount: number, currency: 'EUR' }
	legs: readonly OebbExactLegEvidence[]
	terms: SellerFareTerms
	optionalSeatPriceEur: number
	reservationOnly: OebbReservationOnlyEvidence
	booking: {
		href: string
		precision: 'fare'
		automation: 'same-origin-webview'
	}
}

export type OebbExactFareResolution =
	| { kind: 'success', fares: readonly OebbExactFareEvidence[] }
	| { kind: 'failure', failure: SellerProviderFailure }

/** Scope passed to either a direct native resolver or the isolated same-origin fallback. */
export interface OebbExactFareContext {
	request: SellerQuoteRequest
	origin: OebbStationRecord
	destination: OebbStationRecord
	leg: {
		origin: OebbStationRecord
		destination: OebbStationRecord
		departure: string
		arrival: string
		trainCategory: string
		trainNumber: string
	}
}

export type OebbExactFareResolver = (
	context: OebbExactFareContext,
) => Promise<OebbExactFareResolution>

export interface OebbSellerProviderOptions {
	resolveStation (station: SellerStationIdentity): OebbStationRecord | null
	resolveExactFares: OebbExactFareResolver
}

export type OebbFareWithoutBooking = Omit<OebbExactFareEvidence, 'booking'>

/** Bind one newly proven fare to the provider-neutral automatic checkout store. */
export type OebbExactBookingResolver = (
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
) => Promise<OebbExactFareEvidence['booking'] | null>

export interface OebbDirectFareResolverOptions {
	transport: Transport
	resolveExactBooking: OebbExactBookingResolver
	randomPassengerId?: () => number
}

export interface OebbReservationBookingContext {
	request: ReservationRequest
	fareContext: OebbExactFareContext
	evidence: OebbReservationOnlyEvidence
}

export type OebbReservationBookingResolver = (
	context: OebbReservationBookingContext,
) => Promise<ReservationBooking | null>

export interface OebbExactReservationQuote {
	connectionId: string
	leg: OebbExactLegEvidence
	evidence: OebbReservationOnlyEvidence
}

export type OebbExactReservationResolution =
	| { kind: 'success', reservation: OebbExactReservationQuote | null }
	| { kind: 'failure', failure: SellerProviderFailure }

export type OebbExactReservationResolver = (
	context: OebbExactFareContext,
) => Promise<OebbExactReservationResolution>

export interface OebbDirectReservationResolverOptions {
	transport: Transport
	randomPassengerId?: () => number
}

export interface OebbReservationProviderOptions {
	resolveStation (extId: string, name: string): OebbStationRecord | null
	resolveExactReservation: OebbExactReservationResolver
	resolveExactBooking: OebbReservationBookingResolver
}

interface PreparedRequest {
	context: OebbExactFareContext
}

type Preflight =
	| { blocker: null, prepared: PreparedRequest }
	| { blocker: SellerProviderBlocker, prepared: null }

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string): boolean =>
	ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const validStation = (value: OebbStationRecord | null): value is OebbStationRecord =>
	Boolean(value && Number.isSafeInteger(value.searchNumber) && value.searchNumber > 0 &&
		Number.isSafeInteger(value.eva) && value.eva > 0 &&
		Number.isSafeInteger(value.latitude) && Math.abs(value.latitude) <= 90_000_000 &&
		Number.isSafeInteger(value.longitude) && Math.abs(value.longitude) <= 180_000_000 &&
		(value.name === '' || SAFE_TEXT.test(value.name)) &&
		(value.meta === '' || SAFE_TEXT.test(value.meta)) &&
		(value.name !== '' || value.meta !== ''))

const resolvedStation = (
	resolver: OebbSellerProviderOptions['resolveStation'],
	station: SellerStationIdentity,
): OebbStationRecord | null => {
	try {
		const value = resolver(station)
		return validStation(value) ? value : null
	} catch {
		return null
	}
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' && traveller.bahncard === null &&
		traveller.deutschlandTicket !== true &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 27 && traveller.age <= 64))
}

const prepareRequest = (
	request: SellerQuoteRequest,
	resolveStation: OebbSellerProviderOptions['resolveStation'],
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
	const legs = request.itinerary.legs
	if (legs.length !== 1 || legs[0]?.mode !== 'rail') {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	const leg = legs[0]
	if (!leg.origin || !leg.destination || !sellerStationsMatch(leg.origin, request.origin) ||
		!sellerStationsMatch(leg.destination, request.destination) || !leg.departure || !leg.arrival ||
		!validInstant(leg.departure) || !validInstant(leg.arrival) ||
		Date.parse(leg.arrival) <= Date.parse(leg.departure) ||
		leg.departure.slice(0, 10) !== request.isoDay ||
		!leg.trainCategory || !SAFE_TEXT.test(leg.trainCategory) ||
		!leg.trainNumber || !SAFE_TEXT.test(leg.trainNumber)) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	const legOrigin = resolvedStation(resolveStation, leg.origin)
	const legDestination = resolvedStation(resolveStation, leg.destination)
	if (!legOrigin || !legDestination || legOrigin.searchNumber !== origin.searchNumber ||
		legDestination.searchNumber !== destination.searchNumber) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	return {
		blocker: null,
		prepared: {
			context: {
				request,
				origin: legOrigin,
				destination: legDestination,
				leg: {
					origin: legOrigin,
					destination: legDestination,
					departure: leg.departure,
					arrival: leg.arrival,
					trainCategory: leg.trainCategory,
					trainNumber: leg.trainNumber,
				},
			},
		},
	}
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const localApiInstant = (instant: string): string | null => {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(instant)
	return match ? `${match[1]}.000` : null
}

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

const knownNonFlexTerms = (terms: SellerFareTerms): boolean =>
	terms.trainBinding === 'bound' && terms.validity.kind === 'itinerary' &&
	terms.refund === 'not-permitted' && terms.exchange === 'not-permitted' &&
	terms.seatReservation === 'not-included' && terms.localTransit === 'not-included'

const knownFlexTerms = (terms: SellerFareTerms): boolean =>
	terms.trainBinding === 'unbound' && terms.validity.kind === 'period' && terms.validity.days === 2 &&
	terms.refund === 'permitted-free' && terms.exchange === 'permitted-free' &&
	terms.seatReservation === 'not-included' && terms.localTransit === 'not-included'

const providerIdentifier = (station: SellerStationIdentity | null): string | null => {
	const value = station?.identifiers.find(identifier => identifier.startsWith(`${OEBB_SELLER_ID}:`))
		?.slice(`${OEBB_SELLER_ID}:`.length).trim()
	return value && /^\d{1,9}$/.test(value) ? value : null
}

const automatedBookingMatches = (
	href: string,
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): boolean => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (!state || state.providerId !== OEBB_SELLER_ID || !state.handoffToken ||
		state.originId !== providerIdentifier(context.request.origin) ||
		state.destinationId !== providerIdentifier(context.request.destination) ||
		state.isoDay !== context.request.isoDay || state.travelClass !== 'second' ||
		state.fareId !== evidence.fareId || state.fareName !== evidence.fareName ||
		state.legs.length !== 1) return false
	const stateLeg = state.legs[0]
	return Boolean(stateLeg && stateLeg.originId === providerIdentifier(context.request.itinerary.legs[0]?.origin) &&
		stateLeg.destinationId === providerIdentifier(context.request.itinerary.legs[0]?.destination) &&
		stateLeg.departure === context.leg.departure && stateLeg.arrival === context.leg.arrival &&
		normalizedTrain(stateLeg.trainCategory) === normalizedTrain(context.leg.trainCategory) &&
		stateLeg.trainNumber === context.leg.trainNumber)
}

const evidenceIsExact = (
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): boolean => {
	if (!CONNECTION_ID.test(evidence.connectionId) || !FARE_ID.test(evidence.fareId) ||
		!SAFE_TEXT.test(evidence.fareName) ||
		(evidence.flexibility !== 'NON-FLEX' && evidence.flexibility !== 'FLEX') ||
		evidence.total.currency !== 'EUR' || !Number.isFinite(evidence.total.amount) ||
		evidence.total.amount <= 0 || !closeMoney(evidence.total.amount,
			Math.round(evidence.total.amount * 100) / 100) ||
		!Number.isFinite(evidence.optionalSeatPriceEur) || evidence.optionalSeatPriceEur < 0 ||
		!FARE_ID.test(evidence.reservationOnly.offerId) ||
		evidence.reservationOnly.travelClass !== 'second' ||
		!closeMoney(evidence.reservationOnly.amountEur, evidence.optionalSeatPriceEur) ||
		!(evidence.flexibility === 'NON-FLEX'
			? knownNonFlexTerms(evidence.terms) : knownFlexTerms(evidence.terms)) ||
		evidence.legs.length !== 1 ||
		evidence.booking.precision !== 'fare' ||
		evidence.booking.automation !== 'same-origin-webview' ||
		!automatedBookingMatches(evidence.booking.href, evidence, context)) return false
	const leg = evidence.legs[0]
	return Boolean(leg && leg.originEva === context.leg.origin.eva &&
		leg.destinationEva === context.leg.destination.eva &&
		leg.departure === localApiInstant(context.leg.departure) &&
		leg.arrival === localApiInstant(context.leg.arrival) &&
		normalizedTrain(leg.trainCategory) === normalizedTrain(context.leg.trainCategory) &&
		leg.trainNumber === context.leg.trainNumber)
}

const quoteFrom = (
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): SellerFareQuote => ({
	id: `${OEBB_SELLER_ID}-${evidence.connectionId}-${evidence.fareId}`,
	providerId: OEBB_SELLER_ID,
	seller: { id: OEBB_SELLER_ID, name: '\u00d6BB' },
	operators: [],
	fareName: evidence.fareName,
	quotedFor: {
		origin: context.request.origin,
		destination: context.request.destination,
		isoDay: context.request.isoDay,
		travelClass: context.request.travelClass,
	},
	itinerary: context.request.itinerary,
	total: evidence.total,
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'included', requiredAddOns: 'none',
	},
	terms: evidence.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: evidence.booking.href, precision: 'fare' },
})

interface DirectSuccess {
	ok: true
	data: unknown
}

interface DirectFailure {
	ok: false
	failure: SellerProviderFailure
}

type DirectResult = DirectSuccess | DirectFailure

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

const failureValue = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerProviderFailure => ({ code, retryable, message: null })

const responseFailure = (response: TransportResponse): SellerProviderFailure | null => {
	if (response.status === 429) return failureValue('rate-limited', true)
	if (response.status === 401 || response.status === 403) {
		return /captcha|challenge|just a moment|temporarily restricted/i.test(response.body)
			? failureValue('challenge', false)
			: failureValue('blocked', false)
	}
	if (response.status === 408 || response.status >= 500) return failureValue('network', true)
	return response.status >= 200 && response.status < 300
		? null
		: failureValue('invalid-response', false)
}

const requestRaw = async (
	transport: Transport,
	request: TransportRequest,
): Promise<{ ok: true, response: TransportResponse } | DirectFailure> => {
	let response: TransportResponse
	try {
		response = await transport(request)
	} catch {
		return { ok: false, failure: failureValue('network', true) }
	}
	const requestFailure = responseFailure(response)
	return requestFailure
		? { ok: false, failure: requestFailure }
		: { ok: true, response }
}

const requestJson = async (
	transport: Transport,
	request: TransportRequest,
): Promise<DirectResult> => {
	const result = await requestRaw(transport, request)
	if (!result.ok) return result
	try {
		return { ok: true, data: JSON.parse(result.response.body) as unknown }
	} catch {
		return { ok: false, failure: failureValue('invalid-response', false) }
	}
}

const baseHeaders = (accessToken?: string): Record<string, string> => ({
	Accept: 'application/json, text/plain, */*',
	Channel: 'inet',
	...(accessToken ? { AccessToken: accessToken } : {}),
	...(accessToken ? { 'Content-Type': 'application/json' } : {}),
})

const postRequest = (
	url: string,
	body: Record<string, unknown>,
	accessToken: string,
): TransportRequest => ({
	url,
	method: 'POST',
	headers: baseHeaders(accessToken),
	body: JSON.stringify(body),
})

const stationPayload = (station: OebbStationRecord): Record<string, unknown> => ({
	number: station.searchNumber,
	longitude: station.longitude,
	latitude: station.latitude,
	name: station.name,
	meta: station.meta,
})

const directPassenger = (id: number): Record<string, unknown> => ({
	me: false,
	remembered: false,
	markedForDeath: false,
	challengedFlags: {
		hasHandicappedPass: false,
		hasAssistanceDog: false,
		hasWheelchair: false,
		hasAttendant: false,
	},
	cards: [],
	relations: [],
	id,
	type: 'ADULT',
	birthdateChangeable: true,
	birthdateDeletable: true,
	nameChangeable: true,
	passengerDeletable: true,
})

const debugFilter = (): Record<string, boolean> => ({
	noAggregationFilter: false,
	noEqclassFilter: false,
	noNrtpathFilter: false,
	noPaymentFilter: false,
	useTripartFilter: false,
	noVbxFilter: false,
	noCategoriesFilter: false,
})

const exactReturnedLeg = (
	value: unknown,
	context: OebbExactFareContext,
): OebbExactLegEvidence | null => {
	const raw = objectValue(value)
	const from = objectValue(raw?.from)
	const to = objectValue(raw?.to)
	const category = objectValue(raw?.category)
	const departure = stringValue(from?.departure)
	const arrival = stringValue(to?.arrival)
	const trainCategory = stringValue(category?.name)
	const trainNumber = stringValue(category?.number)
	if (!raw || !from || !to || !category || raw.type !== 'journey' || category.train !== true ||
		!departure || !arrival || !trainNumber ||
		integer(from.esn) !== context.leg.origin.eva || integer(to.esn) !== context.leg.destination.eva ||
		departure !== localApiInstant(context.leg.departure) ||
		arrival !== localApiInstant(context.leg.arrival) ||
		!trainCategory || normalizedTrain(trainCategory) !== normalizedTrain(context.leg.trainCategory) ||
		trainNumber !== context.leg.trainNumber) return null
	return {
		originEva: context.leg.origin.eva,
		destinationEva: context.leg.destination.eva,
		departure,
		arrival,
		trainCategory,
		trainNumber,
	}
}

const exactReturnedLegs = (
	values: readonly unknown[],
	context: OebbExactFareContext,
): OebbExactLegEvidence | null => {
	if (values.length === 1) return exactReturnedLeg(values[0], context)
	if (values.length < 1 || values.length > 6) return null
	const sections = values.map(value => {
		const raw = objectValue(value)
		const from = objectValue(raw?.from)
		const to = objectValue(raw?.to)
		const category = objectValue(raw?.category)
		const departure = stringValue(from?.departure)
		const arrival = stringValue(to?.arrival)
		const trainCategory = stringValue(category?.name)
		const trainNumber = stringValue(category?.number)
		return raw && from && to && category && raw.type === 'journey' && category.train === true &&
			departure && arrival && trainCategory && trainNumber && integer(from.esn) !== null &&
			integer(to.esn) !== null && normalizedTrain(trainCategory) ===
				normalizedTrain(context.leg.trainCategory) && trainNumber === context.leg.trainNumber
			? { from, to, departure, arrival, trainCategory, trainNumber }
			: null
	})
	if (sections.some(section => section === null)) return null
	const first = sections[0]
	const last = sections.at(-1)
	if (!first || !last || integer(first.from.esn) !== context.leg.origin.eva ||
		integer(last.to.esn) !== context.leg.destination.eva ||
		first.departure !== localApiInstant(context.leg.departure) ||
		last.arrival !== localApiInstant(context.leg.arrival)) return null
	for (let index = 1; index < sections.length; index += 1) {
		const previous = sections[index - 1]
		const current = sections[index]
		if (!previous || !current || integer(previous.to.esn) !== integer(current.from.esn) ||
			previous.arrival > current.departure) return null
	}
	return {
		originEva: context.leg.origin.eva,
		destinationEva: context.leg.destination.eva,
		departure: first.departure,
		arrival: last.arrival,
		trainCategory: first.trainCategory,
		trainNumber: first.trainNumber,
	}
}

const exactConnection = (
	value: unknown,
	context: OebbExactFareContext,
): { id: string, leg: OebbExactLegEvidence } | null => {
	const raw = objectValue(value)
	const id = stringValue(raw?.id)
	const from = objectValue(raw?.from)
	const to = objectValue(raw?.to)
	const sections = Array.isArray(raw?.sections) ? raw.sections : []
	const leg = exactReturnedLegs(sections, context)
	if (!raw || !id || !CONNECTION_ID.test(id) || raw.switches !== 0 || !from || !to || !leg ||
		integer(from.esn) !== context.origin.eva || integer(to.esn) !== context.destination.eva ||
		stringValue(from.departure) !== leg.departure || stringValue(to.arrival) !== leg.arrival) return null
	return { id, leg }
}

const property = (
	value: unknown,
	type: 'CANCELABILITY' | 'VALIDITY' | 'RIDES' | 'NOTE',
): Record<string, unknown> | null => {
	if (!Array.isArray(value)) return null
	const matches = value.map(objectValue).filter((item): item is Record<string, unknown> =>
		Boolean(item && item.type === type))
	return matches.length === 1 ? matches[0] ?? null : null
}

const english = (value: unknown): string | null => stringValue(objectValue(value)?.en)

const mentionsClock = (value: string, clock: string): boolean => {
	const [hours, minutes] = clock.split(':')
	return Boolean(hours && minutes && (value.includes(clock) || value.includes(`${Number(hours)}:${minutes}`)))
}

const parsedReservationOnly = (
	value: unknown,
	leg: OebbExactLegEvidence,
): OebbReservationOnlyEvidence | null => {
	const root = objectValue(value)
	const offers = Array.isArray(root?.offers) ? root.offers.map(objectValue) : []
	const second = offers.filter(offer => offer?.class === '2')
	if (!root || root.isSelected !== false || second.length !== 1) return null
	const offer = second[0]
	const offerId = stringValue(offer?.id)
	const amountEur = finiteNumber(offer?.price)
	const validity = property(offer?.properties, 'VALIDITY')
	const rides = property(offer?.properties, 'RIDES')
	const note = property(offer?.properties, 'NOTE')
	if (!offer || !offerId || !FARE_ID.test(offerId) || offer.isSelected !== false ||
		amountEur === null || amountEur <= 0 || !Array.isArray(offer.relevantReductions) ||
		offer.relevantReductions.length !== 0 || !Array.isArray(offer.vehicleSpaces) ||
		offer.vehicleSpaces.length !== 0 || !validity || !rides || !note ||
		!mentionsClock(english(validity.text) ?? '', leg.departure.slice(11, 16)) ||
		!mentionsClock(english(validity.text) ?? '', leg.arrival.slice(11, 16)) ||
		!normalizedTrain(english(rides.text) ?? '').includes(
			normalizedTrain(`${leg.trainCategory}${leg.trainNumber}`)) ||
		!/^valid only in combination with a ticket/i.test(english(note.text) ?? '')) return null
	return { offerId, travelClass: 'second', amountEur }
}

const parsedFare = (
	value: unknown,
	connectionId: string,
	leg: OebbExactLegEvidence,
	passengerId: number,
	price: number,
	reservationOnly: OebbReservationOnlyEvidence,
): OebbFareWithoutBooking | null => {
	const raw = objectValue(value)
	const flexibility = stringValue(raw?.flexibility) ?? english(raw?.flexibility)
	const fareId = stringValue(raw?.id)
	const amount = finiteNumber(raw?.price)
	const products = Array.isArray(raw?.products) ? raw.products.map(objectValue) : []
	const product = products.length === 1 ? products[0] : null
	const reservation = objectValue(raw?.reservation)
	const optionalSeatPriceEur = finiteNumber(reservation?.price)
	if (!raw || (flexibility !== 'NON-FLEX' && flexibility !== 'FLEX') ||
		!fareId || !FARE_ID.test(fareId) ||
		amount === null || amount <= 0 || !closeMoney(amount, price) || raw.registrationRequired !== false ||
		!Array.isArray(raw.relevantReductions) || raw.relevantReductions.length !== 0 || !product ||
		!reservation || reservation.isSelected !== false || reservation.isChangeable !== true ||
		optionalSeatPriceEur === null || optionalSeatPriceEur < 0) return null
	const fareName = stringValue(objectValue(product.name)?.de) ?? stringValue(objectValue(product.name)?.en)
	const passengerIds = Array.isArray(product.passengerIds) ? product.passengerIds : []
	const scopes = Array.isArray(product.scopes) ? product.scopes.map(objectValue) : []
	const passengerPrices = Array.isArray(product.passengerPriceDetails)
		? product.passengerPriceDetails.map(objectValue) : []
	const owners = Array.isArray(product.owners) ? product.owners.map(objectValue) : []
	if (!fareName || !SAFE_TEXT.test(fareName) || product.class !== '2' || product.trafficType !== 'ONEWAY' ||
		!closeMoney(finiteNumber(product.price) ?? Number.NaN, amount) ||
		!Array.isArray(product.relevantReductions) || product.relevantReductions.length !== 0 ||
		passengerIds.length !== 1 || passengerIds[0] !== passengerId || scopes.length !== 1 ||
		passengerPrices.length !== 1 || finiteNumber(passengerPrices[0]?.price) === null ||
		!closeMoney(finiteNumber(passengerPrices[0]?.price) ?? Number.NaN, amount) ||
		passengerPrices[0]?.passengerId !== passengerId || passengerPrices[0]?.ticketState !== 'NONE' ||
		owners.length !== 1 || stringValue(owners[0]?.nameShort) !== '\u00d6BB') return null
	const cancellation = property(product.properties, 'CANCELABILITY')
	const validity = property(product.properties, 'VALIDITY')
	const rides = property(product.properties, 'RIDES')
	if (!cancellation || !validity || !rides) return null
	let terms: SellerFareTerms
	if (flexibility === 'NON-FLEX') {
		if (normalizedTrain(english(cancellation.title) ?? '') !== 'cancellationnotpossible' ||
			normalizedTrain(english(validity.title) ?? '') !== 'depdateandtimecannotbechanged' ||
			!mentionsClock(english(validity.text) ?? '', leg.departure.slice(11, 16)) ||
			!mentionsClock(english(validity.text) ?? '', leg.arrival.slice(11, 16)) ||
			normalizedTrain(english(rides.text) ?? '') !==
				normalizedTrain(`${leg.trainCategory}${leg.trainNumber}`)) return null
		terms = {
			trainBinding: 'bound', validity: { kind: 'itinerary' },
			refund: 'not-permitted', exchange: 'not-permitted',
			seatReservation: 'not-included', localTransit: 'not-included',
		}
	} else {
		const cancellationTitle = normalizedTrain(english(cancellation.title) ?? '')
		const validityTitle = normalizedTrain(english(validity.title) ?? '')
		const validityText = english(validity.text) ?? ''
		const ridesTitle = normalizedTrain(english(rides.title) ?? '')
		const ridesText = normalizedTrain(english(rides.text) ?? '')
		if (!cancellationTitle.startsWith('cancellationfreeofchargeuntil') ||
			validityTitle !== 'depdateandtimecanbeselected' ||
			!/^valid from /i.test(validityText) || !validityText.includes('00:00') ||
			!validityText.includes('23:59') || ridesTitle !== 'transportscanbeselected' ||
			ridesText !== 'freechoiceofthemeansoftransport') return null
		terms = {
			trainBinding: 'unbound', validity: { kind: 'period', days: 2 },
			refund: 'permitted-free', exchange: 'permitted-free',
			seatReservation: 'not-included', localTransit: 'not-included',
		}
	}
	const reservationDetails = Array.isArray(reservation.details) ? reservation.details.map(objectValue) : []
	const detail = reservationDetails.length === 1 ? reservationDetails[0] : null
	const detailPassengerIds = Array.isArray(detail?.passengerIds) ? detail.passengerIds : []
	if (!detail || detail.class !== '2' ||
		!closeMoney(finiteNumber(detail.price) ?? Number.NaN, optionalSeatPriceEur) ||
		detailPassengerIds.length !== 1 || detailPassengerIds[0] !== passengerId) return null
	return {
		connectionId,
		fareId,
		fareName,
		flexibility,
		total: { amount, currency: 'EUR' },
		legs: [leg],
		terms,
		optionalSeatPriceEur,
		reservationOnly,
	}
}

const parseOfferFares = (
	value: unknown,
	connection: { id: string, leg: OebbExactLegEvidence },
	context: OebbExactFareContext,
	passengerId: number,
	price: number,
): OebbFareWithoutBooking[] | null => {
	const root = objectValue(value)
	const returnedConnection = objectValue(root?.connection)
	const sections = Array.isArray(returnedConnection?.sections) ? returnedConnection.sections : []
	const returnedLeg = exactReturnedLegs(sections, context)
	const offerSections = Array.isArray(root?.offerSections) ? root.offerSections.map(objectValue) : []
	const section = offerSections.length === 1 ? offerSections[0] : null
	const sectionFrom = objectValue(section?.from)
	const sectionTo = objectValue(section?.to)
	if (!root || root.offerError !== false || !returnedConnection || !returnedLeg || !section ||
		section.id !== '0' || !sectionFrom || !sectionTo ||
		stringValue(sectionFrom.departure) !== returnedLeg.departure ||
		stringValue(sectionTo.arrival) !== returnedLeg.arrival ||
		normalizedTrain(stringValue(section.rideNames) ?? '') !==
			normalizedTrain(`${context.leg.trainCategory}${context.leg.trainNumber}`)) return null
	const reservationOnly = parsedReservationOnly(section.reservationOnly, returnedLeg)
	if (!reservationOnly) return null
	const classes = Array.isArray(section.travelClasses) ? section.travelClasses.map(objectValue)
		.filter(item => item?.class === '2' && item.isSelected === true) : []
	if (classes.length !== 1 || !Array.isArray(classes[0]?.offers)) return null
	return classes[0].offers
		.map(fare => parsedFare(
			fare, connection.id, returnedLeg, passengerId, price, reservationOnly,
		))
		.filter((fare): fare is OebbFareWithoutBooking => fare !== null)
}

const defaultPassengerId = (): number => {
	const values = new Uint32Array(1)
	globalThis.crypto.getRandomValues(values)
	return 100_000_000 + (values[0] ?? 0) % 1_900_000_000
}

interface DirectOfferProof {
	connection: { id: string, leg: OebbExactLegEvidence }
	passengerId: number
	price: number
	offers: unknown
}

type DirectOfferResolution =
	| { kind: 'success', proof: DirectOfferProof | null }
	| { kind: 'failure', failure: SellerProviderFailure }

const resolveDirectOffer = async ({
	transport,
	randomPassengerId,
	context,
}: {
	transport: Transport
	randomPassengerId: () => number
	context: OebbExactFareContext
}): Promise<DirectOfferResolution> => {
	const departure = localApiInstant(context.leg.departure)
	if (!departure || !validStation(context.origin) || !validStation(context.destination)) {
		return { kind: 'failure', failure: failureValue('invalid-response', false) }
	}
	const tokenResult = await requestJson(transport, {
		url: TOKEN_ENDPOINT,
		method: 'GET',
		headers: baseHeaders(),
		body: null,
	})
	if (!tokenResult.ok) return { kind: 'failure', failure: tokenResult.failure }
	const accessToken = stringValue(objectValue(tokenResult.data)?.access_token)
	if (!accessToken || accessToken.length < 100 || accessToken.length > 4_096) {
		return { kind: 'failure', failure: failureValue('invalid-response', false) }
	}
	const init = await requestRaw(transport, postRequest(INIT_ENDPOINT, {}, accessToken))
	if (!init.ok) return { kind: 'failure', failure: init.failure }
	const from = stationPayload(context.origin)
	const to = stationPayload(context.destination)
	const travelResult = await requestJson(transport, postRequest(TRAVEL_ACTIONS_ENDPOINT, {
		departureTime: true,
		from,
		to,
		datetime: departure,
		customerVias: [],
		travelActionTypes: ['timetable'],
		filter: { productTypes: [], history: true, maxEntries: 5, channel: 'inet' },
	}, accessToken))
	if (!travelResult.ok) return { kind: 'failure', failure: travelResult.failure }
	const actions = Array.isArray(objectValue(travelResult.data)?.travelActions)
		? (objectValue(travelResult.data)?.travelActions as unknown[]).map(objectValue).filter(action => {
			const entrypoint = objectValue(action?.entrypoint)
			const actionFrom = objectValue(action?.from)
			const actionTo = objectValue(action?.to)
			return action?.type === 'timetable' && entrypoint?.id === 'timetable' &&
				integer(actionFrom?.number) === context.origin.searchNumber &&
				integer(actionTo?.number) === context.destination.searchNumber &&
				Boolean(stringValue(action?.id)?.match(/^[a-f0-9]{32}$/i))
		})
		: []
	if (actions.length === 0 || actions.length > 4) {
		return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	}
	let passengerId: number
	try {
		passengerId = randomPassengerId()
	} catch {
		return { kind: 'failure', failure: failureValue('network', true) }
	}
	if (!Number.isSafeInteger(passengerId) || passengerId < 1 || passengerId > 2_147_483_647) {
		return { kind: 'failure', failure: failureValue('invalid-response', false) }
	}
	const passenger = directPassenger(passengerId)
	const connectionsById = new Map<string, { id: string, leg: OebbExactLegEvidence }>()
	for (const action of actions) {
		const timetableResult = await requestJson(transport, postRequest(TIMETABLE_ENDPOINT, {
			travelActionId: action?.id,
			datetimeDeparture: departure,
			filter: {
				regionaltrains: false, direct: false, wheelchair: false, bikes: false,
				trains: false, motorail: false, connections: [],
			},
			passengers: [passenger],
			entryPointId: 'timetable',
			count: 5,
			debugFilter: debugFilter(),
			sortType: 'DEPARTURE',
			from,
			to,
		}, accessToken))
		if (!timetableResult.ok) return { kind: 'failure', failure: timetableResult.failure }
		const exact = Array.isArray(objectValue(timetableResult.data)?.connections)
			? (objectValue(timetableResult.data)?.connections as unknown[])
				.map(value => exactConnection(value, context))
				.filter((value): value is { id: string, leg: OebbExactLegEvidence } => value !== null)
			: []
		for (const connection of exact) connectionsById.set(connection.id, connection)
	}
	const connections = [...connectionsById.values()]
	if (connections.length === 0) return { kind: 'success', proof: null }
	if (connections.length !== 1) {
		return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	}
	const connection = connections[0]
	const priceUrl = `${PRICES_ENDPOINT}?connectionIds%5B%5D=${encodeURIComponent(connection.id)}` +
		'&sortType=DEPARTURE&bestPriceId=undefined'
	const pricesResult = await requestJson(transport, {
		url: priceUrl,
		method: 'GET',
		headers: baseHeaders(accessToken),
		body: null,
	})
	if (!pricesResult.ok) return { kind: 'failure', failure: pricesResult.failure }
	const priceRows = Array.isArray(objectValue(pricesResult.data)?.offers)
		? (objectValue(pricesResult.data)?.offers as unknown[]).map(objectValue).filter(row =>
			row?.connectionId === connection.id && row.firstClass === false && row.offerError === false &&
			(finiteNumber(row.price) ?? 0) > 0)
		: []
	if (priceRows.length !== 1) {
		return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	}
	const price = finiteNumber(priceRows[0]?.price)
	if (price === null) return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	const offersResult = await requestJson(transport, postRequest(OFFERS_ENDPOINT, {
		selection: { connectionId: connection.id, offerSections: [] },
		ignoreSelectionOnOfferChange: false,
		passengers: [passenger],
		debugFilter: debugFilter(),
		datetime: departure.slice(0, 19),
	}, accessToken))
	if (!offersResult.ok) return { kind: 'failure', failure: offersResult.failure }
	return {
		kind: 'success',
		proof: { connection, passengerId, price, offers: offersResult.data },
	}
}

/** Direct native OEBB flow. Chromium session.fetch is proven; blocked platforms can use the fallback resolver. */
export const createOebbDirectFareResolver = ({
	transport,
	resolveExactBooking,
	randomPassengerId = defaultPassengerId,
}: OebbDirectFareResolverOptions): OebbExactFareResolver => async context => {
	const direct = await resolveDirectOffer({ transport, randomPassengerId, context })
	if (direct.kind === 'failure') return direct
	if (!direct.proof) return { kind: 'success', fares: [] }
	const { connection, passengerId, price, offers } = direct.proof
	const faresWithoutBooking = parseOfferFares(
		offers, connection, context, passengerId, price,
	)
	if (!faresWithoutBooking) {
		return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	}
	const fares: OebbExactFareEvidence[] = []
	for (const fare of faresWithoutBooking) {
		let booking: OebbExactFareEvidence['booking'] | null
		try {
			booking = await resolveExactBooking(context, fare)
		} catch {
			return { kind: 'failure', failure: failureValue('network', true) }
		}
		if (!booking) {
			return { kind: 'failure', failure: failureValue('unsupported-response', false) }
		}
		fares.push({ ...fare, booking })
	}
	return { kind: 'success', fares }
}

const reservationFromOffers = (
	value: unknown,
	connection: { id: string, leg: OebbExactLegEvidence },
	context: OebbExactFareContext,
): { kind: 'valid', reservation: OebbExactReservationQuote | null } | { kind: 'invalid' } => {
	const root = objectValue(value)
	const returnedConnection = objectValue(root?.connection)
	const sections = Array.isArray(returnedConnection?.sections) ? returnedConnection.sections : []
	const returnedLeg = sections.length === 1 ? exactReturnedLeg(sections[0], context) : null
	const offerSections = Array.isArray(root?.offerSections) ? root.offerSections.map(objectValue) : []
	const section = offerSections.length === 1 ? offerSections[0] : null
	const sectionFrom = objectValue(section?.from)
	const sectionTo = objectValue(section?.to)
	if (!root || root.offerError !== false || !returnedConnection || !returnedLeg || !section ||
		section.id !== '0' || !sectionFrom || !sectionTo ||
		stringValue(sectionFrom.departure) !== returnedLeg.departure ||
		stringValue(sectionTo.arrival) !== returnedLeg.arrival ||
		normalizedTrain(stringValue(section.rideNames) ?? '') !==
			normalizedTrain(`${context.leg.trainCategory}${context.leg.trainNumber}`)) return { kind: 'invalid' }
	if (section.reservationOnly === undefined || section.reservationOnly === null) {
		return { kind: 'valid', reservation: null }
	}
	const rootReservation = objectValue(section.reservationOnly)
	const offers = Array.isArray(rootReservation?.offers) ? rootReservation.offers : null
	if (!rootReservation || !offers) return { kind: 'invalid' }
	if (offers.length === 0) return { kind: 'valid', reservation: null }
	const evidence = parsedReservationOnly(rootReservation, returnedLeg)
	return evidence
		? {
			kind: 'valid',
			reservation: { connectionId: connection.id, leg: returnedLeg, evidence },
		}
		: { kind: 'invalid' }
}

/** Read the exact reservation-only section without requiring a ticket fare or creating ticket state. */
export const createOebbDirectReservationResolver = ({
	transport,
	randomPassengerId = defaultPassengerId,
}: OebbDirectReservationResolverOptions): OebbExactReservationResolver => async context => {
	const direct = await resolveDirectOffer({ transport, randomPassengerId, context })
	if (direct.kind === 'failure') return direct
	if (!direct.proof) return { kind: 'success', reservation: null }
	const parsed = reservationFromOffers(direct.proof.offers, direct.proof.connection, context)
	return parsed.kind === 'valid'
		? { kind: 'success', reservation: parsed.reservation }
		: { kind: 'failure', failure: failureValue('incomplete-response', false) }
}

/** Adapt the same-origin full response as a fallback reservation proof. */
export const createOebbReservationResolverFromFareResolver = (
	resolver: OebbExactFareResolver,
): OebbExactReservationResolver => async context => {
	const result = await resolver(context)
	if (result.kind === 'failure') return result
	const candidates = result.fares.flatMap(fare => {
		const evidence = exactReservationEvidence(fare, context)
		const leg = fare.legs[0]
		return evidence && leg ? [{ connectionId: fare.connectionId, leg, evidence }] : []
	})
	const unique = new Map(candidates.map(candidate => [
		`${candidate.connectionId}:${candidate.evidence.offerId}`,
		candidate,
	]))
	if (unique.size === 0) return { kind: 'success', reservation: null }
	if (unique.size !== 1) {
		return { kind: 'failure', failure: failureValue('incomplete-response', false) }
	}
	return { kind: 'success', reservation: [...unique.values()][0] ?? null }
}

/** Use the hidden official page only at a platform access boundary. */
export const createOebbFallbackReservationResolver = (
	direct: OebbExactReservationResolver,
	fallback: OebbExactReservationResolver,
): OebbExactReservationResolver => async context => {
	const result = await direct(context)
	if (result.kind === 'success' || result.failure.code === 'rate-limited' ||
		result.failure.code === 'invalid-response' || result.failure.code === 'incomplete-response' ||
		result.failure.code === 'unsupported-response') return result
	return fallback(context)
}

/** Use the hidden official page only when a platform transport cannot cross the access boundary. */
export const createOebbFallbackFareResolver = (
	direct: OebbExactFareResolver,
	fallback: OebbExactFareResolver,
): OebbExactFareResolver => async context => {
	const result = await direct(context)
	if (result.kind === 'success' || result.failure.code === 'rate-limited' ||
		result.failure.code === 'invalid-response' || result.failure.code === 'incomplete-response' ||
		result.failure.code === 'unsupported-response') return result
	return fallback(context)
}

const OEBB_RESERVATION_CATEGORIES = new Set(['RJ', 'RJX', 'ICE', 'IC', 'EC'])

const reservationFareContext = (
	request: ReservationRequest,
	resolveStation: OebbReservationProviderOptions['resolveStation'],
): OebbExactFareContext | null => {
	const train = request.train
	if (request.firstClass || request.seats !== 1 || !train.fromExtId || !train.toExtId ||
		!/^81\d{5}$/.test(train.fromExtId) || !/^81\d{5}$/.test(train.toExtId) ||
		!train.category || !OEBB_RESERVATION_CATEGORIES.has(train.category) || !train.number ||
		!validInstant(train.departure) || !validInstant(train.arrival) ||
		Date.parse(train.arrival) <= Date.parse(train.departure)) return null
	let origin: OebbStationRecord | null
	let destination: OebbStationRecord | null
	try {
		origin = resolveStation(train.fromExtId, train.from)
		destination = resolveStation(train.toExtId, train.to)
	} catch {
		return null
	}
	if (!validStation(origin) || !validStation(destination) ||
		origin.eva !== Number(train.fromExtId) || destination.eva !== Number(train.toExtId)) return null
	const originIdentity: SellerStationIdentity = {
		identifiers: [`eva:${train.fromExtId}`, `db:${train.fromExtId}`, `oebb:${origin.searchNumber}`],
		displayName: train.from,
	}
	const destinationIdentity: SellerStationIdentity = {
		identifiers: [`eva:${train.toExtId}`, `db:${train.toExtId}`, `oebb:${destination.searchNumber}`],
		displayName: train.to,
	}
	const sellerRequest: SellerQuoteRequest = {
		origin: originIdentity,
		destination: destinationIdentity,
		isoDay: train.departure.slice(0, 10),
		travelClass: 'second',
		travellers: [{
			type: 'ERWACHSENER', age: 31, bahncard: null, deutschlandTicket: false,
		}],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail', origin: originIdentity, destination: destinationIdentity,
			departure: train.departure, arrival: train.arrival,
			trainCategory: train.category, trainNumber: train.number,
		}] },
	}
	return {
		request: sellerRequest,
		origin,
		destination,
		leg: {
			origin,
			destination,
			departure: train.departure,
			arrival: train.arrival,
			trainCategory: train.category,
			trainNumber: train.number,
		},
	}
}

const exactReservationBooking = (
	booking: ReservationBooking | null,
	context: OebbExactFareContext,
	evidence: OebbReservationOnlyEvidence,
): booking is ReservationBooking => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.url)
	const expectedLeg = context.request.itinerary.legs[0]
	const stateLeg = state?.legs[0]
	return Boolean(state && state.providerId === OEBB_SELLER_ID && state.handoffToken &&
		state.originId === providerIdentifier(context.request.origin) &&
		state.destinationId === providerIdentifier(context.request.destination) &&
		state.isoDay === context.request.isoDay && state.travelClass === 'second' &&
		state.fareId === evidence.offerId && state.fareName === 'Seat reservation' &&
		state.legs.length === 1 && stateLeg && expectedLeg &&
		stateLeg.departure === expectedLeg.departure && stateLeg.arrival === expectedLeg.arrival &&
		normalizedTrain(stateLeg.trainCategory) === normalizedTrain(expectedLeg.trainCategory ?? '') &&
		stateLeg.trainNumber === expectedLeg.trainNumber)
}

const exactReservationEvidence = (
	fare: OebbExactFareEvidence,
	context: OebbExactFareContext,
): OebbReservationOnlyEvidence | null => {
	const evidence = fare.reservationOnly
	const leg = fare.legs.length === 1 ? fare.legs[0] : null
	if (!leg || !FARE_ID.test(evidence.offerId) || evidence.travelClass !== 'second' ||
		!Number.isFinite(evidence.amountEur) || evidence.amountEur <= 0 ||
		!closeMoney(evidence.amountEur, fare.optionalSeatPriceEur) ||
		leg.originEva !== context.origin.eva || leg.destinationEva !== context.destination.eva ||
		leg.departure !== localApiInstant(context.leg.departure) ||
		leg.arrival !== localApiInstant(context.leg.arrival) ||
		normalizedTrain(leg.trainCategory) !== normalizedTrain(context.leg.trainCategory) ||
		leg.trainNumber !== context.leg.trainNumber) return null
	return evidence
}

/** Provider-neutral OEBB seat quote, currently restricted to measured Austrian direct trains. */
export const createOebbReservationProvider = (
	options: OebbReservationProviderOptions,
): ReservationProvider => ({
	id: OEBB_SELLER_ID,
	name: '\u00d6BB',
	experimental: false,
	supports: request => reservationFareContext(request, options.resolveStation) !== null,
	async quote (request) {
		const context = reservationFareContext(request, options.resolveStation)
		if (!context) return { kind: 'unavailable' }
		const resolution = await options.resolveExactReservation(context)
		if (resolution.kind === 'failure') {
			throw new Error('\u00d6BB-Sitzplatzpreis konnte nicht gepr\u00fcft werden. Versuche es erneut.')
		}
		const reservation = resolution.reservation
		if (!reservation || !CONNECTION_ID.test(reservation.connectionId) ||
			reservation.leg.originEva !== context.origin.eva ||
			reservation.leg.destinationEva !== context.destination.eva ||
			reservation.leg.departure !== localApiInstant(context.leg.departure) ||
			reservation.leg.arrival !== localApiInstant(context.leg.arrival) ||
			normalizedTrain(reservation.leg.trainCategory) !==
				normalizedTrain(context.leg.trainCategory) ||
			reservation.leg.trainNumber !== context.leg.trainNumber) return { kind: 'unavailable' }
		const evidence = reservation.evidence
		if (!FARE_ID.test(evidence.offerId) || evidence.travelClass !== 'second' ||
			!Number.isFinite(evidence.amountEur) || evidence.amountEur <= 0) return { kind: 'unavailable' }
		const booking = await options.resolveExactBooking({ request, fareContext: context, evidence })
		if (!exactReservationBooking(booking, context, evidence)) return { kind: 'unavailable' }
		return {
			kind: 'available',
			price: { amount: evidence.amountEur, currency: 'EUR' },
			booking,
		}
	},
})

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

/** OEBB's fail-closed exact full-ticket seller with a pluggable native or same-origin resolver. */
export const createOebbSellerProvider = (
	options: OebbSellerProviderOptions,
): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		prepareRequest(request, options.resolveStation).blocker

	return {
		id: OEBB_SELLER_ID,
		name: '\u00d6BB',
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			const checked = prepareRequest(request, options.resolveStation)
			if (checked.blocker) return { kind: 'success', quotes: [] }
			let resolution: OebbExactFareResolution
			try {
				resolution = await options.resolveExactFares(checked.prepared.context)
			} catch {
				return failure('network', true)
			}
			if (resolution.kind === 'failure') return resolution
			if (resolution.fares.length === 0) return { kind: 'success', quotes: [] }
			if (resolution.fares.length > 8 ||
				resolution.fares.some(fare => !evidenceIsExact(fare, checked.prepared.context))) {
				return failure('incomplete-response', false)
			}
			const ids = new Set(resolution.fares.map(fare => `${fare.connectionId}:${fare.fareId}`))
			if (ids.size !== resolution.fares.length) return failure('incomplete-response', false)
			return {
				kind: 'success',
				quotes: resolution.fares.map(fare => quoteFrom(fare, checked.prepared.context)),
			}
		},
	}
}
