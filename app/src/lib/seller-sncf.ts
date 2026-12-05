import {
	sellerStationsMatch, type SellerStationIdentity,
} from './seller-match.js'
import {
	parseAutomatedSellerCheckoutLink,
} from './seller-checkout-link.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult, SellerTravelClass,
} from './seller-quotes.js'
import type { TransportRequest, TransportResponse } from './types.js'

export const SNCF_SELLER_ID = 'sncf'
export const SNCF_CONNECT_ITINERARIES_ENDPOINT =
	'https://www.sncf-connect.com/bff/api/v1/itineraries'
export const SNCF_CONNECT_PUBLIC_BFF_KEY = 'ah1MPO-izehIHD-QZZ9y88n-kku876'

const SNCF_CONNECT_ORIGIN = 'https://www.sncf-connect.com'
const SNCF_CONNECT_REFERER = `${SNCF_CONNECT_ORIGIN}/en-en/`
const SNCF_STATION_ID = /^RESARAIL_STA_\d{7,9}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const TRAVEL_ID = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})_(.+)$/
const SESSION_TTL_MS = 10 * 60_000

/** One exact SNCF Connect station identity used by the BFF and official form. */
export interface SncfStationRecord {
	id: string
	searchLabel: string
	resultLabel: string
}

/** Current public SNCF Connect itinerary request, kept typed for checkout replay. */
export interface SncfConnectItineraryRequest {
	schedule: {
		outward: { date: string, arrivalAt: false }
	}
	mainJourney: {
		origin: { label: string, id: string, codes: readonly [], geolocation: false }
		destination: { label: string, id: string, codes: readonly [], geolocation: false }
	}
	passengers: readonly [{
		id: string
		typology: 'ADULT'
		age: number
		withoutSeatAssignment: false
		hasDisability: false
		hasWheelchair: false
		discountCards: readonly []
	}]
	pets: readonly []
	itineraryId: string
	forceDisplayResults: false
	trainExpected: true
	wishBike: false
	strictMode: false
	directJourney: false
	transporterLabels: readonly []
	metadataY: Readonly<Record<string, never>>
	userNavigation: readonly ['IS_NOT_BUSINESS']
	branch: 'SHOP'
}

/** Query shared by the current BFF and a future credentialed official API. */
export interface SncfSearchInput {
	request: SellerQuoteRequest
	origin: SncfStationRecord
	destination: SncfStationRecord
}

export interface SncfNormalizedLeg {
	originLabel: string
	destinationLabel: string
	departureDay: string
	departureTime: string
	arrivalDay: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
}

export interface SncfNormalizedFare {
	offerId: string
	fareName: string
	amountEur: number
	travelClass: SellerTravelClass
	terms: SellerFareTerms
	uiFlexibility: 'conditional' | 'free' | 'none'
}

export type SncfClassAvailability = 'complete' | 'none' | 'invalid'

export interface SncfNormalizedProposal {
	proposalId: string
	travelId: string
	partyCount: number
	bookable: boolean
	legs: readonly SncfNormalizedLeg[]
	fares: readonly SncfNormalizedFare[]
	availability: Record<SellerTravelClass, SncfClassAvailability>
}

/** Replay evidence is public search state, never a cookie, credential or challenge token. */
export type SncfSearchEvidence =
	| { kind: 'connect-bff', request: SncfConnectItineraryRequest }
	| { kind: 'partner-osdm', reference: string }

export type SncfSearchResult =
	| {
		kind: 'success'
		proposals: readonly SncfNormalizedProposal[]
		evidence: SncfSearchEvidence
	}
	| { kind: 'failure', failure: SellerProviderFailure }

/** Normalized official API boundary; a credentialed OSDM source can replace the BFF. */
export interface SncfOfferSource {
	readonly kind: 'connect-bff' | 'partner-osdm'
	search (input: SncfSearchInput): Promise<SncfSearchResult>
}

/** A cookie/fingerprint-bound SNCF BFF session owned by the platform layer. */
export interface SncfApiSession {
	readonly mode: 'fingerprinted-direct' | 'same-origin-browser'
	readonly expiresAt?: number
	request (request: TransportRequest): Promise<TransportResponse>
	close (): Promise<void>
}

