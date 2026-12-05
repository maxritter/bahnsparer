import { resolveMavOperatorStation } from './operator-mav-stations.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import { RateLimitError, reservationProviderPool, type RequestPool } from './throttle.js'
import type {
	ReservationBooking, ReservationProvider, ReservationRequest,
} from './reservation-providers.js'
import type { Transport, TransportResponse } from './types.js'

export const MAV_RESERVATION_PROVIDER_ID = 'mav-reservation'
export const MAV_RESERVATION_HANDOFF_FARE_NAME = 'Seat reservation'
export const MAV_RESERVATION_OFFER_ENDPOINT =
	'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest'

const MAV_WEB_ORIGIN = 'https://jegy.mav.hu'
const MAV_REFERER = `${MAV_WEB_ORIGIN}/`
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const STATION_CODE = /^\d{9}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EXPLICIT_ISO_INSTANT =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
const SUPPORTED_TRAIN_CATEGORIES = new Set(['ec', 'rj', 'rjx'])

export interface MavReservationStation {
	code: string
	name: string
}

export interface MavReservationStationInput {
	extId: string | null
	/** DB's own international code for the stop, which is MAV's station code. */
	uic: string | null
	name: string
}

/** Resolve a DB station to one exact public MAV station code without networking. */
export type MavReservationStationResolver = (
	station: MavReservationStationInput,
) => MavReservationStation | null

export type MavReservationFailureCode =
	| 'network'
	| 'rate-limit'
	| 'access-block'
	| 'challenge'
	| 'server'
	| 'invalid-response'
	| 'incomplete-response'

/** A classified provider failure; unavailable exact trains remain a normal empty quote. */
export class MavReservationProviderError extends Error {
	readonly code: MavReservationFailureCode
	readonly retryable: boolean

	constructor (code: MavReservationFailureCode, retryable: boolean) {
		super(`MAV-Reservierungsanfrage fehlgeschlagen (${code})`)
		this.name = 'MavReservationProviderError'
		this.code = code
		this.retryable = retryable
	}
}

