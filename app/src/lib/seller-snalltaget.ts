import { sellerStationsMatch, type SellerStationIdentity } from './seller-match.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'

export const SNALLTAGET_SELLER_ID = 'snalltaget'
export const SNALLTAGET_TOKEN_ENDPOINT = 'https://boka.snalltaget.se/token/v2'
export const SNALLTAGET_SEARCH_ENDPOINT =
	'https://apiv2.snalltaget.se/orientation/searchjourney'
/** Exact public service pairs measured for Hamburg - Stockholm on 2026-09-10. */
export const SNALLTAGET_RAIL_SERVICES: Readonly<Record<string, string>> = {
	STNIGHT: 'SLEEPER_RAIL_SERVICE',
	STTRAIN: 'LONG_DISTANCE_TRAINS',
}

const SITE_ORIGIN = 'https://www.snalltaget.se'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/
const UIC = /^\d{9}$/
const TOKEN = /^[A-Za-z0-9._~-]{20,8192}$/

/** The official search value and exact UIC identity used by Snalltåget. */
export interface SnalltagetStationRecord {
	searchValue: string
	uicCode: string
	name: string
}

export interface SnalltagetExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Public quote evidence needed to find the same fare in a fresh official search. */
export interface SnalltagetExactBookingContext {
	request: SellerQuoteRequest
	searchRequest: SnalltagetSearchRequest
	routeId: string
	legId: string
	trainNumber: string
	departureTime: string
	arrivalTime: string
	originUic: string
	destinationUic: string
	bundleId: string
	productFamilyId: 'SPSF' | 'SPFF'
	flexibility: 'rebookable' | 'refundable'
	fareName: string
	totalSek: number
}

export type SnalltagetExactBookingResolver = (
	context: SnalltagetExactBookingContext,
) => Promise<SnalltagetExactBookingLink | null>

/** Dependencies for Snalltåget's anonymous quote flow. */
export interface SnalltagetSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): SnalltagetStationRecord | null
	resolveExactBooking: SnalltagetExactBookingResolver
}

export interface SnalltagetSearchRequest {
	origin: string
	destination: string
	departure: string
	oppositedate: null
	passengers: [{ type: 'AD' }]
	travelWithpet: false
}

interface PreparedRequest {
	origin: SnalltagetStationRecord
	destination: SnalltagetStationRecord
	search: SnalltagetSearchRequest
}

interface ParsedBundle {
	bundleId: string
	productFamilyId: 'SPSF' | 'SPFF'
	flexibility: 'rebookable' | 'refundable'
	totalSek: number
}

interface ParsedRoute {
	routeId: string
	legId: string
	trainNumber: string
	departureTime: string
	arrivalTime: string
	originUic: string
	destinationUic: string
	bundles: ParsedBundle[]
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

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const responseFailure = (status: number, body: string): SellerProviderFailure => {
	if (status === 429) return { code: 'rate-limited', retryable: true, message: null }
	if (status === 401 || status === 403) {
		return {
			code: /captcha|access denied|verify you are human|request is blocked/i.test(body)
				? 'challenge' : 'blocked',
			retryable: false,
			message: null,
		}
	}
	if (status >= 500) return { code: 'network', retryable: true, message: null }
	return { code: 'invalid-response', retryable: false, message: null }
}

const tokenRequest = async (transport: Transport): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: SNALLTAGET_TOKEN_ENDPOINT,
			method: 'GET',
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en-GB,en;q=0.9',
				'Content-Type': 'application/json',
				Referer: `${SITE_ORIGIN}/`,
				'User-Agent': BROWSER_USER_AGENT,
			},
			body: null,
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