/**
 * Creates a session after the platform has completed current DataDome telemetry.
 * The seller deliberately neither knows nor stores cookies or synthetic telemetry.
 */
export interface SncfApiSessionFactory {
	createSession (): Promise<SncfApiSession>
}

export interface SncfConnectBffSourceOptions {
	sessions: SncfApiSessionFactory
	randomUuid?: () => string
	now?: () => number
	sessionTtlMs?: number
}

/** A fare-bound checkout prepared by a trusted local SNCF flow. */
export interface SncfExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

export interface SncfExactBookingContext {
	request: SellerQuoteRequest
	origin: SncfStationRecord
	destination: SncfStationRecord
	evidence: SncfSearchEvidence
	proposal: SncfNormalizedProposal
	fare: SncfNormalizedFare
	fareId: string
	linkFareName: string
}

export type SncfExactBookingResolver = (
	context: SncfExactBookingContext,
) => Promise<SncfExactBookingLink | null>

export interface SncfSellerProviderOptions {
	source: SncfOfferSource
	resolveRequestStation (station: SellerStationIdentity): SncfStationRecord | null
	resolveReturnedStation (label: string): SellerStationIdentity | null
	resolveExactBooking: SncfExactBookingResolver
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SncfSearchResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string | null): value is string =>
	value !== null && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const boundedText = (value: string | null, maximum = 180): string | null =>
	value !== null && value.length <= maximum ? value : null

const stationRecord = (value: SncfStationRecord | null): SncfStationRecord | null => {
	if (!value || !SNCF_STATION_ID.test(value.id)) return null
	const searchLabel = boundedText(stringValue(value.searchLabel))
	const resultLabel = boundedText(stringValue(value.resultLabel))
	return searchLabel && resultLabel ? { id: value.id, searchLabel, resultLabel } : null
}

const resolvedStation = (
	resolve: SncfSellerProviderOptions['resolveRequestStation'],
	station: SellerStationIdentity,
): SncfStationRecord | null => {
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
			(Number.isInteger(traveller.age) && traveller.age >= 30 && traveller.age <= 59)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const preparedInput = (
	request: SellerQuoteRequest,
	resolve: SncfSellerProviderOptions['resolveRequestStation'],
): { blocker: SellerProviderBlocker | null, input: SncfSearchInput | null } => {
	if (!validIsoDay(request.isoDay)) return { blocker: { code: 'day', reason: null }, input: null }
	if (!oneSupportedAdult(request)) return { blocker: { code: 'party', reason: null }, input: null }
	if (request.bikeCarriage) return { blocker: { code: 'add-on', reason: null }, input: null }
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination) return { blocker: { code: 'route', reason: null }, input: null }
	if (request.itinerary.legs.length !== 1) {
		return { blocker: { code: 'itinerary', reason: null }, input: null }
	}
	const leg = request.itinerary.legs[0]
	if (!leg || leg.mode !== 'rail' || !leg.origin || !leg.destination ||
		!validInstant(leg.departure) || !validInstant(leg.arrival) ||
		Date.parse(leg.arrival) <= Date.parse(leg.departure) ||
		leg.departure.slice(0, 10) !== request.isoDay ||
		leg.arrival.slice(0, 10) !== request.isoDay ||
		!stringValue(leg.trainCategory) || !stringValue(leg.trainNumber) ||
		!sellerStationsMatch(leg.origin, request.origin) ||
		!sellerStationsMatch(leg.destination, request.destination)) {
		return { blocker: { code: 'itinerary', reason: null }, input: null }
	}
	const legOrigin = resolvedStation(resolve, leg.origin)
	const legDestination = resolvedStation(resolve, leg.destination)
	if (!legOrigin || !legDestination || legOrigin.id !== origin.id || legDestination.id !== destination.id) {
		return { blocker: { code: 'itinerary', reason: null }, input: null }
	}
	const localHour = Number(leg.departure.slice(11, 13))
	if (!Number.isInteger(localHour) || localHour < 4 || localHour > 23) {
		return { blocker: { code: 'itinerary', reason: null }, input: null }
	}
	return { blocker: null, input: { request, origin, destination } }
}

const defaultRandomUuid = (): string => globalThis.crypto.randomUUID()

