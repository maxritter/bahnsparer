import type { SellerStationIdentity } from './seller-match.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import {
	createMavSellerProvider, MAV_OFFER_ENDPOINT, MAV_SELLER_ID,
	type MavExactBookingResolver, type MavSellerFareQuote, type MavStationRecord,
} from './seller-mav.js'
import {
	mavOperatorRouteServed, resolveMavOperatorStation,
} from './operator-mav-stations.js'
import { dbStationIdentity } from './provider-network.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport, TransportResponse } from './types.js'

export const MAV_OPERATOR_ID = MAV_SELLER_ID

const SCAN_HANDOFF_TOKEN = '0'.repeat(64)
const SCAN_BOOKING: MavExactBookingResolver = async context => {
	const link = createAutomatedSellerBookingLink(
		MAV_SELLER_ID,
		context.request,
		context.fareId,
		'scan-only',
		SCAN_HANDOFF_TOKEN,
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

const MAV_ORIGIN = 'https://jegy.mav.hu'
const MAV_OPERATOR_CODE = '1155'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STATION_CODE = /^\d{9}$/

interface MavOperatorRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: MavStationRecord
	to: MavStationRecord
}

interface MavCandidate {
	request: SellerQuoteRequest
	operator: 'M\u00c1V' | 'M\u00c1V + Partner'
	/**
	 * When the traveller leaves the station they asked about and reaches the one
	 * they asked for - M\u00c1V's own figures for the whole offer.
	 *
	 * Not the first train's departure: an offer can start with a walk between
	 * platform levels (Berlin Hbf -> Berlin Hbf (Tief)) or end with city
	 * transport (Budapest-Nyugati -> Budapest-Keleti, 35 minutes). Taking the
	 * train's times instead would claim the last train arrives at a station it
	 * never reaches.
	 */
	departure: string
	arrival: string
}

/** Dependencies for M\u00c1V's independently discoverable journeys. */
export interface MavOperatorOptions {
	transport: Transport
	resolveExactBooking?: MavExactBookingResolver | null
	randomUuid?: () => string
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string): boolean =>
	ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const stationIdentity = (station: Station): SellerStationIdentity => {
	const base = dbStationIdentity(station)
	const resolved = resolveMavOperatorStation(base)
	return resolved ? {
		...base,
		identifiers: [...base.identifiers, `${MAV_SELLER_ID}:${resolved.code}`],
	} : base
}

const internalStationIdentity = (code: string, name: string): SellerStationIdentity => ({
	identifiers: [`${MAV_SELLER_ID}:${code}`],
	displayName: name,
})

const isRoute = (route: OperatorRoute): route is MavOperatorRoute =>
	route.providerId === MAV_OPERATOR_ID && objectValue(route)?.from !== undefined &&
	objectValue(route)?.to !== undefined

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) return false
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 27 && traveller.age <= 64))
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) return 'first-class'
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const lastSunday = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

const centralEuropeanOffset = (isoDay: string): '+01:00' | '+02:00' => {
	const year = Number(isoDay.slice(0, 4))
	const marchChange = `${year}-03-${String(lastSunday(year, 2)).padStart(2, '0')}`
	const octoberChange = `${year}-10-${String(lastSunday(year, 9)).padStart(2, '0')}`
	return isoDay > marchChange && isoDay <= octoberChange ? '+02:00' : '+01:00'
}

const dayStart = (isoDay: string): string | null =>
	validIsoDay(isoDay) ? `${isoDay}T00:00:00${centralEuropeanOffset(isoDay)}` : null

const requestBody = (
	route: MavOperatorRoute,
	isoDay: string,
): Record<string, unknown> | null => {
	const start = dayStart(isoDay)
	if (!start) return null
	return {
		offerkind: '4',
		startStationCode: route.from.code,
		innerStationsCodes: [],
		endStationCode: route.to.code,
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
		travelStartDate: start,
		travelReturnDate: `${isoDay}T00:30:00${centralEuropeanOffset(isoDay)}`,
		selectedServices: [50],
		selectedSearchServices: ['BUDAPESTI_HELYI_KOZLEKEDESSEL'],
		eszkozSzamok: [],
		isOfDetailedSearch: false,
		isFromTimeTable: false,
	}
}

const searchRequest = async (
	transport: Transport,
	route: MavOperatorRoute,
	isoDay: string,
	sessionId: string,
): Promise<TransportResponse> => {
	const body = requestBody(route, isoDay)
	if (!body) throw new Error('M\u00c1V lieferte kein g\u00fcltiges Reisedatum')
	return transport({
		url: MAV_OFFER_ENDPOINT,
		method: 'POST',
		headers: {
			Accept: 'application/json, text/plain, */*',
			'Content-Type': 'application/json; charset=UTF-8',
			Language: 'en',
			Origin: MAV_ORIGIN,
			Referer: `${MAV_ORIGIN}/`,
			'User-Agent': BROWSER_USER_AGENT,
			UserSessionId: JSON.stringify(sessionId),
		},
		body: JSON.stringify(body),
	})
}