/** Exact evidence retained only long enough to prepare the official fare screen. */
export interface MavReservationBookingContext {
	sessionId: string
	request: ReservationRequest
	origin: MavReservationStation
	destination: MavReservationStation
	departure: string
	arrival: string
	trainId: string
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	fareName: string
	bookingFareName: typeof MAV_RESERVATION_HANDOFF_FARE_NAME
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

/** Create a bounded automatic handoff for one freshly verified reservation quote. */
export type MavReservationBookingResolver = (
	context: MavReservationBookingContext,
) => Promise<ReservationBooking | null>

export interface MavReservationProviderOptions {
	transport: Transport
	resolveStation: MavReservationStationResolver
	resolveExactBooking: MavReservationBookingResolver
	pool?: RequestPool
	randomUuid?: () => string
}

/** The two official M\u00c1V price fields retained without treating either as an FX conversion. */
export interface MavReservationCheckoutEvidence {
	checkout: { amount: number, currency: 'HUF', field: 'amountInDefaultCurrency' }
	native: { amount: number, currency: 'EUR', field: 'amount' }
}

export type MavReservationProviderQuote =
	| {
		kind: 'available'
		price: { amount: number, currency: 'HUF' }
		booking: ReservationBooking
		mavCheckoutEvidence: MavReservationCheckoutEvidence
	}
	| { kind: 'unavailable' }

/** Reservation provider with M\u00c1V's independently retained HUF/EUR evidence. */
export interface MavReservationProvider extends ReservationProvider {
	quote (request: ReservationRequest): Promise<MavReservationProviderQuote>
}

interface PreparedRequest {
	origin: MavReservationStation
	destination: MavReservationStation
	departure: string
	arrival: string
	returnDate: string
	trainCategory: string
	trainNumber: string
}

interface ExactReservation {
	departure: string
	arrival: string
	trainId: string
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	fareName: string
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const exactInteger = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const normalizedTrainCategory = (value: string): string => {
	const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '')
	if (normalized === 'railjetxpress') return 'rjx'
	if (normalized === 'railjet') return 'rj'
	if (normalized === 'eurocity') return 'ec'
	return normalized
}

const wallInstant = (value: string): string | null => {
	const match = EXPLICIT_ISO_INSTANT.exec(value)
	if (!match) return null
	const parts = match.slice(1, 7).map(part => Number(part ?? '0'))
	const parsed = new Date(Date.UTC(
		parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 0,
		parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0,
	))
	if (parsed.getUTCFullYear() !== parts[0] || parsed.getUTCMonth() + 1 !== parts[1] ||
		parsed.getUTCDate() !== parts[2] || parsed.getUTCHours() !== parts[3] ||
		parsed.getUTCMinutes() !== parts[4] || parsed.getUTCSeconds() !== parts[5] ||
		!Number.isFinite(Date.parse(value))) return null
	return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}${match[7]}`
}

const shiftedWallInstant = (value: string, minutes: number): string | null => {
	const wall = wallInstant(value)
	if (!wall) return null
	const suffix = /(?:Z|[+-]\d{2}:\d{2})$/.exec(wall)?.[0]
	if (!suffix) return null
	const offset = suffix === 'Z' ? 0 :
		(Number(suffix.slice(1, 3)) * 60 + Number(suffix.slice(4, 6))) *
		(suffix.startsWith('+') ? 1 : -1)
	const shifted = new Date(Date.parse(wall) + (offset + minutes) * 60_000)
	return Number.isFinite(shifted.getTime()) ? `${shifted.toISOString().slice(0, 19)}${suffix}` : null
}

const stationRecord = (value: MavReservationStation | null): MavReservationStation | null =>
	value && STATION_CODE.test(value.code) && value.name.trim().length > 0
		? { code: value.code, name: value.name.trim() }
		: null

const safeResolveStation = (
	resolver: MavReservationStationResolver,
	station: MavReservationStationInput,
): MavReservationStation | null => {
	try {
		return stationRecord(resolver(station))
	} catch {
		return null
	}
}

const prepare = (
	request: ReservationRequest,
	resolveStation: MavReservationStationResolver,
): PreparedRequest | null => {
	if (request.firstClass || request.seats !== 1 || request.train.cancelled ||
		!request.train.category || !request.train.number ||
		!SUPPORTED_TRAIN_CATEGORIES.has(normalizedTrainCategory(request.train.category))) return null
	const departure = wallInstant(request.train.departure)
	const arrival = wallInstant(request.train.arrival)
	const returnDate = shiftedWallInstant(request.train.departure, 30)
	if (!departure || !arrival || !returnDate ||
		Date.parse(arrival) <= Date.parse(departure) || request.train.number.trim().length === 0) return null
	const origin = safeResolveStation(resolveStation, {
		extId: request.train.fromExtId, uic: request.train.fromUic, name: request.train.from,
	})
	const destination = safeResolveStation(resolveStation, {
		extId: request.train.toExtId, uic: request.train.toUic, name: request.train.to,
	})
	if (!origin || !destination || origin.code === destination.code ||
		(!origin.code.startsWith('0055') && !destination.code.startsWith('0055'))) return null
	return {
		origin,
		destination,
		departure,
		arrival,
		returnDate,
		trainCategory: normalizedTrainCategory(request.train.category),
		trainNumber: request.train.number.trim(),
	}
}

const requestBody = (prepared: PreparedRequest): Record<string, unknown> => ({
	offerkind: '4',
	startStationCode: prepared.origin.code,
	innerStationsCodes: [],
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
	isSupplementaryTicketsOnly: true,
	hasHungaryPass: false,
	travelStartDate: prepared.departure,
	travelReturnDate: prepared.returnDate,
	selectedServices: [62],
	selectedSearchServices: ['IK_CSAK_FELARAK', 'ATSZALLAS_NELKUL'],
	eszkozSzamok: [],
	isOfDetailedSearch: false,
	isFromTimeTable: false,
})

const looksLikeAccessBlock = (body: string): boolean =>
	/access (?:was )?denied|access policy|session could not be established|hozz\u00e1f\u00e9r\u00e9si szab\u00e1lyzat/i.test(body)

const looksLikeChallenge = (body: string): boolean =>
	/captcha|recaptcha|verify you are human|cloudflare|akamai/i.test(body)

const responseData = async (
	transport: Transport,
	pool: RequestPool,
	sessionId: string,
	prepared: PreparedRequest,
): Promise<unknown> => {
	let response: TransportResponse
	try {
		response = await pool.run(async () => {
			const result = await transport({
				url: MAV_RESERVATION_OFFER_ENDPOINT,
				method: 'POST',
				headers: {
					Accept: 'application/json, text/plain, */*',
					'Content-Type': 'application/json; charset=UTF-8',
					Language: 'en',
					Origin: MAV_WEB_ORIGIN,
					Referer: MAV_REFERER,
					'User-Agent': BROWSER_USER_AGENT,
					UserSessionId: JSON.stringify(sessionId),
				},
				body: JSON.stringify(requestBody(prepared)),
			})
			if (result.status === 429) throw new RateLimitError(result.status)
			return result
		})
	} catch (error) {
		if (error instanceof RateLimitError) throw new MavReservationProviderError('rate-limit', true)
		throw new MavReservationProviderError('network', true)
	}
	if (looksLikeAccessBlock(response.body)) {
		throw new MavReservationProviderError('access-block', false)
	}
	if (looksLikeChallenge(response.body)) throw new MavReservationProviderError('challenge', false)
	if (response.status >= 500) throw new MavReservationProviderError('server', true)
	if (response.status !== 200) throw new MavReservationProviderError('server', false)
	try {
		return JSON.parse(response.body) as unknown
	} catch {
		throw new MavReservationProviderError('invalid-response', false)
	}
}

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

const nativeMoneyMatches = (
	value: unknown,
	checkoutHuf: number,
	nativeEur: number,
): boolean => {
	const money = objectValue(value)
	return exactInteger(money?.amountInDefaultCurrency) === checkoutHuf &&
		closeMoney(finiteNumber(money?.amount) ?? Number.NaN, nativeEur) &&
		stringValue(objectValue(money?.currency)?.key) === 'EUR'
}

const checkoutMoneyMatches = (value: unknown, checkoutHuf: number): boolean => {
	const money = objectValue(value)
	return exactInteger(money?.amountInDefaultCurrency) === checkoutHuf &&
		exactInteger(money?.amount) === checkoutHuf &&
		stringValue(objectValue(money?.currency)?.key) === 'HUF'
}

const unheldPlaceReservation = (placeTicket: Record<string, unknown>): boolean => {
	const quota = objectValue(placeTicket.quotaReservationHandlingParams)
	return placeTicket.reserved === false && placeTicket.reservationFixed === false &&
		placeTicket.reservationCode === null && placeTicket.reservationID === null &&
		placeTicket.placeReservationServicesFilled === false && placeTicket.seatPosition === null &&
		placeTicket.carriageNumber === null && quota !== null && quota.reserved === false &&
		quota.reservationFixed === false && quota.reservationCode === null && quota.reservationID === null
}

const exactReservation = (
	value: unknown,
	prepared: PreparedRequest,
): ExactReservation | null | 'invalid' => {
	const route = objectValue(value)
	if (!route) return 'invalid'
	const departure = stringValue(objectValue(route.departure)?.time)
	const arrival = stringValue(objectValue(route.arrival)?.time)
	if (wallInstant(departure ?? '') !== prepared.departure ||
		wallInstant(arrival ?? '') !== prepared.arrival) return null
	if (route.orderDisabled !== false || route.pricingFailed !== false ||
		exactInteger(route.transfersCount) !== 0 || route.direction !== 'OneWay') return null
	const details = objectValue(route.details)
	const rawRoutes = Array.isArray(details?.routes) ? details.routes : null
	const rawTickets = Array.isArray(details?.tickets) ? details.tickets : null
	if (!rawRoutes || !rawTickets) return 'invalid'
	const routeParts = rawRoutes.map(objectValue)
	if (routeParts.some(part => part === null)) return 'invalid'
	const railRoutes = routeParts.filter((part): part is Record<string, unknown> => {
		const train = objectValue(part?.trainDetails)
		return Boolean(part && train && objectValue(train.trainKind) && stringValue(train.trainId) &&
			objectValue(train.modality)?.code === 100)
	})
	if (railRoutes.length !== 1) return null
	const rail = railRoutes[0]
	const train = objectValue(rail?.trainDetails)
	const category = stringValue(objectValue(train?.trainKind)?.sortName)
	const trainId = stringValue(train?.trainId)
	if (!rail || !train || !category || !trainId ||
		stringValue(objectValue(rail.startStation)?.code) !== prepared.origin.code ||
		stringValue(objectValue(rail.destionationStation)?.code) !== prepared.destination.code ||
		wallInstant(stringValue(objectValue(rail.departure)?.time) ?? '') !== prepared.departure ||
		wallInstant(stringValue(objectValue(rail.arrival)?.time) ?? '') !== prepared.arrival ||
		normalizedTrainCategory(category) !== prepared.trainCategory ||
		stringValue(train.trainNumber) !== prepared.trainNumber) return null

	const tickets = rawTickets.map(objectValue)
	if (tickets.some(ticket => ticket === null) || tickets.length !== 1) return 'invalid'
	const ticket = tickets[0]
	const price = ticket && objectValue(ticket.discountedGrossPrice)
	const checkoutHuf = exactInteger(price?.amountInDefaultCurrency)
	const nativeEur = finiteNumber(price?.amount)
	const currency = stringValue(objectValue(price?.currency)?.key)
	const fareId = ticket && stringValue(ticket.offerId)
	const fareName = ticket && stringValue(ticket.name)
	const placeTicket = ticket && objectValue(ticket.placeTicket)
	const placeTrain = objectValue(placeTicket?.train)
	if (!ticket || !price || checkoutHuf === null || checkoutHuf <= 0 || nativeEur === null ||
		nativeEur <= 0 || currency !== 'EUR' || !fareId || !fareName ||
		!/^HELYJEGY\s*\/\s*RESERVATION$/i.test(fareName) || ticket.serviceId !== '62' ||
		ticket.passengerId !== 0 || ticket.amount !== 1 || ticket.carClassNumber !== '2' ||
		ticket.carClassIndependent !== false || ticket.isGroup !== false || ticket.direction !== 'OneWay' ||
		ticket.trainDependent !== true || ticket.placeReservationNeeded !== true ||
		ticket.quotaReservationNeeded !== false || !nativeMoneyMatches(ticket.grossPrice, checkoutHuf, nativeEur) ||
		!nativeMoneyMatches(ticket.grossUnitPrice, checkoutHuf, nativeEur) ||
		!checkoutMoneyMatches(ticket.grossPriceExchanged, checkoutHuf) ||
		!checkoutMoneyMatches(ticket.grossUnitPriceExchanged, checkoutHuf) || !placeTicket ||
		!unheldPlaceReservation(placeTicket) || placeTicket.serviceCode !== '62' ||
		placeTicket.reservationType !== 'Normal' || placeTicket.reservationKind !== '2nd class' ||
		stringValue(placeTicket.trainCode) !== prepared.trainNumber ||
		stringValue(placeTicket.startStationCode) !== prepared.origin.code ||
		stringValue(placeTicket.endStationCode) !== prepared.destination.code ||
		wallInstant(stringValue(placeTicket.startTime) ?? '') !== prepared.departure ||
		wallInstant(stringValue(placeTicket.arriveTime) ?? '') !== prepared.arrival || !placeTrain ||
		stringValue(placeTrain.code) !== prepared.trainNumber || !stringValue(placeTrain.trainId)) return 'invalid'

	const travelClasses = Array.isArray(route.travelClasses) ? route.travelClasses.map(objectValue) : null
	if (!travelClasses || travelClasses.some(item => item === null)) return 'invalid'
	const second = travelClasses.filter(item => stringValue(item?.name) === '2')
	const classPrice = second.length === 1 ? objectValue(second[0]?.price) : null
	if (exactInteger(classPrice?.amountInDefaultCurrency) !== checkoutHuf ||
		!closeMoney(finiteNumber(classPrice?.amount) ?? Number.NaN, nativeEur) ||
		stringValue(objectValue(classPrice?.currency)?.uicCode) !== 'EUR') return 'invalid'
	const offerIdentity = stringValue(route.offerIdentity)
	const serializedOfferData = stringValue(route.serializedOfferData)
	let serializedLength = Number.POSITIVE_INFINITY
	try {
		serializedLength = JSON.stringify(route).length
	} catch {
		return 'invalid'
	}
	if (!offerIdentity || offerIdentity.length > 500 || !serializedOfferData ||
		serializedOfferData.length > 500_000 || serializedLength > 1_000_000) return 'invalid'
	return {
		departure: departure as string,
		arrival: arrival as string,
		trainId,
		offerIdentity,
		serializedOfferData,
		fareId,
		fareName,
		checkoutHuf,
		nativeEur,
		rawRoute: route,
	}
}

const bookingMatches = (
	booking: ReservationBooking | null,
	context: MavReservationBookingContext,
): booking is ReservationBooking => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.url)
	if (!state || state.providerId !== MAV_RESERVATION_PROVIDER_ID || !state.handoffToken ||
		state.originId !== context.origin.code || state.destinationId !== context.destination.code ||
		state.isoDay !== context.departure.slice(0, 10) || state.travelClass !== 'second' ||
		state.fareId !== context.fareId || state.fareName !== context.bookingFareName ||
		state.legs.length !== 1) return false
	const leg = state.legs[0]
	return Boolean(leg && leg.originId === context.origin.code &&
		leg.destinationId === context.destination.code && leg.departure === context.departure &&
		leg.arrival === context.arrival &&
		normalizedTrainCategory(leg.trainCategory) ===
			normalizedTrainCategory(context.request.train.category ?? '') &&
		leg.trainNumber === context.request.train.number)
}

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

/**
 * Every station MAV sells a seat from, read off the train DB returned.
 *
 * This replaced a three-station map (Budapest-Keleti, Wien Hbf, M\u00fcnchen Hbf)
 * that left every other Hungarian corridor without a seat comparison.
 */
export const resolveMavReservationStation: MavReservationStationResolver = station => {
	const resolved = resolveMavOperatorStation({
		identifiers: [
			...(station.extId ? [`eva:${station.extId}`] : []),
			...(station.uic ? [`uic:${station.uic}`] : []),
		],
		displayName: station.name,
	})
	return resolved ? { code: resolved.code, name: resolved.name } : null
}

/** Public MAV reservation-only quote provider for one exact second-class seat. */
export const createMavReservationProvider = ({
	transport,
	resolveStation,
	resolveExactBooking,
	pool = reservationProviderPool(MAV_RESERVATION_PROVIDER_ID),
	randomUuid = defaultRandomUuid,
}: MavReservationProviderOptions): MavReservationProvider => ({
	id: MAV_RESERVATION_PROVIDER_ID,
	name: 'M\u00c1V',
	experimental: true,
	supports: request => prepare(request, resolveStation) !== null,

	async quote (request): Promise<MavReservationProviderQuote> {
		const prepared = prepare(request, resolveStation)
		if (!prepared) return { kind: 'unavailable' }
		let sessionId: string
		try {
			sessionId = randomUuid()
		} catch {
			throw new MavReservationProviderError('invalid-response', false)
		}
		if (!UUID_V4.test(sessionId)) throw new MavReservationProviderError('invalid-response', false)
		const data = await responseData(transport, pool, sessionId, prepared)
		const root = objectValue(data)
		if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
			throw new MavReservationProviderError('invalid-response', false)
		}
		if (root.warningMessages.length > 0) {
			throw new MavReservationProviderError('incomplete-response', false)
		}
		const parsed = root.route.map(route => exactReservation(route, prepared))
		if (parsed.includes('invalid')) throw new MavReservationProviderError('invalid-response', false)
		const matches = parsed.filter((result): result is ExactReservation =>
			result !== null && result !== 'invalid')
		if (matches.length === 0) return { kind: 'unavailable' }
		if (matches.length !== 1) throw new MavReservationProviderError('incomplete-response', false)
		const exact = matches[0]
		const context: MavReservationBookingContext = {
			sessionId,
			request,
			origin: prepared.origin,
			destination: prepared.destination,
			departure: exact.departure,
			arrival: exact.arrival,
			trainId: exact.trainId,
			offerIdentity: exact.offerIdentity,
			serializedOfferData: exact.serializedOfferData,
			fareId: exact.fareId,
			fareName: exact.fareName,
			bookingFareName: MAV_RESERVATION_HANDOFF_FARE_NAME,
			checkoutHuf: exact.checkoutHuf,
			nativeEur: exact.nativeEur,
			rawRoute: exact.rawRoute,
		}
		let booking: ReservationBooking | null
		try {
			booking = await resolveExactBooking(context)
		} catch {
			throw new MavReservationProviderError('network', true)
		}
		if (!bookingMatches(booking, context)) {
			throw new MavReservationProviderError('incomplete-response', false)
		}
		return {
			kind: 'available',
			price: { amount: exact.checkoutHuf, currency: 'HUF' },
			booking,
			mavCheckoutEvidence: {
				checkout: {
					amount: exact.checkoutHuf,
					currency: 'HUF',
					field: 'amountInDefaultCurrency',
				},
				native: { amount: exact.nativeEur, currency: 'EUR', field: 'amount' },
			},
		}
	},
})