const shiftedSearchAnchor = (departure: string): string | null => {
	const parsed = Date.parse(departure)
	if (!Number.isFinite(parsed)) return null
	return new Date(parsed - 60 * 60_000).toISOString()
}

const connectRequest = (
	input: SncfSearchInput,
	randomUuid: () => string,
): SncfConnectItineraryRequest | null => {
	const departure = input.request.itinerary.legs[0]?.departure
	if (!validInstant(departure)) return null
	const date = shiftedSearchAnchor(departure)
	let passengerId: string
	let itineraryId: string
	try {
		passengerId = randomUuid()
		itineraryId = randomUuid()
	} catch {
		return null
	}
	if (!date || !UUID.test(passengerId) || !UUID.test(itineraryId)) return null
	return {
		schedule: { outward: { date, arrivalAt: false } },
		mainJourney: {
			origin: {
				label: input.origin.searchLabel,
				id: input.origin.id,
				codes: [],
				geolocation: false,
			},
			destination: {
				label: input.destination.searchLabel,
				id: input.destination.id,
				codes: [],
				geolocation: false,
			},
		},
		passengers: [{
			id: passengerId,
			typology: 'ADULT',
			age: input.request.travellers[0]?.age ?? 30,
			withoutSeatAssignment: false,
			hasDisability: false,
			hasWheelchair: false,
			discountCards: [],
		}],
		pets: [],
		itineraryId,
		forceDisplayResults: false,
		trainExpected: true,
		wishBike: false,
		strictMode: false,
		directJourney: false,
		transporterLabels: [],
		metadataY: {},
		userNavigation: ['IS_NOT_BUSINESS'],
		branch: 'SHOP',
	}
}

const bffRequest = (body: SncfConnectItineraryRequest): TransportRequest => ({
	url: SNCF_CONNECT_ITINERARIES_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: 'application/json, text/plain, */*',
		'Accept-Language': 'en-GB,en;q=0.9',
		'Content-Type': 'application/json',
		Origin: SNCF_CONNECT_ORIGIN,
		Referer: SNCF_CONNECT_REFERER,
		'x-api-env': 'production',
		'x-bff-key': SNCF_CONNECT_PUBLIC_BFF_KEY,
		'x-client-app-id': 'front-web',
		'x-client-channel': 'web',
		'x-market-locale': 'en_EN',
	},
	body: JSON.stringify(body),
})

const folded = (value: string): string => value.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[\u2018\u2019]/g, "'")
	.replace(/\s+/g, ' ')
	.trim()
	.toLowerCase()

const euroAmount = (value: unknown): number | null => {
	const raw = stringValue(value)
	if (!raw) return null
	const normalized = raw.replace(/[\u00a0\u202f]/g, ' ').trim()
	const match = /^(\d{1,4}(?:[ .]\d{3})*(?:[,.]\d{1,2})?)\s*(?:\u20ac|EUR)$/.exec(normalized)
	if (!match?.[1]) return null
	const amount = Number(match[1].replace(/[ .](?=\d{3}(?:\D|$))/g, '').replace(',', '.'))
	return Number.isFinite(amount) && amount > 0 && amount <= 10_000
		? Number(amount.toFixed(2))
		: null
}

const normalizedTrain = (value: string): string => folded(value).replace(/[^a-z0-9]/g, '')

/** DB labels the measured Germany-France ICE services as RHI; SNCF returns ICE. */
export const sncfTrainCategoriesEquivalent = (left: string, right: string): boolean => {
	const normalizedLeft = normalizedTrain(left)
	const normalizedRight = normalizedTrain(right)
	return normalizedLeft === normalizedRight ||
		(normalizedLeft === 'rhi' && normalizedRight === 'ice') ||
		(normalizedLeft === 'ice' && normalizedRight === 'rhi')
}

const trainNumber = (value: unknown): string | null => {
	const raw = stringValue(value)
	if (!raw) return null
	const normalized = raw.replace(/^n\s*[\u00b0o.]?\s*/i, '').trim()
	return /^[A-Za-z0-9 -]{1,30}$/.test(normalized) ? normalized : null
}

const addDay = (isoDay: string, days: number): string | null => {
	const parsed = Date.parse(`${isoDay}T00:00:00Z`)
	if (!Number.isFinite(parsed)) return null
	return new Date(parsed + days * 86_400_000).toISOString().slice(0, 10)
}