const routeStation = (
	value: unknown,
): { code: string, name: string } | null => {
	const station = objectValue(value)
	const code = stringValue(station?.code)
	const name = stringValue(station?.name)
	return code && STATION_CODE.test(code) && name ? { code, name } : null
}

const trainKindName = (trainKind: Record<string, unknown> | null): string | null =>
	stringValue(trainKind?.sortName) ?? stringValue(trainKind?.name)

const candidateFrom = (
	value: unknown,
	route: MavOperatorRoute,
	isoDay: string,
	options: FareOptions,
): MavCandidate | null => {
	const raw = objectValue(value)
	const details = objectValue(raw?.details)
	if (!raw || !details || !Array.isArray(details.routes) || details.routes.length === 0) {
		return null
	}
	const topDeparture = stringValue(objectValue(raw.departure)?.time)
	const topArrival = stringValue(objectValue(raw.arrival)?.time)
	const transfers = integer(raw.transfersCount)
	if (!topDeparture || !topArrival || !validInstant(topDeparture) || !validInstant(topArrival) ||
		Date.parse(topArrival) <= Date.parse(topDeparture) || topDeparture.slice(0, 10) !== isoDay ||
		transfers === null || transfers < 0 || typeof raw.domesticSeasonTicket !== 'boolean' ||
		typeof raw.hungaryPass !== 'boolean' || typeof raw.onlyForRegisteredUser !== 'boolean' ||
		typeof raw.orderDisabled !== 'boolean' || typeof raw.pricingFailed !== 'boolean' ||
		!stringValue(raw.direction)) {
		return null
	}
	if (raw.domesticSeasonTicket !== false || raw.hungaryPass !== false ||
		raw.onlyForRegisteredUser !== false || raw.orderDisabled !== false ||
		raw.pricingFailed !== false || raw.direction !== 'OneWay') return null

	interface ParsedSegment {
		origin: { code: string, name: string }
		destination: { code: string, name: string }
		departure: string
		arrival: string
		category: string | null
		number: string | null
		trainId: string | null
		operatorCode: string | null
		modalityCode: number | null
	}
	const segments: ParsedSegment[] = []
	for (const segmentValue of details.routes) {
		const segment = objectValue(segmentValue)
		const train = objectValue(segment?.trainDetails)
		const trainKind = objectValue(train?.trainKind)
		const modality = objectValue(train?.modality)
		const origin = routeStation(segment?.startStation)
		const destination = routeStation(segment?.destionationStation)
		const departure = stringValue(objectValue(segment?.departure)?.time)
		const arrival = stringValue(objectValue(segment?.arrival)?.time)
		if (!segment || !train || !origin || !destination || !departure || !arrival ||
			!validInstant(departure) || !validInstant(arrival) || Date.parse(arrival) < Date.parse(departure)) {
			return null
		}
		segments.push({
			origin,
			destination,
			departure,
			arrival,
			category: trainKindName(trainKind),
			number: stringValue(train.trainNumber),
			trainId: stringValue(train.trainId),
			operatorCode: stringValue(train.kozlekedesiTarsasagKod),
			modalityCode: integer(modality?.code),
		})
	}
	for (let index = 1; index < segments.length; index += 1) {
		const previous = segments[index - 1]
		const current = segments[index]
		if (!previous || !current || previous.destination.code !== current.origin.code ||
			Date.parse(current.departure) < Date.parse(previous.arrival)) return null
	}

	// MAV describes a journey as train segments plus short pseudo segments - the
	// local link at either end, or a border hop it names no train for. Measured
	// 2026-09-02: Berlin Hbf -> Budapest-Keleti and Dresden Hbf ->
	// Budapest-Keleti are both sold that way, and rejecting the whole offer over
	// one pseudo segment hid every one of them. The seller has always skipped
	// them, so the two halves of the same journey disagreed.
	const rail: ParsedSegment[] = []
	for (const segment of segments) {
		const trainFields = [segment.category, segment.number, segment.trainId]
		const actualTrain = trainFields.every(field => field !== null)
		// M\u00c1V's own placeholder for a link it runs no train on - the city
		// transport its ticket includes. It is named by the absence of every
		// train identity, not by how long it takes: measured 2026-09-02, the
		// Budapest-Nyugati -> Budapest-Keleti link on a Dresden Hbf offer takes
		// 35 minutes, and a half-hour cap dropped that whole corridor. A real
		// replacement bus carries a modality and is refused below.
		const pseudoSegment = trainFields.every(field => field === null) &&
			segment.operatorCode === null && segment.modalityCode === null
		if (pseudoSegment) continue
		if (!actualTrain || !segment.category || !segment.number || !segment.operatorCode ||
			segment.modalityCode !== 100) return null
		rail.push(segment)
	}

	const firstSegment = segments[0]
	const lastSegment = segments.at(-1)
	const firstRail = rail[0]
	const lastRail = rail.at(-1)
	// The outer ends are the ones we asked M\u00c1V about, so the offer answers for
	// them even when M\u00c1V routes from a platform-level station of its own:
	// measured 2026-09-02, a Berlin Hbf request comes back boarding at Berlin
	// Hbf (Tief). Everything BETWEEN the ends still has to chain exactly.
	if (!firstSegment || !lastSegment || !firstRail || !lastRail || rail.length - 1 !== transfers ||
		Date.parse(firstRail.departure) < Date.parse(topDeparture) ||
		Date.parse(lastRail.arrival) > Date.parse(topArrival)) return null
	// A link BEFORE the first train or AFTER the last one is part of the journey
	// M\u00c1V sells but not of the train journey being compared: measured 2026-09-02,
	// Dresden Hbf -> Budapest-Keleti runs its last train only to
	// Budapest-Nyugati and reaches Keleti by city transport 35 minutes later,
	// and Berlin Hbf -> Budapest-Keleti starts by walking down to Berlin Hbf
	// (Tief). Presenting either as a train between the searched stations would
	// name a station the train never calls at, or a departure the traveller
	// cannot make. Links BETWEEN two trains are skipped as before.
	if (firstRail !== firstSegment || lastRail !== lastSegment) return null

	// M\u00c1V answers a Berlin Hbf request with an itinerary boarding at Berlin Hbf
	// (Tief) - its own platform-level station (measured 2026-09-02). The offer is
	// still the answer to the pair we asked about, so the trip keeps the
	// traveller's stations while the itinerary names the ones M\u00c1V will print on
	// the ticket, which is what the same-journey check then reproduces exactly.
	const offerOrigin = firstSegment.origin.code === route.from.code
		? route.originIdentity
		: internalStationIdentity(firstSegment.origin.code, firstSegment.origin.name)
	const offerDestination = lastSegment.destination.code === route.to.code
		? route.destinationIdentity
		: internalStationIdentity(lastSegment.destination.code, lastSegment.destination.name)
	const legIdentity = (
		station: { code: string, name: string },
		requested: { code: string, identity: SellerStationIdentity },
	): SellerStationIdentity => station.code === requested.code
		? requested.identity
		: internalStationIdentity(station.code, station.name)
	const legs = rail.map(segment => ({
		mode: 'rail' as const,
		origin: legIdentity(segment.origin, { code: firstSegment.origin.code, identity: offerOrigin }),
		destination: legIdentity(
			segment.destination, { code: lastSegment.destination.code, identity: offerDestination },
		),
		departure: segment.departure,
		arrival: segment.arrival,
		trainCategory: segment.category ?? '',
		trainNumber: segment.number ?? '',
	}))
	const operatorCodes = rail.map(segment => segment.operatorCode ?? '')
	if (!operatorCodes.includes(MAV_OPERATOR_CODE)) return null

	const traveller = options.travellers[0]
	if (!traveller) return null
	return {
		operator: operatorCodes.every(code => code === MAV_OPERATOR_CODE) ? 'M\u00c1V' : 'M\u00c1V + Partner',
		departure: topDeparture,
		arrival: topArrival,
		request: {
			origin: offerOrigin,
			destination: offerDestination,
			isoDay,
			travelClass: 'second',
			travellers: [{ ...traveller, bahncard: null, deutschlandTicket: false }],
			bikeCarriage: false,
			itinerary: { legs },
		},
	}
}

