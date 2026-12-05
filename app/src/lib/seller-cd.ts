import { sellerItinerariesMatch, sellerStationsMatch, type SellerItinerary } from './seller-match.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import {
	isCompleteSellerFareQuote, type SellerBookingLink, type SellerFareQuote,
	type SellerProviderBlocker, type SellerProviderFailure, type SellerQuoteProvider,
	type SellerQuoteRequest, type SellerQuoteResult,
} from './seller-quotes.js'
import type {
	CdExactBookingContext, CdExactBookingLink, CdExactBookingResolver, CdFareEvidence, CdFareEvidenceContext,
	CdFareEvidenceResolver, CdRawCandidate, CdSellerRoute, CdSellerRouteResolver,
	CdSellerStation,
} from './seller-cd-types.js'
import type { Transport } from './types.js'

export const CD_SELLER_ID = 'cd'

const API_BASE = 'https://ipws.cdis.cz/IP.svc/'
const APP_ID = '{A6AB5B3E-8A7E-4E84-9DC8-801561CE886F}'
const USER_DESCRIPTION = '294|34|MCP-Client|^|mcp-cd-server|en|US|440|1080|2154|1.0.0'
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const ISO_PARTS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/
const ISO_OFFSET = /(Z|([+-])(\d{2}):(\d{2}))$/
const CD_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/

/** Dependencies that keep route, fare proof and checkout automation independent. */
export interface CdSellerDependencies {
	transport: Transport
	resolveRoute: CdSellerRouteResolver
	resolveFareEvidence: CdFareEvidenceResolver
	resolveExactBooking: CdExactBookingResolver
}

interface ParsedConnection {
	status: 'valid' | 'unsupported' | 'invalid'
	candidate?: Omit<CdRawCandidate, 'sessionId' | 'handle' | 'priceFlags' | 'priceHellers' | 'rawPrice'>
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

interface PreflightSuccess {
	blocker: null
	route: CdSellerRoute
	departureMs: number
}

interface PreflightFailure {
	blocker: SellerProviderBlocker
	route: null
	departureMs: null
}

type Preflight = PreflightSuccess | PreflightFailure

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const nonEmptyString = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string,
): JsonFailure => ({ ok: false, failure: { code, retryable, message } })

const looksLikeChallenge = (body: string): boolean =>
	/captcha|turnstile|verify you are human|datadome|cloudflare/i.test(body)

const postJson = async (
	transport: Transport,
	path: string,
	body: Record<string, unknown>,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: `${API_BASE}${path}`,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				'User-Agent': 'okhttp/4.9.3',
			},
			body: JSON.stringify(body),
		})
	} catch {
		return failure('network', true, `\u010cD ${path} ist nicht erreichbar.`)
	}

	if (response.status === 429) {
		return failure('rate-limited', true, `\u010cD ${path} begrenzt die Anfragen.`)
	}
	if ((response.status === 401 || response.status === 403) && looksLikeChallenge(response.body)) {
		return failure('challenge', false, `\u010cD ${path} verlangt eine interaktive Pr\u00fcfung.`)
	}
	if (response.status === 401 || response.status === 403) {
		return failure('blocked', false, `\u010cD ${path} blockiert die Anfrage.`)
	}
	if (response.status >= 500) {
		return failure('network', true, `\u010cD ${path} antwortet mit HTTP ${response.status}.`)
	}
	if (response.status !== 200) {
		return failure('invalid-response', false, `\u010cD ${path} antwortet mit HTTP ${response.status}.`)
	}

	let decoded: unknown
	try {
		decoded = JSON.parse(response.body) as unknown
	} catch {
		return looksLikeChallenge(response.body)
			? failure('challenge', false, `\u010cD ${path} verlangt eine interaktive Pr\u00fcfung.`)
			: failure('invalid-response', false, `\u010cD ${path} liefert kein g\u00fcltiges JSON.`)
	}
	const envelope = objectValue(decoded)
	if (!envelope || !Object.prototype.hasOwnProperty.call(envelope, 'd')) {
		return failure('invalid-response', false, `\u010cD ${path} liefert keine Nutzdaten.`)
	}
	return { ok: true, data: envelope.d }
}

const passenger = { oPassenger: { iPassengerId: 5 }, iCount: 1, iAge: -1 }

const baseBody = (): Record<string, unknown> => ({
	iLang: 1,
	sAppID: APP_ID,
	sUserDesc: USER_DESCRIPTION,
})