const termsFromConditions = (
	conditions: string,
	placementIncluded: boolean,
): { terms: SellerFareTerms, uiFlexibility: SncfNormalizedFare['uiFlexibility'] } | null => {
	if (!placementIncluded) return null
	const text = folded(conditions)
	let refund: SellerFareTerms['refund']
	let exchange: SellerFareTerms['exchange']
	let uiFlexibility: SncfNormalizedFare['uiFlexibility']
	if ((text.includes('ni echangeable ni remboursable') ||
		(text.includes('non echangeable') && text.includes('non remboursable')))) {
		refund = 'not-permitted'
		exchange = 'not-permitted'
		uiFlexibility = 'none'
	} else if (text.includes('echange') && text.includes('remboursement sans frais') &&
		text.includes('30 min apres depart')) {
		refund = 'permitted-free'
		exchange = 'permitted-free'
		uiFlexibility = 'free'
	} else if (text.includes('echangeable') && text.includes('remboursable') &&
		text.includes('frais') && (text.includes('j-7') || text.includes('19'))) {
		refund = 'permitted-with-fee'
		exchange = 'permitted-with-fee'
		uiFlexibility = 'conditional'
	} else {
		return null
	}
	return {
		terms: {
			trainBinding: 'bound',
			validity: { kind: 'itinerary' },
			refund,
			exchange,
			seatReservation: 'included',
			localTransit: 'not-included',
		},
		uiFlexibility,
	}
}

const parsedLeg = (proposal: Record<string, unknown>): SncfNormalizedLeg | null => {
	const travelId = stringValue(proposal.travelId)
	const match = travelId && TRAVEL_ID.exec(travelId)
	const timeline = objectValue(proposal.globalTimeline)
	if (!match || !timeline || !Array.isArray(timeline.steps)) return null
	const trainSteps = timeline.steps
		.map(step => objectValue(objectValue(step)?.train))
		.filter((step): step is Record<string, unknown> => step !== null)
	if (trainSteps.length !== 1) return null
	const train = trainSteps[0]
	const departure = objectValue(train?.departure)
	const arrival = objectValue(train?.arrival)
	const transporter = objectValue(train?.transporter)
	const originLabel = boundedText(stringValue(departure?.stationLabel))
	const destinationLabel = boundedText(stringValue(arrival?.stationLabel))
	const departureTime = stringValue(departure?.timeLabel)
	const arrivalTime = stringValue(arrival?.timeLabel)
	const category = boundedText(stringValue(transporter?.description), 60)
	const number = trainNumber(transporter?.number)
	const departureDay = match[1]
	if (!originLabel || !destinationLabel || !departureTime || !arrivalTime || !category || !number ||
		!departureDay || !/^\d{2}:\d{2}$/.test(departureTime) || !/^\d{2}:\d{2}$/.test(arrivalTime) ||
		match[2] !== departureTime || !match[3]?.split(',').map(value => value.trim()).includes(number)) return null
	const arrivalDay = arrivalTime < departureTime ? addDay(departureDay, 1) : departureDay
	if (!arrivalDay) return null
	const topDeparture = objectValue(proposal.departure)
	const topArrival = objectValue(proposal.arrival)
	if (stringValue(topDeparture?.originStationLabel) !== originLabel ||
		stringValue(topDeparture?.timeLabel) !== departureTime ||
		stringValue(topArrival?.destinationStationLabel) !== destinationLabel ||
		stringValue(topArrival?.timeLabel) !== arrivalTime) return null
	return {
		originLabel,
		destinationLabel,
		departureDay,
		departureTime,
		arrivalDay,
		arrivalTime,
		trainCategory: category,
		trainNumber: number,
	}
}