const candidatesFrom = (
	body: string,
	route: MavOperatorRoute,
	isoDay: string,
	options: FareOptions,
): MavCandidate[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('M\u00c1V lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
		throw new Error('M\u00c1V lieferte eine unvollst\u00e4ndige Verbindungsliste')
	}
	if (root.warningMessages.length > 0) {
		throw new Error('M\u00c1V lieferte Warnungen statt einer vollst\u00e4ndigen Verbindungsliste')
	}
	const candidates: MavCandidate[] = []
	for (const value of root.route) {
		const candidate = candidateFrom(value, route, isoDay, options)
		if (candidate) candidates.push(candidate)
	}
	return candidates
}

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

const mavQuote = (value: unknown): value is MavSellerFareQuote => {
	const quote = objectValue(value)
	const evidence = objectValue(quote?.mavCheckoutEvidence)
	const native = objectValue(evidence?.native)
	return quote?.providerId === MAV_SELLER_ID && native?.currency === 'EUR' &&
		typeof native.amount === 'number' && Number.isFinite(native.amount) && native.amount > 0
}

/** Create M\u00c1V as an independently discoverable international train provider. */
export const createMavOperator = (options: MavOperatorOptions): OperatorProvider => ({
	id: MAV_OPERATOR_ID,
	name: 'M\u00c1V',
	role: 'journey-seller',
	surfaces: {
		dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
		calendar: true,
		background: true,
	},
	scanPolicy: { concurrency: 1, spacingMs: 1_000 },
	serves (origin, destination) {
		const originIdentity = stationIdentity(origin)
		const destinationIdentity = stationIdentity(destination)
		const from = resolveMavOperatorStation(originIdentity)
		const to = resolveMavOperatorStation(destinationIdentity)
		if (!from || !to || !mavOperatorRouteServed(from, to)) return null
		return {
			providerId: MAV_OPERATOR_ID,
			origin,
			destination,
			originIdentity,
			destinationIdentity,
			from,
			to,
		}
	},
	blocks: blocker,
	blockReason (_options, reason) {
		return reason === 'first-class'
			? 'M\u00c1V kann hier derzeit nur Fahrkarten der 2. Klasse vollst\u00e4ndig bepreisen.'
			: 'M\u00c1V kann hier derzeit eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking) return []
		if (!isRoute(rawRoute) || blocker(fareOptions) !== null) return []
		let sessionId: string
		try {
			sessionId = (options.randomUuid ?? defaultRandomUuid)()
		} catch {
			throw new Error('M\u00c1V konnte keine sichere Buchungssitzung vorbereiten')
		}
		if (!UUID_V4.test(sessionId)) {
			throw new Error('M\u00c1V konnte keine sichere Buchungssitzung vorbereiten')
		}
		const search = await searchRequest(options.transport, rawRoute, isoDay, sessionId)
		if (search.status !== 200) throw new Error(`M\u00c1V -> HTTP ${search.status}`)
		const candidates = candidatesFrom(search.body, rawRoute, isoDay, fareOptions)
		if (candidates.length === 0) return []
		const replay: Transport = request => request.url === MAV_OFFER_ENDPOINT
			? Promise.resolve(search)
			: options.transport(request)
		const seller = createMavSellerProvider({
			transport: replay,
			resolveStation: resolveMavOperatorStation,
			resolveExactBooking,
			randomUuid: () => sessionId,
		})
		const trips: OperatorTrip[] = []
		const seen = new Set<string>()
		// One offer that cannot be priced does not take the day's other offers
		// with it; a day where NOTHING could be priced stays unknown rather than
		// becoming "no train".
		let failure: string | null = null
		for (const candidate of candidates) {
			const result = await seller.quotes(candidate.request)
			if (result.kind === 'failure') {
				failure = result.failure.code
				continue
			}
			for (const quote of result.quotes) {
				if (!mavQuote(quote) || seen.has(quote.id) || quote.booking.precision !== 'fare' ||
					quote.booking.href.trim().length === 0) continue
				const first = quote.itinerary.legs[0]
				const last = quote.itinerary.legs.at(-1)
				if (!first?.departure || !last?.arrival || !validInstant(first.departure) ||
					!validInstant(last.arrival) || Date.parse(last.arrival) <= Date.parse(first.departure)) continue
				seen.add(quote.id)
				trips.push({
					id: quote.id,
					providerId: MAV_OPERATOR_ID,
					operator: candidate.operator,
					departure: candidate.departure,
					arrival: candidate.arrival,
					durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
					price: quote.mavCheckoutEvidence.native.amount,
					changes: quote.itinerary.legs.length - 1,
					departureStation: rawRoute.origin.name,
					arrivalStation: rawRoute.destination.name,
					departureStopId: rawRoute.from.code,
					arrivalStopId: rawRoute.to.code,
					className: quote.fareName,
					booking: { href: quote.booking.href, precision: 'fare' },
					itinerary: quote.itinerary,
				})
			}
		}
		if (trips.length === 0 && failure) throw new Error(`M\u00c1V -> ${failure}`)
		return trips
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createMavOperator({ ...options, resolveExactBooking: SCAN_BOOKING })
		return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
			...trip,
			booking: undefined,
		}))
	},
	bookingLink (_route, _isoDay, _fareOptions, trip) {
		return trip?.providerId === MAV_OPERATOR_ID && trip.booking
			? trip.booking
			: { href: '', precision: 'fare' }
	},
})
