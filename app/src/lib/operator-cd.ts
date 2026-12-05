import { berlinOffsetMs } from './calendar.js'
import { resolveCdOperatorRoute } from './operator-cd-stations.js'
import type { EcbRateProvider } from './seller-fx.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import { isCompleteSellerFareQuote, type SellerFareQuote, type SellerQuoteRequest } from './seller-quotes.js'
import type {
	CdExactBookingContext, CdExactBookingLink, CdExactBookingResolver, CdFareEvidence,
	CdFareEvidenceContext, CdFareEvidenceResolver, CdSellerRoute, CdSellerStation,
} from './seller-cd-types.js'
import { createRequestPool, type RequestPool } from './throttle.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

/** Stable registry id shared with the exact-itinerary \u010cD seller. */
export const CD_OPERATOR_ID = 'cd'
/** Bounded local-time anchors used to cover an opened travel day. */
export const CD_OPERATOR_DAY_ANCHOR_HOURS = [0, 6, 12, 18] as const
/** Maximum exact fares prepared after discovery and deduplication. */
export const CD_OPERATOR_MAX_CANDIDATES = 8

const API_BASE = 'https://ipws.cdis.cz/IP.svc/'
const APP_ID = '{A6AB5B3E-8A7E-4E84-9DC8-801561CE886F}'
const USER_DESCRIPTION = '294|34|MCP-Client|^|mcp-cd-server|en|US|440|1080|2154|1.0.0'
const CD_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

interface CdOperatorRoute extends OperatorRoute {
	origin: Station
	destination: Station
	cd: CdSellerRoute
}

interface CdDiscoveredCandidate {
	handle: number
	handleOrder: number
	connectionId: number
	connectionFlags: number | null
	itinerary: SellerQuoteRequest['itinerary']
	rawConnection: Readonly<Record<string, unknown>>
}

interface CdPricedCandidate extends CdDiscoveredCandidate {
	priceFlags: number | null
	priceHellers: number
	rawPrice: Readonly<Record<string, unknown>>
}

interface CdPriceBatchResult {
	candidates: CdPricedCandidate[]
	failure: Error | null
}

type ParsedCandidate =
	| { kind: 'valid', candidate: Omit<CdDiscoveredCandidate, 'handle' | 'handleOrder'> }
	| { kind: 'unsupported' | 'invalid' }

/** Dependencies for read-only discovery, fare proof, conversion and handoff. */
export interface CdOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveFareEvidence?: CdFareEvidenceResolver | null
	resolveExactBooking?: CdExactBookingResolver | null
	requestPool?: RequestPool
}