const parsedFare = (
	value: unknown,
	proposalId: string,
	leg: SncfNormalizedLeg,
	travelClass: SellerTravelClass,
): SncfNormalizedFare | null => {
	const offer = objectValue(value)
	const offerId = offer && boundedText(stringValue(offer.id), 300)
	const header = objectValue(offer?.header)
	const comfort = objectValue(offer?.comfortClass)
	const expectedClass = travelClass === 'first' ? 'FIRST' : 'SECOND'
	const expectedComfort = travelClass === 'first' ? '1re' : '2de'
	const amount = euroAmount(offer?.priceLabel)
	if (!offer || !offerId || !amount || stringValue(offer.type) !== 'NORMAL' ||
		stringValue(comfort?.code) !== expectedClass ||
		!['PRO', expectedClass].includes(stringValue(header?.type) ?? '')) return null
	if (!Array.isArray(offer.travelersFares) || offer.travelersFares.length !== 1) return null
	const traveller = objectValue(offer.travelersFares[0])
	if (!traveller || euroAmount(traveller.priceLabel) !== amount ||
		!Array.isArray(traveller.segmentFares) || traveller.segmentFares.length !== 1) return null
	const segment = objectValue(traveller.segmentFares[0])
	const fareName = segment && boundedText(stringValue(segment.fareName))
	const conditions = segment && boundedText(stringValue(
		segment.fareSemanticConditions ?? segment.fareConditions,
	), 4_000)
	if (!segment || !fareName || !conditions || stringValue(segment.transporterType) !== 'TRAIN' ||
		normalizedTrain(stringValue(segment.transporterName) ?? '') !== normalizedTrain(leg.trainCategory) ||
		trainNumber(segment.transporterDescription) !== leg.trainNumber ||
		stringValue(segment.comfort) !== expectedComfort || euroAmount(segment.price) !== amount) return null
	if (!Array.isArray(traveller.subtitles) || traveller.subtitles.length !== 1 ||
		folded(String(traveller.subtitles[0])) !== folded(fareName)) return null

	const placements = objectValue(offer.segmentPlacements)
	if (!placements || !Array.isArray(placements.segments) || placements.segments.length !== 1 ||
		booleanValue(placements.isOneOfComfortSpacesMandatory) !== false) return null
	const placement = objectValue(placements.segments[0])
	const info = objectValue(placement?.segmentInfo)
	if (!placement || !info || stringValue(info.segmentId) !== proposalId ||
		stringValue(info.originLabel) !== leg.originLabel ||
		stringValue(info.destinationLabel) !== leg.destinationLabel ||
		stringValue(info.comfort) !== expectedComfort ||
		!normalizedTrain(stringValue(info.transporterDescription) ?? '')
			.includes(normalizedTrain(`${leg.trainCategory}${leg.trainNumber}`))) return null
	const parsedTerms = termsFromConditions(conditions, true)
	if (!parsedTerms) return null
	return {
		offerId,
		fareName,
		amountEur: amount,
		travelClass,
		terms: parsedTerms.terms,
		uiFlexibility: parsedTerms.uiFlexibility,
	}
}

const classFares = (
	proposal: Record<string, unknown>,
	proposalId: string,
	leg: SncfNormalizedLeg,
	travelClass: SellerTravelClass,
): { status: SncfClassAvailability, fares: SncfNormalizedFare[] } => {
	const key = travelClass === 'first' ? 'firstComfortClassOffers' : 'secondComfortClassOffers'
	if (proposal[key] === undefined || proposal[key] === null) return { status: 'none', fares: [] }
	const comfort = objectValue(proposal[key])
	if (!comfort || !Array.isArray(comfort.offers)) return { status: 'invalid', fares: [] }
	if (comfort.offers.length === 0) return { status: 'none', fares: [] }
	const fares = comfort.offers.map(value => parsedFare(value, proposalId, leg, travelClass))
	return fares.some(fare => fare === null)
		? { status: 'invalid', fares: [] }
		: { status: 'complete', fares: fares as SncfNormalizedFare[] }
}

const parsedProposal = (value: unknown): SncfNormalizedProposal | null => {
	const raw = objectValue(value)
	const proposalId = raw && boundedText(stringValue(raw.id), 180)
	const travelId = raw && boundedText(stringValue(raw.travelId), 180)
	const partyCount = raw && integer(raw.passengersCount)
	const status = objectValue(raw?.status)
	const quantities = objectValue(raw?.quantities)
	const leg = raw && parsedLeg(raw)
	if (!raw || !proposalId || !travelId || partyCount === null || !status || !quantities || !leg ||
		booleanValue(status.isBookable) === null || integer(quantities.TRAVELER) !== partyCount) return null
	const first = classFares(raw, proposalId, leg, 'first')
	const second = classFares(raw, proposalId, leg, 'second')
	return {
		proposalId,
		travelId,
		partyCount,
		bookable: Boolean(status.isBookable),
		legs: [leg],
		fares: [...first.fares, ...second.fares],
		availability: { first: first.status, second: second.status },
	}
}