const searchRequest = async (
	transport: Transport,
	body: SnalltagetSearchRequest,
	accessToken: string,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: SNALLTAGET_SEARCH_ENDPOINT,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en-GB,en;q=0.9',
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json',
				Origin: SITE_ORIGIN,
				Referer: `${SITE_ORIGIN}/`,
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

const stationRecord = (value: SnalltagetStationRecord | null): SnalltagetStationRecord | null => {
	const searchValue = value && stringValue(value.searchValue)
	const name = value && stringValue(value.name)
	if (!value || !searchValue || searchValue.length > 80 || !UIC.test(value.uicCode) ||
		!name || name.length > 180) return null
	return { searchValue, uicCode: value.uicCode, name }
}

const resolvedStation = (
	resolve: SnalltagetSellerProviderOptions['resolveStation'],
	station: SellerStationIdentity,
): SnalltagetStationRecord | null => {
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
			(Number.isInteger(traveller.age) && traveller.age >= 26 && traveller.age <= 64)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const prepareRequest = (
	request: SellerQuoteRequest,
	resolve: SnalltagetSellerProviderOptions['resolveStation'],
): { blocker: SellerProviderBlocker | null, prepared: PreparedRequest | null } => {
	if (!validIsoDay(request.isoDay)) return { blocker: { code: 'day', reason: null }, prepared: null }
	if (request.travelClass !== 'second') {
		return { blocker: { code: 'travel-class', reason: null }, prepared: null }
	}
	if (!oneSupportedAdult(request)) return { blocker: { code: 'party', reason: null }, prepared: null }
	if (request.bikeCarriage) return { blocker: { code: 'add-on', reason: null }, prepared: null }
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination || origin.uicCode === destination.uicCode) {
		return { blocker: { code: 'route', reason: null }, prepared: null }
	}
	if (request.itinerary.legs.length !== 1) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	const leg = request.itinerary.legs[0]
	if (!leg || leg.mode !== 'rail' || !leg.origin || !leg.destination ||
		!validInstant(leg.departure) || !validInstant(leg.arrival) ||
		Date.parse(leg.arrival) <= Date.parse(leg.departure) ||
		leg.departure.slice(0, 10) !== request.isoDay || !stringValue(leg.trainCategory) ||
		!stringValue(leg.trainNumber) || !sellerStationsMatch(leg.origin, request.origin) ||
		!sellerStationsMatch(leg.destination, request.destination) ||
		resolvedStation(resolve, leg.origin)?.uicCode !== origin.uicCode ||
		resolvedStation(resolve, leg.destination)?.uicCode !== destination.uicCode) {
		return { blocker: { code: 'itinerary', reason: null }, prepared: null }
	}
	return {
		blocker: null,
		prepared: {
			origin,
			destination,
			search: {
				origin: origin.searchValue,
				destination: destination.searchValue,
				departure: request.isoDay,
				oppositedate: null,
				passengers: [{ type: 'AD' }],
				travelWithpet: false,
			},
		},
	}
}

const exactRequiredItem = (
	value: unknown,
	legId: string,
	productFamilyId: 'SPSF' | 'SPFF',
	totalSek: number,
): boolean => {
	const item = objectValue(value)
	if (!item || booleanValue(item.required) !== true ||
		stringValue(item.productFamilyId) !== productFamilyId ||
		finiteNumber(item.price) !== totalSek || !Array.isArray(item.legIds) ||
		item.legIds.length !== 1 || item.legIds[0] !== legId ||
		!Array.isArray(item.passengerFares) || item.passengerFares.length !== 1) return false
	const fare = objectValue(item.passengerFares[0])
	if (!fare || stringValue(fare.passengerId) !== 'passenger_1' ||
		finiteNumber(fare.price) !== totalSek) return false
	if (productFamilyId === 'SPSF') {
		return stringValue(item.comfortZoneCode) === 'REBOOK' &&
			stringValue(item.productCode) === 'SP_REBOOK' &&
			/rebookable.*24 hours before departure/i.test(stringValue(item.description) ?? '')
	}
	return stringValue(item.comfortZoneCode) === 'REFUND' &&
		stringValue(item.productCode) === 'SP_REFUND' &&
		/refundable.*before departure time/i.test(stringValue(item.description) ?? '')
}

const parsedBundle = (
	value: unknown,
	legId: string,
	productFamilies: Map<string, Record<string, unknown>>,
): ParsedBundle | null => {
	const bundle = objectValue(value)
	const familyId = bundle && stringValue(bundle.productFamilyId)
	if (!bundle || (familyId !== 'SPSF' && familyId !== 'SPFF')) return null
	const family = productFamilies.get(familyId)
	const totalSek = finiteNumber(bundle.price)
	const originalPrice = finiteNumber(bundle.originalPrice)
	const flexibility = stringValue(bundle.flexibility)
	const expectedFlexibility = familyId === 'SPSF' ? 'rebookable' : 'refundable'
	const expectedLevel = familyId === 'SPSF' ? 'SEMI_FLEXIBLE' : 'FULL_FLEXIBLE'
	if (!family || stringValue(family.id) !== familyId || stringValue(family.code) !== familyId ||
		stringValue(family.name) !== 'Seat' || stringValue(family.travelClass) !== 'SECOND' ||
		stringValue(family.comfortClass) !== 'STANDARD' ||
		stringValue(family.flexLevel) !== expectedLevel || totalSek === null || totalSek <= 0 ||
		totalSek > 100_000 || originalPrice === null || Math.abs(originalPrice - totalSek) > 0.01 ||
		flexibility !== expectedFlexibility || !Array.isArray(bundle.requiredItems) ||
		bundle.requiredItems.length !== 1 ||
		!exactRequiredItem(bundle.requiredItems[0], legId, familyId, totalSek) ||
		!Array.isArray(bundle.options)) return null
	const bundleId = stringValue(bundle.id)
	if (!bundleId || bundleId.length > 4_000) return null
	return {
		bundleId,
		productFamilyId: familyId,
		flexibility: expectedFlexibility,
		totalSek: Number(totalSek.toFixed(2)),
	}
}

const parsedRoute = (
	data: unknown,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): { valid: boolean, route: ParsedRoute | null } => {
	const root = objectValue(data)
	const offer = root && objectValue(root.offer)
	if (!offer || !Array.isArray(offer.productFamilies) || !Array.isArray(offer.comfortZones) ||
		!Array.isArray(offer.travels) || !Array.isArray(offer.passengers)) {
		return { valid: false, route: null }
	}
	if (offer.passengers.length !== 1) return { valid: false, route: null }
	const passenger = objectValue(offer.passengers[0])
	if (!passenger || stringValue(passenger.id) !== 'passenger_1' || stringValue(passenger.type) !== 'AD' ||
		!Array.isArray(passenger.travelDocuments) || passenger.travelDocuments.length !== 0) {
		return { valid: false, route: null }
	}
	const productFamilies = new Map<string, Record<string, unknown>>()
	for (const value of offer.productFamilies) {
		const family = objectValue(value)
		const id = family && stringValue(family.id)
		if (!family || !id || productFamilies.has(id)) return { valid: false, route: null }
		productFamilies.set(id, family)
	}
	const comfortCodes = offer.comfortZones.map(value => stringValue(objectValue(value)?.code))
	if (!comfortCodes.includes('REBOOK') || !comfortCodes.includes('REFUND')) {
		return { valid: false, route: null }
	}
	const requestedLeg = request.itinerary.legs[0]
	if (!requestedLeg) return { valid: false, route: null }
	const matches: ParsedRoute[] = []
	for (const travelValue of offer.travels) {
		const travel = objectValue(travelValue)
		if (!travel || !Array.isArray(travel.routes)) return { valid: false, route: null }
		for (const routeValue of travel.routes) {
			const route = objectValue(routeValue)
			if (!route || !Array.isArray(route.legs) || !Array.isArray(route.bundles)) {
				return { valid: false, route: null }
			}
			if (route.legs.length !== 1) continue
			const leg = objectValue(route.legs[0])
			const departureStation = leg && objectValue(leg.departureStation)
			const arrivalStation = leg && objectValue(leg.arrivalStation)
			const serviceType = leg && objectValue(leg.serviceType)
			const routeId = stringValue(route.id)
			const legId = leg && stringValue(leg.id)
			const trainNumber = leg && stringValue(leg.serviceName)
			const departureTime = departureStation && stringValue(departureStation.departureTimestamp)
			const arrivalTime = arrivalStation && stringValue(arrivalStation.arrivalTimestamp)
			const originUic = departureStation && stringValue(departureStation.uicStationCode)
			const destinationUic = arrivalStation && stringValue(arrivalStation.uicStationCode)
			if (!leg || !routeId || !legId || !trainNumber || !departureTime || !arrivalTime ||
				!LOCAL_DATE_TIME.test(departureTime) || !LOCAL_DATE_TIME.test(arrivalTime) ||
				!originUic || !destinationUic || !UIC.test(originUic) || !UIC.test(destinationUic) ||
				!serviceType || !stringValue(serviceType.code) ||
				SNALLTAGET_RAIL_SERVICES[String(serviceType.code)] !== stringValue(serviceType.modality) ||
				stringValue(serviceType.name) !== 'Sn\u00e4llt\u00e5get' ||
				!Array.isArray(leg.salesRestrictions)) return { valid: false, route: null }
			if (originUic !== prepared.origin.uicCode || destinationUic !== prepared.destination.uicCode ||
				departureTime.slice(0, 16) !== requestedLeg.departure?.slice(0, 16) ||
				arrivalTime.slice(0, 16) !== requestedLeg.arrival?.slice(0, 16) ||
				trainNumber.replace(/^0+/, '') !== requestedLeg.trainNumber?.trim().replace(/^0+/, '') ||
				leg.salesRestrictions.length !== 0) continue
			const bundles = route.bundles
				.map(value => parsedBundle(value, legId, productFamilies))
				.filter((value): value is ParsedBundle => value !== null)
			const desired = bundles.filter(bundle => bundle.productFamilyId === 'SPSF' ||
				bundle.productFamilyId === 'SPFF')
			if (desired.length !== 2 || new Set(desired.map(bundle => bundle.productFamilyId)).size !== 2) continue
			matches.push({
				routeId,
				legId,
				trainNumber,
				departureTime,
				arrivalTime,
				originUic,
				destinationUic,
				bundles: desired,
			})
		}
	}
	return { valid: true, route: matches.length === 1 ? matches[0] ?? null : null }
}

const terms = (bundle: ParsedBundle): SellerFareTerms => bundle.productFamilyId === 'SPSF'
	? {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'not-permitted', exchange: 'permitted-with-fee',
		seatReservation: 'included', localTransit: 'not-included',
	}
	: {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'permitted-with-fee', exchange: 'not-permitted',
		seatReservation: 'included', localTransit: 'not-included',
	}

const quoteName = (bundle: ParsedBundle): string =>
	bundle.productFamilyId === 'SPSF' ? 'Sitzplatz - umbuchbar' : 'Sitzplatz - erstattbar'

const quotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	options: SnalltagetSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const tokenResult = await tokenRequest(options.transport)
	if (!tokenResult.ok) return { kind: 'failure', failure: tokenResult.failure }
	const tokenData = objectValue(tokenResult.data)
	const accessToken = tokenData && stringValue(tokenData.access_token)
	const expiresIn = tokenData && finiteNumber(tokenData.expires_in)
	if (!accessToken || !TOKEN.test(accessToken) || expiresIn === null ||
		!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 3_600) {
		return failure('invalid-response', false)
	}
	const search = await searchRequest(options.transport, prepared.search, accessToken)
	if (!search.ok) return { kind: 'failure', failure: search.failure }
	const parsed = parsedRoute(search.data, request, prepared)
	if (!parsed.valid) return failure('invalid-response', false)
	if (!parsed.route) return { kind: 'success', quotes: [] }
	const ordered = [...parsed.route.bundles].sort((left, right) => {
		if (left.totalSek !== right.totalSek) return left.totalSek - right.totalSek
		return left.productFamilyId === 'SPFF' ? -1 : 1
	})
	const result: SellerFareQuote[] = []
	for (const bundle of ordered) {
		const context: SnalltagetExactBookingContext = {
			request,
			searchRequest: prepared.search,
			routeId: parsed.route.routeId,
			legId: parsed.route.legId,
			trainNumber: parsed.route.trainNumber,
			departureTime: parsed.route.departureTime,
			arrivalTime: parsed.route.arrivalTime,
			originUic: parsed.route.originUic,
			destinationUic: parsed.route.destinationUic,
			bundleId: bundle.bundleId,
			productFamilyId: bundle.productFamilyId,
			flexibility: bundle.flexibility,
			fareName: quoteName(bundle),
			totalSek: bundle.totalSek,
		}
		let booking: SnalltagetExactBookingLink | null
		try {
			booking = await options.resolveExactBooking(context)
		} catch {
			booking = null
		}
		if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') continue
		result.push({
			id: `${SNALLTAGET_SELLER_ID}:${parsed.route.routeId}:${bundle.productFamilyId}`,
			providerId: SNALLTAGET_SELLER_ID,
			seller: { id: SNALLTAGET_SELLER_ID, name: 'Sn\u00e4llt\u00e5get' },
			operators: [{ id: SNALLTAGET_SELLER_ID, name: 'Sn\u00e4llt\u00e5get' }],
			fareName: quoteName(bundle),
			quotedFor: {
				origin: request.origin,
				destination: request.destination,
				isoDay: request.isoDay,
				travelClass: request.travelClass,
			},
			itinerary: request.itinerary,
			total: { amount: bundle.totalSek, currency: 'SEK' },
			completeness: {
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'included',
			},
			terms: terms(bundle),
			discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applied' },
			booking,
		})
	}
	return { kind: 'success', quotes: result }
}

/** Create Snalltåget's direct read-only seller provider. */
export const createSnalltagetSellerProvider = (
	options: SnalltagetSellerProviderOptions,
): SellerQuoteProvider => ({
	id: SNALLTAGET_SELLER_ID,
	name: 'Sn\u00e4llt\u00e5get',
	blocks (request) {
		return prepareRequest(request, options.resolveStation).blocker
	},
	async quotes (request) {
		const preflight = prepareRequest(request, options.resolveStation)
		if (!preflight.prepared) return failure('unsupported-response', false)
		return quotes(request, preflight.prepared, options)
	},
})