export type CdOperatorProvider = OperatorProvider

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const validDay = (isoDay: string): boolean => {
	if (!ISO_DAY.test(isoDay)) return false
	const parsed = Date.parse(`${isoDay}T12:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === isoDay
}

const isRoute = (route: OperatorRoute): route is CdOperatorRoute => {
	const value = objectValue(route)
	const cd = objectValue(value?.cd)
	return route.providerId === CD_OPERATOR_ID && objectValue(value?.origin) !== null &&
		objectValue(value?.destination) !== null && objectValue(cd?.origin) !== null &&
		objectValue(cd?.destination) !== null && Array.isArray(cd?.stations)
}

const oneSupportedAdult = (options: FareOptions): boolean =>
	options.travellers.length === 1 && options.travellers[0]?.type === 'ERWACHSENER'

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) return 'first-class'
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const looksLikeChallenge = (body: string): boolean =>
	/captcha|turnstile|verify you are human|datadome|cloudflare/i.test(body)

const jsonRequest = async (
	transport: Transport,
	path: string,
	body: Record<string, unknown>,
): Promise<unknown> => {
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
		throw new Error(`\u010cD -> network:${path}`)
	}
	if (response.status === 429) throw new Error(`\u010cD -> rate-limited:${path}`)
	if ((response.status === 401 || response.status === 403) && looksLikeChallenge(response.body)) {
		throw new Error(`\u010cD -> challenge:${path}`)
	}
	if (response.status === 401 || response.status === 403) throw new Error(`\u010cD -> blocked:${path}`)
	if (response.status >= 500) throw new Error(`\u010cD -> network:${path}:HTTP ${response.status}`)
	if (response.status !== 200) throw new Error(`\u010cD -> invalid-response:${path}:HTTP ${response.status}`)
	let decoded: unknown
	try {
		decoded = JSON.parse(response.body) as unknown
	} catch {
		throw new Error(`\u010cD -> ${looksLikeChallenge(response.body) ? 'challenge' : 'invalid-response'}:${path}`)
	}
	const envelope = objectValue(decoded)
	if (!envelope || !Object.prototype.hasOwnProperty.call(envelope, 'd')) {
		throw new Error(`\u010cD -> invalid-response:${path}`)
	}
	return envelope.d
}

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

const stationSearchResult = (value: unknown, expected: CdSellerStation): { iListID: number, sName: string } | null => {
	if (!Array.isArray(value)) return null
	for (const raw of value) {
		const station = objectValue(objectValue(raw)?.oItem)
		if (integer(station?.iListID) === expected.searchListId && station?.sName === expected.searchName) {
			return { iListID: expected.searchListId, sName: expected.searchName }
		}
	}
	return null
}

const wallTime = (isoDay: string, hour: number): number | null => {
	if (!validDay(isoDay) || !Number.isInteger(hour) || hour < 0 || hour > 23) return null
	const [year, month, day] = isoDay.split('-').map(Number)
	const milliseconds = Date.UTC(year!, month! - 1, day!, hour)
	return Number.isSafeInteger(milliseconds) ? milliseconds : null
}

const localOffsetMinutes = (wallMs: number, match: RegExpMatchArray): number | null => {
	if (match[2] && match[3] && match[4]) {
		if (match[2] !== '+') return null
		const explicit = Number(match[3]) * 60 + Number(match[4])
		if (explicit !== 60 && explicit !== 120) return null
		return berlinOffsetMs(new Date(wallMs - explicit * 60_000)) === explicit * 60_000
			? explicit
			: null
	}
	const candidates = [60, 120].filter(offset =>
		berlinOffsetMs(new Date(wallMs - offset * 60_000)) === offset * 60_000)
	return candidates.length === 1 ? candidates[0]! : null
}

const localInstant = (value: unknown): string | null => {
	const raw = stringValue(value)
	const match = raw?.match(CD_DATE)
	if (!match?.[1]) return null
	const wallMs = Number(match[1])
	if (!Number.isSafeInteger(wallMs)) return null
	const offset = localOffsetMinutes(wallMs, match)
	if (offset === null) return null
	const wall = new Date(wallMs)
	if (!Number.isFinite(wall.getTime())) return null
	const sign = offset >= 0 ? '+' : '-'
	const absolute = Math.abs(offset)
	return `${wall.toISOString().slice(0, 19)}${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:` +
		String(absolute % 60).padStart(2, '0')
}

const routeStation = (
	route: CdSellerRoute,
	keyValue: unknown,
	nameValue: unknown,
): CdSellerStation | null => {
	const key = integer(keyValue)
	const name = stringValue(nameValue)
	if (key === null || !name) return null
	return [route.origin, route.destination, ...route.stations].find(station =>
		station.stationNames.includes(name) &&
		(station.stationKeys.length === 0 || station.stationKeys.includes(key))) ?? null
}

const parseCandidate = (
	value: unknown,
	route: CdSellerRoute,
	isoDay: string,
): ParsedCandidate => {
	const raw = objectValue(value)
	if (!raw) return { kind: 'invalid' }
	const connectionId = integer(raw.iID)
	if (connectionId === null || connectionId <= 0 || !Array.isArray(raw.aoTrains) || raw.aoTrains.length === 0) {
		return { kind: 'invalid' }
	}
	if (raw.aoTrains.length !== 1) return { kind: 'unsupported' }
	const leg = objectValue(raw.aoTrains[0])
	const detail = objectValue(leg?.oTransportDetail)
	if (!leg || integer(detail?.iTrCat) !== 1 || integer(detail?.iType) !== 1) {
		return { kind: 'unsupported' }
	}
	// This is a direct train between the two stations CD was asked about, so its
	// ends are those stations even when CD names them its own way - a Berlin Hbf
	// request comes back as Berlin Hbf (tief).
	const trusted = route.trustReturnedStations === true
	const origin = trusted ? route.origin : routeStation(route, leg.iStationKey1, leg.sStationName1)
	const destination = trusted
		? route.destination
		: routeStation(route, leg.iStationKey2, leg.sStationName2)
	if (origin !== route.origin || destination !== route.destination) return { kind: 'unsupported' }
	const departure = localInstant(leg.dtDateTime1)
	const arrival = localInstant(leg.dtDateTime2)
	const trainCategory = stringValue(leg.sType)
	const trainNumber = stringValue(leg.sNum1)
	if (!departure || !arrival || !trainCategory || !trainNumber) return { kind: 'invalid' }
	if (departure.slice(0, 10) !== isoDay || Date.parse(arrival) <= Date.parse(departure)) {
		return { kind: 'unsupported' }
	}
	return {
		kind: 'valid',
		candidate: {
			connectionId,
			connectionFlags: integer(raw.iFlags),
			itinerary: { legs: [{
				mode: 'rail',
				origin: route.origin.identity,
				destination: route.destination.identity,
				departure,
				arrival,
				trainCategory,
				trainNumber,
			}] },
			rawConnection: raw,
		},
	}
}

const candidateSignature = (
	candidate: Omit<CdDiscoveredCandidate, 'handle' | 'handleOrder'>,
): string => {
	const leg = candidate.itinerary.legs[0]
	return [
		leg?.departure, leg?.arrival, leg?.trainCategory, leg?.trainNumber,
		leg?.origin?.identifiers.join(','), leg?.destination?.identifiers.join(','),
	].join('|')
}

const providerId = (identifiers: readonly string[]): string | null =>
	identifiers.find(identifier => identifier.startsWith(`${CD_OPERATOR_ID}:`))
		?.slice(`${CD_OPERATOR_ID}:`.length).trim() ?? null

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const exactBooking = (
	booking: CdExactBookingLink | null,
	context: CdExactBookingContext,
): booking is CdExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	if (!state || !state.handoffToken || state.providerId !== CD_OPERATOR_ID || !originId || !destinationId ||
		state.originId !== originId || state.destinationId !== destinationId ||
		state.isoDay !== context.request.isoDay || state.travelClass !== context.request.travelClass ||
		state.fareId !== context.fare.fareId || state.fareName !== context.fare.fareName ||
		state.legs.length !== context.request.itinerary.legs.length) return false
	return state.legs.every((stateLeg, index) => {
		const leg = context.request.itinerary.legs[index]
		return Boolean(leg?.origin && leg.destination && leg.departure && leg.arrival &&
			stateLeg.originId === providerId(leg.origin.identifiers) &&
			stateLeg.destinationId === providerId(leg.destination.identifiers) &&
			stateLeg.departure === leg.departure && stateLeg.arrival === leg.arrival &&
			normalizedTrain(stateLeg.trainCategory) === normalizedTrain(leg.trainCategory ?? '') &&
			stateLeg.trainNumber === leg.trainNumber)
	})
}

const completeQuote = (
	context: CdExactBookingContext,
	booking: CdExactBookingLink,
): SellerFareQuote => ({
	id: `${CD_OPERATOR_ID}-${context.connectionId}-${context.fare.fareId}`,
	providerId: CD_OPERATOR_ID,
	seller: { id: CD_OPERATOR_ID, name: '\u010cD' },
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
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking,
})

const requestFor = (
	route: CdOperatorRoute,
	isoDay: string,
	options: FareOptions,
	candidate: CdDiscoveredCandidate,
): SellerQuoteRequest => ({
	origin: route.cd.origin.identity,
	destination: route.cd.destination.identity,
	isoDay,
	travelClass: 'second',
	travellers: [{ ...options.travellers[0]!, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: candidate.itinerary,
})

const discoveredDay = async (
	transport: Transport,
	route: CdSellerRoute,
	isoDay: string,
	sessionId: string,
	origin: { iListID: number, sName: string },
	destination: { iListID: number, sName: string },
): Promise<CdDiscoveredCandidate[]> => {
	const deduplicated = new Map<string, CdDiscoveredCandidate>()
	for (let handleOrder = 0; handleOrder < CD_OPERATOR_DAY_ANCHOR_HOURS.length; handleOrder += 1) {
		const hour = CD_OPERATOR_DAY_ANCHOR_HOURS[handleOrder]!
		const anchor = wallTime(isoDay, hour)
		if (anchor === null) throw new Error('\u010cD -> invalid-response:day')
		const searched = await jsonRequest(transport, 'SearchConnectionInfo1', {
			iLang: 1,
			sSessionID: sessionId,
			oFrom: origin,
			oTo: destination,
			aoVia: [],
			aoChange: [],
			dtDateTime: `/Date(${anchor})/`,
			bIsDep: true,
			oConnParms: { iSearchConnectionFlags: 0, iCarrier: 2 },
			iMaxObjectsCount: 0,
			iMaxCount: 8,
			oPriceRequestClass: { iClass: 2, bBusiness: false },
			aoPassengers: [{ oPassenger: { iPassengerId: 5 }, iCount: 1, iAge: -1 }],
		})
		const result = objectValue(searched)
		const handle = integer(result?.iHandle)
		const rawConnections = objectValue(objectValue(result?.oConnInfo))?.aoConnections
		if (handle === null || handle <= 0 || !Array.isArray(rawConnections)) {
			throw new Error('\u010cD -> incomplete-response:SearchConnectionInfo1')
		}
		const parsed = rawConnections.map(value => parseCandidate(value, route, isoDay))
		const valid = parsed.flatMap(value => value.kind === 'valid' ? [value.candidate] : [])
		if (valid.length === 0 && parsed.some(value => value.kind === 'invalid')) {
			throw new Error('\u010cD -> invalid-response:SearchConnectionInfo1')
		}
		for (const candidate of valid) {
			const signature = candidateSignature(candidate)
			// A later search can invalidate the previous opaque handle. Keep the
			// newest exact occurrence of an itinerary so its price batch uses the
			// freshest handle and connection id, while Map retains departure order.
			deduplicated.set(signature, { ...candidate, handle, handleOrder })
		}
	}
	return [...deduplicated.values()]
		.sort((left, right) => Date.parse(left.itinerary.legs[0]?.departure ?? '') -
			Date.parse(right.itinerary.legs[0]?.departure ?? ''))
		.slice(0, CD_OPERATOR_MAX_CANDIDATES)
}

const pricedCandidates = async (
	transport: Transport,
	candidates: readonly CdDiscoveredCandidate[],
	sessionId: string,
): Promise<CdPriceBatchResult> => {
	const byHandle = new Map<number, CdDiscoveredCandidate[]>()
	for (const candidate of candidates) {
		const group = byHandle.get(candidate.handle) ?? []
		group.push(candidate)
		byHandle.set(candidate.handle, group)
	}
	const priced: CdPricedCandidate[] = []
	let failure: Error | null = null
	const newestFirst = [...byHandle].sort((left, right) =>
		(right[1][0]?.handleOrder ?? -1) - (left[1][0]?.handleOrder ?? -1))
	for (const [handle, group] of newestFirst) {
		let result: unknown
		try {
			result = await jsonRequest(transport, 'GetConnectionsPrice', {
				iLang: 1,
				sSessionID: sessionId,
				iHandle: handle,
				aiConnID: group.map(candidate => candidate.connectionId),
				oPriceRequest: {
					aoPassengers: [{ oPassenger: { iPassengerId: 5 }, iCount: 1, iAge: -1 }],
					iConnHandleThere: 0,
					iConnIDThere: 0,
					oClass: { iClass: 2, bBusiness: false },
					iDocType: 1,
				},
				bStopIfAgeError: true,
			})
		} catch (error) {
			failure ??= error instanceof Error
				? error
				: new Error('\u010cD -> network:GetConnectionsPrice')
			continue
		}
		if (!Array.isArray(result) || result.length !== group.length) {
			failure ??= new Error('\u010cD -> incomplete-response:GetConnectionsPrice')
			continue
		}
		for (let index = 0; index < group.length; index += 1) {
			const rawPrice = objectValue(result[index])
			const priceHellers = integer(rawPrice?.iPrice)
			const candidate = group[index]
			if (!rawPrice || priceHellers === null || priceHellers <= 0 || !candidate) {
				failure ??= new Error('\u010cD -> incomplete-response:GetConnectionsPrice')
				continue
			}
			priced.push({
				...candidate,
				priceFlags: integer(rawPrice.iFlags),
				priceHellers,
				rawPrice,
			})
		}
	}
	return { candidates: priced, failure }
}

/** Create \u010cD as a measured, opened-day-only journey seller. */
export const createCdOperator = (options: CdOperatorOptions): CdOperatorProvider => {
	const requestPool = options.requestPool ?? createRequestPool({
		concurrency: 2,
		spacingMs: 450,
		maxSpacingMs: 8_000,
		retries: 0,
		burst: 12,
		refillPerMinute: 10,
	})
	const transport: Transport = request => requestPool.run(() => options.transport(request))
	return {
		id: CD_OPERATOR_ID,
		name: '\u010cD',
		role: 'journey-seller',
		surfaces: {
			dayList: options.resolveFareEvidence !== null && options.resolveFareEvidence !== undefined &&
				options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
			calendar: true,
			background: true,
		},
		scanPolicy: { concurrency: 1, spacingMs: 2_000 },
		serves (origin, destination) {
			const cd = resolveCdOperatorRoute(origin, destination)
			return cd ? { providerId: CD_OPERATOR_ID, origin, destination, cd } : null
		},
		blocks: blocker,
		blockReason (_options, reason) {
			return reason === 'first-class'
				? '\u010cD kann hier derzeit nur Fahrkarten der 2. Klasse vollst\u00e4ndig bepreisen.'
				: '\u010cD kann hier derzeit eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
		},
		async day (rawRoute, isoDay, fareOptions) {
			const resolveFareEvidence = options.resolveFareEvidence
			const resolveExactBooking = options.resolveExactBooking
			if (!resolveFareEvidence || !resolveExactBooking) return []
			if (!isRoute(rawRoute) || blocker(fareOptions) !== null || !validDay(isoDay)) return []
			const [rawOrigin, rawDestination] = await Promise.all([
				jsonRequest(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(rawRoute.cd.origin)),
				jsonRequest(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(rawRoute.cd.destination)),
			])
			const origin = stationSearchResult(rawOrigin, rawRoute.cd.origin)
			const destination = stationSearchResult(rawDestination, rawRoute.cd.destination)
			if (!origin || !destination) throw new Error('\u010cD -> unsupported-response:station')
			const session = objectValue(await jsonRequest(transport, 'CreateSession', sessionBody()))
			const sessionId = stringValue(session?.sSessionID)
			if (!sessionId) throw new Error('\u010cD -> incomplete-response:CreateSession')
			const discovered = await discoveredDay(
				transport, rawRoute.cd, isoDay, sessionId, origin, destination,
			)
			if (discovered.length === 0) return []
			const priceBatch = await pricedCandidates(transport, discovered, sessionId)
			if (priceBatch.candidates.length === 0 && priceBatch.failure) throw priceBatch.failure
			const trips: OperatorTrip[] = []
			for (const candidate of priceBatch.candidates) {
				const request = requestFor(rawRoute, isoDay, fareOptions, candidate)
				const evidenceContext: CdFareEvidenceContext = {
					sessionId,
					handle: candidate.handle,
					connectionId: candidate.connectionId,
					connectionFlags: candidate.connectionFlags,
					priceFlags: candidate.priceFlags,
					priceHellers: candidate.priceHellers,
					itinerary: candidate.itinerary,
					rawConnection: candidate.rawConnection,
					rawPrice: candidate.rawPrice,
					request,
					route: rawRoute.cd,
				}
				let fare: CdFareEvidence | null
				try {
					fare = await resolveFareEvidence(evidenceContext)
				} catch {
					throw new Error('\u010cD -> network:fare-evidence')
				}
				if (!fare) continue
				const conversion = await options.rates.toApproximateEur({
					amount: candidate.priceHellers / 100,
					currency: 'CZK',
				})
				if (!conversion || conversion.original.currency !== 'CZK' ||
					!Number.isFinite(conversion.approximateEur) || conversion.approximateEur <= 0.005 ||
					conversion.rate.source !== 'ECB' || conversion.rate.currency !== 'CZK' ||
					!Number.isFinite(conversion.rate.unitsPerEuro) || conversion.rate.unitsPerEuro <= 0) continue
				const bookingContext: CdExactBookingContext = { ...evidenceContext, fare }
				let booking: CdExactBookingLink | null
				try {
					booking = await resolveExactBooking(bookingContext)
				} catch {
					throw new Error('\u010cD -> network:checkout')
				}
				if (!exactBooking(booking, bookingContext)) continue
				const quote = completeQuote(bookingContext, booking)
				if (!isCompleteSellerFareQuote(quote) || quote.operators.length === 0 ||
					quote.operators.some(operator => !operator.id.trim() || !operator.name.trim())) continue
				const first = quote.itinerary.legs[0]
				const last = quote.itinerary.legs.at(-1)
				if (!first?.departure || !last?.arrival) continue
				trips.push({
					id: quote.id,
					providerId: CD_OPERATOR_ID,
					operator: quote.operators.map(operator => operator.name).join(' + '),
					departure: first.departure,
					arrival: last.arrival,
					durationMs: Date.parse(last.arrival) - Date.parse(first.departure),
					price: conversion.approximateEur,
					originalPrice: { amount: quote.total.amount, currency: 'CZK' },
					priceApproximation: {
						source: 'ECB',
						observedOn: conversion.rate.observedOn,
						unitsPerEuro: conversion.rate.unitsPerEuro,
						cardOrIssuerFxFeesExcluded: true,
					},
					changes: quote.itinerary.legs.length - 1,
					departureStation: rawRoute.origin.name,
					arrivalStation: rawRoute.destination.name,
					departureStopId: providerId(rawRoute.cd.origin.identity.identifiers) ?? '',
					arrivalStopId: providerId(rawRoute.cd.destination.identity.identifiers) ?? '',
					className: quote.fareName,
					booking: { href: booking.href, precision: 'fare' },
					itinerary: quote.itinerary,
				})
			}
			return trips.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
		},
		async scanDay (rawRoute, isoDay, fareOptions) {
			if (!isRoute(rawRoute) || blocker(fareOptions) !== null || !validDay(isoDay)) return []
			const [rawOrigin, rawDestination] = await Promise.all([
				jsonRequest(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(rawRoute.cd.origin)),
				jsonRequest(transport, 'SearchGlobalListItemInfoExt', stationSearchBody(rawRoute.cd.destination)),
			])
			const origin = stationSearchResult(rawOrigin, rawRoute.cd.origin)
			const destination = stationSearchResult(rawDestination, rawRoute.cd.destination)
			if (!origin || !destination) throw new Error('\u010cD -> unsupported-response:station')
			const session = objectValue(await jsonRequest(transport, 'CreateSession', sessionBody()))
			const sessionId = stringValue(session?.sSessionID)
			if (!sessionId) throw new Error('\u010cD -> incomplete-response:CreateSession')
			const discovered = await discoveredDay(
				transport, rawRoute.cd, isoDay, sessionId, origin, destination,
			)
			if (discovered.length === 0) return []
			const priceBatch = await pricedCandidates(transport, discovered, sessionId)
			if (priceBatch.candidates.length === 0 && priceBatch.failure) throw priceBatch.failure
			const trips: OperatorTrip[] = []
			for (const candidate of priceBatch.candidates) {
				const conversion = await options.rates.toApproximateEur({
					amount: candidate.priceHellers / 100,
					currency: 'CZK',
				})
				if (!conversion || conversion.original.currency !== 'CZK' ||
					!Number.isFinite(conversion.approximateEur) || conversion.approximateEur <= 0.005 ||
					conversion.rate.source !== 'ECB' || conversion.rate.currency !== 'CZK' ||
					!Number.isFinite(conversion.rate.unitsPerEuro) || conversion.rate.unitsPerEuro <= 0) continue
				const rail = candidate.itinerary.legs.filter(leg => leg.mode === 'rail')
				const first = rail[0]
				const last = rail.at(-1)
				if (!first?.departure || !last?.arrival ||
					!Number.isFinite(Date.parse(first.departure)) || !Number.isFinite(Date.parse(last.arrival)) ||
					Date.parse(last.arrival) <= Date.parse(first.departure)) continue
				trips.push({
					id: `${CD_OPERATOR_ID}:scan:${candidate.connectionId}:${first.departure}`,
					providerId: CD_OPERATOR_ID,
					operator: '\u010cD',
					departure: first.departure,
					arrival: last.arrival,
					durationMs: Date.parse(last.arrival) - Date.parse(first.departure),
					price: conversion.approximateEur,
					originalPrice: conversion.original,
					priceApproximation: {
						source: 'ECB',
						observedOn: conversion.rate.observedOn,
						unitsPerEuro: conversion.rate.unitsPerEuro,
						cardOrIssuerFxFeesExcluded: conversion.cardOrIssuerFxFeesExcluded,
					},
					changes: Math.max(0, rail.length - 1),
					departureStation: rawRoute.origin.name,
					arrivalStation: rawRoute.destination.name,
					departureStopId: providerId(rawRoute.cd.origin.identity.identifiers) ?? '',
					arrivalStopId: providerId(rawRoute.cd.destination.identity.identifiers) ?? '',
					itinerary: candidate.itinerary,
				})
			}
			return trips.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
		},
		bookingLink (_route, _isoDay, _fareOptions, trip) {
			return trip?.providerId === CD_OPERATOR_ID && trip.booking
				? trip.booking
				: { href: '', precision: 'fare' }
		},
	}
}