const stationSearchBody = (station: CdSellerStation): Record<string, unknown> => ({
	...baseBody(),
	sMask: station.searchName,
	iMaxCount: 10,
})

const sessionBody = (): Record<string, unknown> => ({
	...baseBody(),
	sUser: '',
	sPwd: '',
	iTokenType: 1,
	oRegisterNotificationsSettings: {
		iNotificationMask: 2047,
		iInitialAdvance: 30,
		iDelayLimit: 5,
		iChangeAdvance: 5,
		iGetOffAdvance: 5,
	},
})

const requestedDeparture = (request: SellerQuoteRequest): number | null => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) return null
	if (request.itinerary.legs.length === 0 || request.itinerary.legs.some(leg => leg.mode !== 'rail')) return null
	const first = request.itinerary.legs[0]
	const last = request.itinerary.legs[request.itinerary.legs.length - 1]
	if (!first || !last || !sellerStationsMatch(first.origin, request.origin) ||
		!sellerStationsMatch(last.destination, request.destination)) return null
	for (const leg of request.itinerary.legs) {
		if (!sellerStationsMatch(leg.origin, leg.origin) || !sellerStationsMatch(leg.destination, leg.destination)) return null
		if (!leg.departure || !ISO_INSTANT.test(leg.departure) || !leg.arrival || !ISO_INSTANT.test(leg.arrival)) return null
		if (!nonEmptyString(leg.trainCategory) || !nonEmptyString(leg.trainNumber)) return null
	}
	if (!first.departure || first.departure.slice(0, 10) !== request.isoDay) return null
	const parts = first.departure.match(ISO_PARTS)
	if (!parts) return null
	const departureMs = Date.UTC(
		Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]),
		Number(parts[4]), Number(parts[5]), Number(parts[6] ?? '0'),
	)
	return Number.isSafeInteger(departureMs) ? departureMs : null
}

const preflight = (request: SellerQuoteRequest, resolveRoute: CdSellerRouteResolver): Preflight => {
	if (request.travelClass !== 'second') {
		return {
			blocker: { code: 'travel-class', reason: '\u010cD wird hier nur f\u00fcr die 2. Klasse gepr\u00fcft.' },
			route: null,
			departureMs: null,
		}
	}
	if (request.travellers.length !== 1 || request.travellers[0]?.type !== 'ERWACHSENER') {
		return {
			blocker: { code: 'party', reason: '\u010cD wird hier nur f\u00fcr genau eine erwachsene Person gepr\u00fcft.' },
			route: null,
			departureMs: null,
		}
	}
	if (request.travellers[0].bahncard !== null) {
		return {
			blocker: { code: 'bahncard', reason: 'Der \u010cD-Preis ber\u00fccksichtigt keine BahnCard.' },
			route: null,
			departureMs: null,
		}
	}
	if (request.travellers[0].deutschlandTicket === true) {
		return {
			blocker: { code: 'deutschland-ticket', reason: 'Der \u010cD-Preis ber\u00fccksichtigt kein Deutschlandticket.' },
			route: null,
			departureMs: null,
		}
	}
	if (request.bikeCarriage) {
		return {
			blocker: { code: 'add-on', reason: 'Der \u010cD-Preis enth\u00e4lt keine Fahrradmitnahme.' },
			route: null,
			departureMs: null,
		}
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) {
		return {
			blocker: { code: 'day', reason: '\u010cD braucht einen eindeutigen Reisetag.' },
			route: null,
			departureMs: null,
		}
	}
	const firstDeparture = request.itinerary.legs[0]?.departure
	if (firstDeparture && ISO_INSTANT.test(firstDeparture) && firstDeparture.slice(0, 10) !== request.isoDay) {
		return {
			blocker: { code: 'day', reason: 'Die \u010cD-Verbindung f\u00e4hrt nicht am gew\u00e4hlten Reisetag ab.' },
			route: null,
			departureMs: null,
		}
	}

	const departureMs = requestedDeparture(request)
	if (departureMs === null) {
		return {
			blocker: { code: 'itinerary', reason: '\u010cD braucht eine vollst\u00e4ndige Verbindung nur mit Z\u00fcgen.' },
			route: null,
			departureMs: null,
		}
	}
	let route: CdSellerRoute | null = null
	try {
		route = resolveRoute(request)
	} catch {
		route = null
	}
	if (!route || route.trustReturnedStations === true) {
		return {
			blocker: { code: 'route', reason: 'F\u00fcr diese Verbindung fehlt eine gepr\u00fcfte \u010cD-Zuordnung.' },
			route: null,
			departureMs: null,
		}
	}
	return { blocker: null, route, departureMs }
}