const proposalDirectness = (value: unknown): 'direct' | 'other' | 'invalid' => {
	const proposal = objectValue(value)
	const timeline = objectValue(proposal?.globalTimeline)
	if (!proposal || !timeline || !Array.isArray(timeline.steps)) return 'invalid'
	let trains = 0
	for (const stepValue of timeline.steps) {
		const step = objectValue(stepValue)
		if (!step) return 'invalid'
		if (step.train === undefined || step.train === null) continue
		if (!objectValue(step.train)) return 'invalid'
		trains += 1
	}
	return trains === 1 ? 'direct' : 'other'
}

const parseBffResponse = (
	body: string,
	request: SncfConnectItineraryRequest,
): SncfSearchResult => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		return failure(/datadome|captcha|access denied/i.test(body) ? 'challenge' : 'invalid-response', false)
	}
	const root = objectValue(data)
	const longDistance = objectValue(root?.longDistance)
	const proposals = objectValue(longDistance?.proposals)
	if (!root || !longDistance || !proposals || !Array.isArray(proposals.proposals)) {
		return failure('invalid-response', false)
	}
	const classified = proposals.proposals.map(value => ({ value, directness: proposalDirectness(value) }))
	if (classified.some(value => value.directness === 'invalid')) {
		return failure('incomplete-response', false)
	}
	const parsed = classified
		.filter(value => value.directness === 'direct')
		.map(value => parsedProposal(value.value))
	if (parsed.some(value => value === null)) return failure('incomplete-response', false)
	return {
		kind: 'success',
		proposals: parsed as SncfNormalizedProposal[],
		evidence: { kind: 'connect-bff', request },
	}
}

const looksLikeChallenge = (body: string): boolean =>
	/datadome|captcha|verify you are human|access denied|geo\.captcha-delivery/i.test(body)

const responseFailure = (response: TransportResponse): SncfSearchResult => {
	if (response.status === 429) return failure('rate-limited', true)
	if ((response.status === 401 || response.status === 403) && looksLikeChallenge(response.body)) {
		return failure('challenge', true)
	}
	if (response.status === 401 || response.status === 403) return failure('blocked', false)
	if (response.status >= 500) return failure('network', true)
	return failure('invalid-response', false)
}

/** Direct SNCF Connect JSON source with bounded session reuse and one challenge rebootstrap. */
export const createSncfConnectBffSource = ({
	sessions,
	randomUuid = defaultRandomUuid,
	now = Date.now,
	sessionTtlMs = SESSION_TTL_MS,
}: SncfConnectBffSourceOptions): SncfOfferSource => {
	if (!Number.isFinite(sessionTtlMs) || sessionTtlMs < 1_000 || sessionTtlMs > 30 * 60_000) {
		throw new Error('Invalid SNCF session lifetime')
	}
	let active: { session: SncfApiSession, createdAt: number } | null = null
	let creating: Promise<SncfApiSession> | null = null
	const discard = async (): Promise<void> => {
		const previous = active
		active = null
		if (previous) await previous.session.close().catch(() => undefined)
	}
	const acquire = async (): Promise<SncfApiSession> => {
		const current = active
		if (current && now() - current.createdAt < sessionTtlMs &&
			(current.session.expiresAt === undefined || current.session.expiresAt > now())) return current.session
		await discard()
		if (!creating) {
			creating = sessions.createSession().then(session => {
				if (session.mode !== 'fingerprinted-direct' && session.mode !== 'same-origin-browser') {
					throw new Error('Invalid SNCF session mode')
				}
				active = { session, createdAt: now() }
				return session
			}).finally(() => { creating = null })
		}
		return creating
	}
	return {
		kind: 'connect-bff',
		async search (input): Promise<SncfSearchResult> {
			const body = connectRequest(input, randomUuid)
			if (!body) return failure('unsupported-response', false)
			for (let attempt = 0; attempt < 2; attempt += 1) {
				let session: SncfApiSession
				let response: TransportResponse
				try {
					session = await acquire()
					response = await session.request(bffRequest(body))
				} catch {
					return failure('network', true)
				}
				if (response.status === 200) return parseBffResponse(response.body, body)
				if ((response.status === 401 || response.status === 403) &&
					looksLikeChallenge(response.body) && attempt === 0) {
					await discard()
					continue
				}
				return responseFailure(response)
			}
			return failure('challenge', true)
		},
	}
}