const stationSearchResult = (
	data: unknown,
	expected: CdSellerStation,
): { iListID: number, sName: string } | null => {
	if (!Array.isArray(data)) return null
	const normalizeName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
	const matches: { iListID: number, sName: string }[] = []
	for (const raw of data) {
		const item = objectValue(objectValue(raw)?.oItem)
		const name = nonEmptyString(item?.sName)
		if (integer(item?.iListID) === expected.searchListId && name && normalizeName(name) === normalizeName(expected.searchName)) {
			matches.push({ iListID: expected.searchListId, sName: name })
		}
	}
	return matches.length === 1 ? matches[0] ?? null : null
}

/** Pin the key CD returned only after its station name and exact train matched. */
const confirmedRoute = (route: CdSellerRoute, rawConnection: Readonly<Record<string, unknown>>): CdSellerRoute => {
	const rawLegs = Array.isArray(rawConnection.aoTrains) ? rawConnection.aoTrains : []
	const pin = (station: CdSellerStation): CdSellerStation => {
		const keys = new Set<number>()
		for (const value of rawLegs) {
			const leg = objectValue(value)
			for (const suffix of ['1', '2']) {
				const key = integer(leg?.[`iStationKey${suffix}`])
				const name = nonEmptyString(leg?.[`sStationName${suffix}`])
				if (key !== null && name && station.stationNames.includes(name)) keys.add(key)
			}
		}
		return station.stationKeys.length > 0 ? station : { ...station, stationKeys: [...keys] }
	}
	return { ...route, origin: pin(route.origin), destination: pin(route.destination), stations: route.stations.map(pin) }
}

const requestForRoute = (request: SellerQuoteRequest, route: CdSellerRoute): SellerQuoteRequest => {
	const stations = [route.origin, route.destination, ...route.stations]
	const mapped = (station: SellerQuoteRequest['origin']) => stations.find(candidate => sellerStationsMatch(candidate.identity, station))?.identity ?? station
	return {
		...request, origin: mapped(request.origin), destination: mapped(request.destination),
		itinerary: { legs: request.itinerary.legs.map(leg => ({
			...leg, origin: leg.origin ? mapped(leg.origin) : null, destination: leg.destination ? mapped(leg.destination) : null,
		})) },
	}
}

const mappedStations = (route: CdSellerRoute): readonly CdSellerStation[] =>
	[route.origin, route.destination, ...route.stations]

const stationIdentity = (
	route: CdSellerRoute,
	keyValue: unknown,
	nameValue: unknown,
): CdSellerStation | null => {
	const key = integer(keyValue)
	const name = nonEmptyString(nameValue)
	if (key === null || name === null) return null
	// A station CD confirmed under its own name is that station; the numeric key
	// is pinned only where one was measured, and then it still has to match.
	const mapped = mappedStations(route).find(station =>
		station.stationNames.includes(name) &&
		(station.stationKeys.length === 0 || station.stationKeys.includes(key))) ?? null
	if (mapped || route.trustReturnedStations !== true) return mapped
	return {
		searchListId: route.origin.searchListId,
		searchName: name,
		stationKeys: [key],
		stationNames: [name],
		identity: { identifiers: [`cd:${key}`], displayName: name },
	}
}

const offsetMinutes = (reference: string, match: RegExpMatchArray): number | null => {
	const sign = match[2]
	const hours = match[3]
	const minutes = match[4]
	if (sign && hours && minutes) {
		const value = Number(hours) * 60 + Number(minutes)
		return sign === '+' ? value : -value
	}
	const referenceOffset = reference.match(ISO_OFFSET)
	if (!referenceOffset) return null
	if (referenceOffset[1] === 'Z') return 0
	if (!referenceOffset[2] || !referenceOffset[3] || !referenceOffset[4]) return null
	const value = Number(referenceOffset[3]) * 60 + Number(referenceOffset[4])
	return referenceOffset[2] === '+' ? value : -value
}