const localParts = (instant: string): { day: string, time: string } | null => {
	if (!ISO_INSTANT.test(instant)) return null
	return { day: instant.slice(0, 10), time: instant.slice(11, 16) }
}

const exactProposal = (
	proposal: SncfNormalizedProposal,
	request: SellerQuoteRequest,
	resolveReturned: SncfSellerProviderOptions['resolveReturnedStation'],
): boolean => {
	if (!proposal.bookable || proposal.partyCount !== request.travellers.length || proposal.legs.length !== 1) {
		return false
	}
	const requested = request.itinerary.legs[0]
	const returned = proposal.legs[0]
	if (!requested || !returned || !requested.origin || !requested.destination ||
		!requested.departure || !requested.arrival || !requested.trainCategory || !requested.trainNumber) return false
	let origin: SellerStationIdentity | null
	let destination: SellerStationIdentity | null
	try {
		origin = resolveReturned(returned.originLabel)
		destination = resolveReturned(returned.destinationLabel)
	} catch {
		return false
	}
	const departure = localParts(requested.departure)
	const arrival = localParts(requested.arrival)
	return Boolean(origin && destination && departure && arrival &&
		sellerStationsMatch(origin, requested.origin) && sellerStationsMatch(destination, requested.destination) &&
		returned.departureDay === departure.day && returned.departureTime === departure.time &&
		returned.arrivalDay === arrival.day && returned.arrivalTime === arrival.time &&
			sncfTrainCategoriesEquivalent(returned.trainCategory, requested.trainCategory) &&
		returned.trainNumber === trainNumber(requested.trainNumber))
}

const fnv = (value: string): string => {
	let hash = 0x811c9dc5
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash.toString(16).padStart(8, '0')
}

/** Stable, URL-safe semantic identity for one SNCF fare; raw offer ids stay in memory. */
export const sncfFareIdentity = (
	proposal: SncfNormalizedProposal,
	fare: SncfNormalizedFare,
): string => `sncf-${fnv([
	...proposal.legs.flatMap(leg => [
		leg.originLabel, leg.destinationLabel, leg.departureDay, leg.departureTime,
		leg.arrivalDay, leg.arrivalTime, leg.trainCategory, leg.trainNumber,
	]),
	fare.fareName,
	fare.amountEur.toFixed(2),
	fare.terms.refund,
	fare.terms.exchange,
].join('|'))}-${Math.round(fare.amountEur * 100)}`

/** ASCII display proof carried by the internal checkout link. */
export const sncfLinkFareName = (fareName: string): string => {
	const normalized = fareName.normalize('NFKD').replace(/[^\x20-\x7E]/g, '')
		.replace(/\s+/g, ' ').trim()
	return /^[A-Za-z0-9._:@+ -]{1,180}$/.test(normalized) ? normalized : 'Verified SNCF fare'
}

const sncfIdentifier = (station: SellerStationIdentity | null): string | null => {
	const prefix = `${SNCF_SELLER_ID}:`
	const value = station?.identifiers.find(identifier => identifier.startsWith(prefix))
		?.slice(prefix.length).trim()
	return value && SNCF_STATION_ID.test(value) ? value : null
}

const exactBooking = (
	booking: SncfExactBookingLink | null,
	context: SncfExactBookingContext,
): booking is SncfExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href.trim())
	const expected = context.request.itinerary.legs[0]
	return Boolean(state && expected && state.providerId === SNCF_SELLER_ID && state.handoffToken &&
		state.originId === sncfIdentifier(context.request.origin) &&
		state.destinationId === sncfIdentifier(context.request.destination) &&
		state.isoDay === context.request.isoDay && state.travelClass === context.request.travelClass &&
		state.fareId === context.fareId && state.fareName === context.linkFareName &&
		state.legs.length === 1 && state.legs[0]?.originId === sncfIdentifier(expected.origin) &&
		state.legs[0]?.destinationId === sncfIdentifier(expected.destination) &&
		state.legs[0]?.departure === expected.departure && state.legs[0]?.arrival === expected.arrival &&
			sncfTrainCategoriesEquivalent(state.legs[0]?.trainCategory ?? '', expected.trainCategory ?? '') &&
		state.legs[0]?.trainNumber === expected.trainNumber)
}