const cdInstant = (raw: unknown, reference: string | null): string | null => {
	if (!reference || !ISO_INSTANT.test(reference)) return null
	const value = nonEmptyString(raw)
	const match = value?.match(CD_DATE)
	if (!match?.[1]) return null
	const offset = offsetMinutes(reference, match)
	if (offset === null) return null
	const milliseconds = Number(match[1]) - offset * 60_000
	if (!Number.isSafeInteger(milliseconds)) return null
	const date = new Date(milliseconds)
	return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

const parseConnection = (
	rawValue: unknown,
	route: CdSellerRoute,
	requestedItinerary: SellerItinerary,
): ParsedConnection => {
	const raw = objectValue(rawValue)
	if (!raw) return { status: 'invalid' }
	const connectionId = integer(raw.iID)
	if (connectionId === null || connectionId <= 0 || !Array.isArray(raw.aoTrains) || raw.aoTrains.length === 0) {
		return { status: 'invalid' }
	}
	if (raw.aoTrains.length !== requestedItinerary.legs.length) return { status: 'unsupported' }
	const legs: SellerItinerary['legs'][number][] = []
	for (let index = 0; index < raw.aoTrains.length; index += 1) {
		const rawLegValue = raw.aoTrains[index]
		const requestedLeg = requestedItinerary.legs[index]
		const rawLeg = objectValue(rawLegValue)
		if (!rawLeg || !requestedLeg) return { status: 'invalid' }
		const transportDetail = objectValue(rawLeg.oTransportDetail)
		if (integer(transportDetail?.iTrCat) !== 1 || integer(transportDetail?.iType) !== 1) {
			return { status: 'unsupported' }
		}
		// CD's own search asked about these two ends, so its answer is for them
		// even when it boards at a station of its own - Berlin Hbf comes back as
		// Berlin Hbf (tief). Every stop in between still has to be named.
		const trusted = route.trustReturnedStations === true
		const firstLeg = index === 0
		const finalLeg = index === raw.aoTrains.length - 1
		const origin = trusted && firstLeg
			? route.origin
			: stationIdentity(route, rawLeg.iStationKey1, rawLeg.sStationName1)
		const destination = trusted && finalLeg
			? route.destination
			: stationIdentity(route, rawLeg.iStationKey2, rawLeg.sStationName2)
		const departure = cdInstant(rawLeg.dtDateTime1, requestedLeg.departure)
		const arrival = cdInstant(rawLeg.dtDateTime2, requestedLeg.arrival)
		const trainCategory = nonEmptyString(rawLeg.sType)
		const trainNumber = nonEmptyString(rawLeg.sNum1)
		if (!origin || !destination) return { status: 'unsupported' }
		if (!departure || !arrival || !trainCategory || !trainNumber) {
			return { status: 'invalid' }
		}
		legs.push({
			mode: 'rail',
			origin: origin.identity,
			destination: destination.identity,
			departure,
			arrival,
			trainCategory,
			trainNumber,
		})
	}
	return {
		status: 'valid',
		candidate: {
			connectionId,
			connectionFlags: integer(raw.iFlags),
			itinerary: { legs },
			rawConnection: raw,
		},
	}
}

const providerId = (identifiers: readonly string[]): string | null => {
	const value = identifiers.find(identifier => identifier.startsWith(`${CD_SELLER_ID}:`))
		?.slice(`${CD_SELLER_ID}:`.length).trim()
	return value && /^\d{7}$/.test(value) ? value : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const exactBooking = (
	booking: CdExactBookingLink | null,
	context: CdExactBookingContext,
): booking is CdExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const legs = context.request.itinerary.legs.filter(leg => leg.mode !== 'walking')
	if (!state || !state.handoffToken || state.providerId !== CD_SELLER_ID || !originId || !destinationId ||
		state.originId !== originId || state.destinationId !== destinationId ||
		state.isoDay !== context.request.isoDay || state.travelClass !== context.request.travelClass ||
		state.fareId !== context.fare.fareId || state.fareName !== context.fare.fareName ||
		state.legs.length !== legs.length) return false
	return state.legs.every((stateLeg, index) => {
		const leg = legs[index]
		if (!leg || !leg.origin || !leg.destination || !leg.departure || !leg.arrival ||
			!leg.trainCategory || !leg.trainNumber) return false
		return stateLeg.originId === providerId(leg.origin.identifiers) &&
			stateLeg.destinationId === providerId(leg.destination.identifiers) &&
			stateLeg.departure === leg.departure && stateLeg.arrival === leg.arrival &&
			normalizedTrain(stateLeg.trainCategory) === normalizedTrain(leg.trainCategory) &&
			stateLeg.trainNumber === leg.trainNumber
	})
}

const fareEvidenceIsComplete = (fare: CdFareEvidence | null): fare is CdFareEvidence =>
	fare !== null &&
	fare.fareId.trim().length > 0 &&
	fare.fareName.trim().length > 0 &&
	fare.operators.every(operator => operator.id.trim().length > 0 && operator.name.trim().length > 0)

const toQuote = (
	context: CdExactBookingContext,
	booking: SellerBookingLink,
): SellerFareQuote => ({
	id: `${CD_SELLER_ID}-${context.connectionId}-${context.fare.fareId}`,
	providerId: CD_SELLER_ID,
	seller: { id: CD_SELLER_ID, name: '\u010cD' },
	operators: [...context.fare.operators],
	fareName: context.fare.fareName,
	quotedFor: {
		origin: context.request.origin,
		destination: context.request.destination,
		isoDay: context.request.isoDay,
		travelClass: context.request.travelClass,
	},
	itinerary: context.itinerary,
	total: { amount: context.priceHellers / 100, currency: 'CZK' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: context.fare.requiredFees,
		requiredAddOns: context.fare.requiredAddOns,
	},
	terms: context.fare.terms,
	discounts: {
		bahnCard: 'not-applicable',
		deutschlandTicket: 'not-applicable',
	},
	booking,
})

const incompleteResult = (message: string): SellerQuoteResult => ({
	kind: 'failure',
	failure: { code: 'incomplete-response', retryable: false, message },
})

/** Create the fail-closed CD full-ticket seller adapter. */
export const createCdSellerProvider = ({
	transport,
	resolveRoute,
	resolveFareEvidence,
	resolveExactBooking,
}: CdSellerDependencies): SellerQuoteProvider => ({
	id: CD_SELLER_ID,
	name: '\u010cD',

	blocks (request): SellerProviderBlocker | null {
		return preflight(request, resolveRoute).blocker
	},

	async quotes (request): Promise<SellerQuoteResult> {
		const checked = preflight(request, resolveRoute)
		if (checked.blocker) return { kind: 'success', quotes: [] }

		const [originResult, destinationResult] = await Promise.all([
			postJson(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(checked.route.origin)),
			postJson(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(checked.route.destination)),
		])
		if (!originResult.ok) return { kind: 'failure', failure: originResult.failure }
		if (!destinationResult.ok) return { kind: 'failure', failure: destinationResult.failure }
		const origin = stationSearchResult(originResult.data, checked.route.origin)
		const destination = stationSearchResult(destinationResult.data, checked.route.destination)
		if (!origin || !destination) {
			return {
				kind: 'failure',
				failure: {
					code: 'unsupported-response',
					retryable: false,
					message: '\u010cD best\u00e4tigt die hinterlegte Stationszuordnung nicht.',
				},
			}
		}
		const route: CdSellerRoute = {
			...checked.route,
			origin: { ...checked.route.origin, searchName: origin.sName, stationNames: [...new Set([...checked.route.origin.stationNames, origin.sName])] },
			destination: { ...checked.route.destination, searchName: destination.sName, stationNames: [...new Set([...checked.route.destination.stationNames, destination.sName])] },
		}

		const sessionResult = await postJson(transport, 'CreateSession', sessionBody())
		if (!sessionResult.ok) return { kind: 'failure', failure: sessionResult.failure }
		const sessionId = nonEmptyString(objectValue(sessionResult.data)?.sSessionID)
		if (!sessionId) return incompleteResult('\u010cD liefert keine Sitzungs-ID.')

		const searchResult = await postJson(transport, 'SearchConnectionInfo1', {
			iLang: 1,
			sSessionID: sessionId,
			oFrom: origin,
			oTo: destination,
			aoVia: [],
			aoChange: [],
			dtDateTime: `/Date(${checked.departureMs})/`,
			bIsDep: true,
			oConnParms: { iSearchConnectionFlags: 0, iCarrier: 2 },
			iMaxObjectsCount: 0,
			iMaxCount: 8,
			oPriceRequestClass: { iClass: 2, bBusiness: false },
			aoPassengers: [passenger],
		})
		if (!searchResult.ok) return { kind: 'failure', failure: searchResult.failure }
		const searchData = objectValue(searchResult.data)
		const handle = integer(searchData?.iHandle)
		const rawConnections = objectValue(objectValue(searchData?.oConnInfo))?.aoConnections
		if (handle === null || handle <= 0 || !Array.isArray(rawConnections)) {
			return incompleteResult('\u010cD liefert keine vollst\u00e4ndige Verbindungsliste.')
		}
		if (rawConnections.length === 0) return { kind: 'success', quotes: [] }

		const parsed = rawConnections.map(raw => parseConnection(raw, route, request.itinerary))
		const valid = parsed.flatMap(item => item.status === 'valid' && item.candidate ? [item.candidate] : [])
		if (valid.length === 0 && parsed.some(item => item.status === 'invalid')) {
			return {
				kind: 'failure',
				failure: {
					code: 'invalid-response',
					retryable: false,
					message: '\u010cD liefert keine vollst\u00e4ndig lesbare Verbindung.',
				},
			}
		}
		const matching = valid.filter(candidate =>
			sellerItinerariesMatch(candidate.itinerary, request.itinerary))
		if (matching.length === 0) return { kind: 'success', quotes: [] }

		const priceResult = await postJson(transport, 'GetConnectionsPrice', {
			iLang: 1,
			sSessionID: sessionId,
			iHandle: handle,
			aiConnID: matching.map(candidate => candidate.connectionId),
			oPriceRequest: {
				aoPassengers: [passenger],
				iConnHandleThere: 0,
				iConnIDThere: 0,
				oClass: { iClass: 2, bBusiness: false },
				iDocType: 1,
			},
			bStopIfAgeError: true,
		})
		if (!priceResult.ok) return { kind: 'failure', failure: priceResult.failure }
		if (!Array.isArray(priceResult.data) || priceResult.data.length !== matching.length) {
			return incompleteResult('\u010cD liefert nicht f\u00fcr jede passende Verbindung einen Preis.')
		}

		const quotes: SellerFareQuote[] = []
		let missingFareEvidence = false
		let missingBooking = false
		for (let index = 0; index < matching.length; index += 1) {
			const rawPrice = objectValue(priceResult.data[index])
			const priceHellers = integer(rawPrice?.iPrice)
			if (!rawPrice || priceHellers === null || priceHellers <= 0) {
				return incompleteResult('\u010cD liefert keinen vollst\u00e4ndigen Gesamtpreis.')
			}
			const rawCandidate = matching[index]
			if (!rawCandidate) continue
			const candidateRoute = confirmedRoute(route, rawCandidate.rawConnection)
			const evidenceContext: CdFareEvidenceContext = {
				...rawCandidate,
				sessionId,
				handle,
				priceFlags: integer(rawPrice.iFlags),
				priceHellers,
				rawPrice,
				request: requestForRoute(request, candidateRoute),
				route: candidateRoute,
			}
			let fare: CdFareEvidence | null = null
			try {
				fare = await resolveFareEvidence(evidenceContext)
			} catch {
				return {
					kind: 'failure',
					failure: {
						code: 'network',
						retryable: true,
						message: '\u010cD konnte den Tarif nicht best\u00e4tigen.',
					},
				}
			}
			if (!fareEvidenceIsComplete(fare)) {
				missingFareEvidence = true
				continue
			}
			const bookingContext: CdExactBookingContext = { ...evidenceContext, fare }
			let booking: CdExactBookingLink | null = null
			try {
				booking = await resolveExactBooking(bookingContext)
			} catch {
				return {
					kind: 'failure',
					failure: {
						code: 'network',
						retryable: true,
						message: '\u010cD konnte die Buchung nicht vorbereiten.',
					},
				}
			}
			if (!exactBooking(booking, bookingContext)) {
				missingBooking = true
				continue
			}
			const quote = toQuote(bookingContext, booking)
			if (!isCompleteSellerFareQuote(quote)) {
				missingFareEvidence = true
				continue
			}
			quotes.push(quote)
		}
		if (quotes.length > 0) return { kind: 'success', quotes }
		if (missingBooking) {
			return {
				kind: 'failure',
				failure: {
					code: 'unsupported-response',
					retryable: false,
					message: '\u010cD konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
				},
			}
		}
		if (missingFareEvidence) {
			return incompleteResult('Der \u010cD-Preis nennt den genauen Tarif und seine Bedingungen nicht.')
		}
		return { kind: 'success', quotes: [] }
	},
})