const operatorFor = (category: string): { id: string, name: string } => {
	const normalized = normalizedTrain(category)
	if (normalized === 'ice') return { id: 'db-fernverkehr', name: 'DB Fernverkehr' }
	if (normalized.includes('tgv')) return { id: 'sncf-voyageurs', name: 'SNCF Voyageurs' }
	return { id: `sncf-train-${normalized || 'unknown'}`, name: category }
}

const quoteFrom = (
	request: SellerQuoteRequest,
	proposal: SncfNormalizedProposal,
	fare: SncfNormalizedFare,
	booking: SncfExactBookingLink,
): SellerFareQuote => ({
	id: `${SNCF_SELLER_ID}-${sncfFareIdentity(proposal, fare)}`,
	providerId: SNCF_SELLER_ID,
	seller: { id: SNCF_SELLER_ID, name: 'SNCF Connect' },
	operators: [operatorFor(proposal.legs[0]?.trainCategory ?? 'Train')],
	fareName: fare.fareName,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: fare.amountEur, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: 'included',
		requiredAddOns: 'included',
	},
	terms: fare.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: booking.href.trim(), precision: 'fare' },
})

/** Fail-closed SNCF seller for exact direct international trains. */
export const createSncfSellerProvider = (options: SncfSellerProviderOptions): SellerQuoteProvider => ({
	id: SNCF_SELLER_ID,
	name: 'SNCF Connect',
	blocks: request => preparedInput(request, options.resolveRequestStation).blocker,
	async quotes (request): Promise<SellerQuoteResult> {
		const prepared = preparedInput(request, options.resolveRequestStation)
		if (prepared.blocker || !prepared.input) return { kind: 'success', quotes: [] }
		let searched: SncfSearchResult
		try {
			searched = await options.source.search(prepared.input)
		} catch {
			return { kind: 'failure', failure: { code: 'network', retryable: true, message: null } }
		}
		if (searched.kind === 'failure') return searched
		const exact = searched.proposals.filter(proposal =>
			exactProposal(proposal, request, options.resolveReturnedStation))
		if (exact.length === 0) return { kind: 'success', quotes: [] }
		if (exact.length !== 1) {
			return { kind: 'failure', failure: { code: 'unsupported-response', retryable: false, message: null } }
		}
		const proposal = exact[0]
		if (!proposal) return { kind: 'success', quotes: [] }
		if (proposal.availability[request.travelClass] === 'invalid') {
			return { kind: 'failure', failure: { code: 'incomplete-response', retryable: false, message: null } }
		}
		const fares = proposal.fares.filter(fare => fare.travelClass === request.travelClass)
		if (proposal.availability[request.travelClass] === 'none' || fares.length === 0) {
			return { kind: 'success', quotes: [] }
		}
		const quotes: SellerFareQuote[] = []
		const seen = new Set<string>()
		for (const fare of fares) {
			const identity = sncfFareIdentity(proposal, fare)
			if (seen.has(identity)) continue
			seen.add(identity)
			const context: SncfExactBookingContext = {
				request,
				origin: prepared.input.origin,
				destination: prepared.input.destination,
				evidence: searched.evidence,
				proposal,
				fare,
				fareId: identity,
				linkFareName: sncfLinkFareName(fare.fareName),
			}
			let booking: SncfExactBookingLink | null
			try {
				booking = await options.resolveExactBooking(context)
			} catch {
				return { kind: 'failure', failure: { code: 'network', retryable: true, message: null } }
			}
			if (!exactBooking(booking, context)) {
				return {
					kind: 'failure',
					failure: { code: 'unsupported-response', retryable: false, message: null },
				}
			}
			quotes.push(quoteFrom(request, proposal, fare, booking))
		}
		return { kind: 'success', quotes }
	},
})
