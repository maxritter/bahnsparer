import { sellerItinerariesMatch, type SellerItinerary, type SellerStationIdentity } from './seller-match.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import type {
	SellerBookingLink, SellerFareQuote, SellerFareTerms, SellerOperatorIdentity,
	SellerProviderBlocker, SellerProviderFailure, SellerQuoteProvider, SellerQuoteRequest,
	SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'

export const TRENITALIA_SELLER_ID = 'trenitalia'

const BFF_BASE = 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/'
const WEB_BASE = 'https://www.lefrecce.it/Channels.Website.WEB/website/'
const WHITELIST_ENDPOINT = `${BFF_BASE}whitelist/enabled`
const SOLUTIONS_ENDPOINT = `${BFF_BASE}ticket/solutions`

export interface TrenitaliaStationRecord {
	id: number
	name: string
	identity: SellerStationIdentity
}

/** One isolated cookie session owned by the injected platform implementation. */
export interface TrenitaliaCookieSession {
	request (transport: Transport, request: TransportRequest): Promise<TransportResponse>
	close (): Promise<void>
}

/** Creates an isolated cookie session so concurrent seller probes cannot share carts. */
export interface TrenitaliaCookieJar {
	createSession (): Promise<TrenitaliaCookieSession>
}

export interface TrenitaliaBookingTrain {
	originName: string
	destinationName: string
	departure: string
	arrival: string
	category: string
	number: string
}

/** Non-secret evidence an exact same-session WebView can use to prepare checkout. */
export interface TrenitaliaExactBookingContext {
	request: SellerQuoteRequest
	origin: { id: number, name: string }
	destination: { id: number, name: string }
	departureTime: string
	trains: readonly TrenitaliaBookingTrain[]
	fare: {
		name: string
		serviceName: string
		amount: number
		currency: 'EUR'
		terms: SellerFareTerms
		seatReservationIncluded: true
	}
}

export interface TrenitaliaExactBookingLink extends SellerBookingLink {
	precision: 'fare'
	automation: 'same-origin-webview'
}

export type TrenitaliaExactBookingResolver = (
	context: TrenitaliaExactBookingContext,
) => Promise<TrenitaliaExactBookingLink | null>

export interface TrenitaliaSellerProviderOptions {
	transport: Transport
	cookieJar: TrenitaliaCookieJar
	resolveRequestStation (station: SellerStationIdentity): TrenitaliaStationRecord | null
	resolveReturnedStation (name: string): SellerStationIdentity | null
	resolveExactBooking: TrenitaliaExactBookingResolver
}

interface RawMoney {
	currency?: string
	amount?: number
	indicative?: boolean
}

interface RawTrain {
	description?: string
	trainCategory?: string
	acronym?: string
	denomination?: string
	name?: string
}

interface RawNode {
	id?: string
	origin?: string
	destination?: string
	departureTime?: string
	arrivalTime?: string
	train?: RawTrain
}

interface RawOffer {
	offerId?: number
	serviceId?: number
	serviceName?: string
	name?: string
	description?: string
	price?: RawMoney
	status?: string
	selected?: boolean
	selecteable?: boolean
}

interface RawService {
	id?: number
	name?: string
	offers?: RawOffer[]
}

interface RawGrid {
	id?: string
	selectedOfferId?: number
	selectedServiceId?: number
	services?: RawService[]
}

interface RawSolution {
	id?: string
	origin?: string
	destination?: string
	departureTime?: string
	arrivalTime?: string
	status?: string
	price?: RawMoney
	trains?: RawTrain[]
	nodes?: RawNode[]
}

interface RawSolutionEnvelope {
	solution?: RawSolution
	grids?: RawGrid[]
}

interface RawSolutionsResponse {
	cartId?: string
	solutions?: RawSolutionEnvelope[]
}

interface RawWhitelistResponse {
	token?: string
}

interface Candidate {
	solutionId: string
	itinerary: SellerItinerary
	trains: TrenitaliaBookingTrain[]
	operators: SellerOperatorIdentity[]
}

interface FinalFare {
	name: string
	serviceName: string
	amount: number
	terms: SellerFareTerms
}

const jsonHeaders = (token?: string): Record<string, string> => ({
	Accept: 'application/json',
	'Accept-Language': 'de-DE,de;q=0.9',
	'Content-Type': 'application/json',
	Origin: 'https://www.lefrecce.it',
	Referer: WEB_BASE,
	...(token ? { 'x-csrf-token': token } : {}),
})

const parseJson = <T>(body: string): T | null => {
	try {
		return JSON.parse(body) as T
	} catch {
		return null
	}
}

const nonEmpty = (value: string | undefined): string | null => {
	const trimmed = value?.trim()
	return trimmed ? trimmed : null
}

const eur = (money: RawMoney | undefined, final: boolean): number | null => {
	if (!money || (money.currency !== '\u20ac' && money.currency !== 'EUR')) return null
	if (!Number.isFinite(money.amount) || (money.amount ?? 0) <= 0) return null
	if (final && money.indicative !== false) return null
	return Number((money.amount as number).toFixed(2))
}

const sameAmount = (left: number, right: number): boolean => Math.abs(left - right) < 0.005

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string | null = null,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message } })

const statusFailure = (response: TransportResponse): SellerQuoteResult => {
	if (response.status === 429) return failure('rate-limited', true)
	if (response.status === 403) {
		return /captcha|challenge|verify you are human|just a moment/i.test(response.body)
			? failure('challenge', false)
			: failure('blocked', false)
	}
	return failure('network', response.status >= 500 || response.status === 408)
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined || (traveller.age >= 27 && traveller.age <= 64)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const requestDeparture = (request: SellerQuoteRequest): string | null => {
	const railLegs = request.itinerary.legs.filter(leg => leg.mode === 'rail')
	if (railLegs.length === 0 || railLegs.length !== request.itinerary.legs.length) return null
	const departure = railLegs[0]?.departure
	if (!departure || departure.slice(0, 10) !== request.isoDay) return null
	return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}$/.test(departure)
		? `${departure.slice(0, 19)}.000`
		: null
}

const station = (
	name: string | undefined,
	resolve: TrenitaliaSellerProviderOptions['resolveReturnedStation'],
): SellerStationIdentity | null => {
	const present = nonEmpty(name)
	return present ? resolve(present) : null
}

const operatorFrom = (train: RawTrain): SellerOperatorIdentity | null => {
	const label = nonEmpty(train.denomination) ?? nonEmpty(train.description)
	if (!label) return null
	if (/DB AG/i.test(label)) return { id: 'db-fernverkehr', name: 'DB Fernverkehr' }
	if (/\u00d6BB|OEBB/i.test(label)) return { id: 'oebb', name: '\u00d6BB' }
	if (/Trenitalia/i.test(label)) return { id: 'trenitalia-operating', name: 'Trenitalia' }
	return null
}

const candidateFrom = (
	envelope: RawSolutionEnvelope,
	resolve: TrenitaliaSellerProviderOptions['resolveReturnedStation'],
	requireCompleteInitialFare = true,
): Candidate | null => {
	const solution = envelope.solution
	const solutionId = nonEmpty(solution?.id)
	const nodes = solution?.nodes ?? []
	const trains = solution?.trains ?? []
	if (!solutionId || solution?.status !== 'SALEABLE' || nodes.length === 0 || nodes.length !== trains.length) {
		return null
	}
	const itineraryLegs: SellerItinerary['legs'][number][] = []
	const bookingTrains: TrenitaliaBookingTrain[] = []
	const operators: SellerOperatorIdentity[] = []
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index]
		const train = trains[index]
		const category = nonEmpty(train?.acronym)
		const number = nonEmpty(train?.name)
		const originName = nonEmpty(node?.origin)
		const destinationName = nonEmpty(node?.destination)
		const departure = nonEmpty(node?.departureTime)
		const arrival = nonEmpty(node?.arrivalTime)
		const origin = station(node?.origin, resolve)
		const destination = station(node?.destination, resolve)
		const operator = train ? operatorFrom(train) : null
		if (!node || !train || !category || !number || !originName || !destinationName ||
			!departure || !arrival || !origin || !destination || (requireCompleteInitialFare && !operator)) return null
		itineraryLegs.push({
			mode: 'rail', origin, destination, departure, arrival,
			trainCategory: category, trainNumber: number,
		})
		bookingTrains.push({ originName, destinationName, departure, arrival, category, number })
		if (operator && !operators.some(candidate => candidate.id === operator.id)) operators.push(operator)
	}
	if (!requireCompleteInitialFare) {
		return {
			solutionId,
			itinerary: { legs: itineraryLegs },
			trains: bookingTrains,
			operators,
		}
	}
	const grids = envelope.grids ?? []
	if (grids.length !== nodes.length) return null
	for (const node of nodes) {
		const grid = grids.find(candidate => candidate.id === node.id)
		const service = grid?.services?.find(candidate => candidate.id === grid.selectedServiceId)
		const offer = service?.offers?.find(candidate => candidate.offerId === grid?.selectedOfferId)
		const offerId = offer?.offerId
		const serviceId = offer?.serviceId
		const name = nonEmpty(offer?.name)
		const serviceName = nonEmpty(offer?.serviceName) ?? nonEmpty(service?.name)
		if (!grid || !service || !offer || offer.status !== 'SALEABLE' || offer.selecteable === false ||
			!name || !serviceName || !Number.isInteger(offerId) || !Number.isInteger(serviceId) ||
			eur(offer.price, false) === null) return null
	}
	return {
		solutionId,
		itinerary: { legs: itineraryLegs },
		trains: bookingTrains,
		operators,
	}
}

const termsFor = (
	name: string,
	description: string,
	seatIncluded: boolean,
	trainCategory: string,
): SellerFareTerms | null => {
	if (!seatIncluded) return null
	const knownNoChange = /(change and refund not allowed|umtausch und erstattung nicht m\u00f6glich)/i.test(description)
	if (/sparschiene/i.test(name) && knownNoChange) {
		return {
			trainBinding: 'bound', validity: { kind: 'itinerary' },
			refund: 'not-permitted', exchange: 'not-permitted',
			seatReservation: 'included', localTransit: 'not-included',
		}
	}
	const adultStandard = /^adult\/standard$/i.test(name) &&
		/(standard adult fare|standardtarif erwachsene)/i.test(description)
	// Current official international-fare table: DB/OEBB Railjet/Eurocity Adult/Standard
	// is refundable without deduction until 24h before departure; booking changes are forbidden.
	// https://www.trenitalia.com/en/html/trenitalia/Info_Tariffe_en_LeFrecce.html
	if (adultStandard && /^(?:RJ|EC)$/i.test(trainCategory)) {
		return {
			trainBinding: 'bound', validity: { kind: 'itinerary' },
			refund: 'permitted-free', exchange: 'not-permitted',
			seatReservation: 'included', localTransit: 'not-included',
		}
	}
	return null
}

const readOnlyFareFrom = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
): FinalFare | null => {
	const solution = envelope.solution
	const grids = envelope.grids ?? []
	if (!solution || candidate.itinerary.legs.length !== 1 || grids.length !== 1) return null
	const grid = grids[0]
	const service = grid?.services?.find(value => value.id === grid.selectedServiceId)
	const offer = service?.offers?.find(value => value.offerId === grid?.selectedOfferId)
	const amount = eur(offer?.price, true)
	const solutionAmount = eur(solution.price, true)
	const name = nonEmpty(offer?.name)
	const description = nonEmpty(offer?.description)
	const serviceName = nonEmpty(offer?.serviceName) ?? nonEmpty(service?.name)
	const trainCategory = candidate.trains[0]?.category ?? ''
	const seatIncluded = description !== null &&
		/(?:seat reservation|sitzplatzreservierung) (?:is )?included/i.test(description)
	const terms = name && description ? termsFor(name, description, seatIncluded, trainCategory) : null
	if (!offer || offer.status !== 'SALEABLE' || offer.selecteable === false || amount === null ||
		solutionAmount === null || !sameAmount(amount, solutionAmount) || !name || !serviceName ||
		!/^2/.test(serviceName) || !terms) return null
	return { name, serviceName, amount, terms }
}

const providerIdentifier = (identifiers: readonly string[]): string | null => {
	const prefix = `${TRENITALIA_SELLER_ID}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && /^\d{9,12}$/.test(found) ? found : null
}

const checkoutStateMatches = (
	state: AutomatedSellerCheckoutState,
	context: TrenitaliaExactBookingContext,
): boolean => {
	const originId = providerIdentifier(context.request.origin.identifiers)
	const destinationId = providerIdentifier(context.request.destination.identifiers)
	if (!originId || !destinationId || state.providerId !== TRENITALIA_SELLER_ID ||
		state.handoffToken === undefined || state.originId !== originId || state.destinationId !== destinationId ||
		state.isoDay !== context.request.isoDay || state.travelClass !== context.request.travelClass ||
		state.legs.length !== context.request.itinerary.legs.length) return false
	return state.legs.every((leg, index) => {
		const expected = context.request.itinerary.legs[index]
		if (!expected || expected.mode !== 'rail' || !expected.origin || !expected.destination) return false
		return leg.originId === providerIdentifier(expected.origin.identifiers) &&
			leg.destinationId === providerIdentifier(expected.destination.identifiers) &&
			leg.departure === expected.departure && leg.arrival === expected.arrival &&
			leg.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, '') ===
				expected.trainCategory?.toLowerCase().replace(/[^a-z0-9]/g, '') &&
			leg.trainNumber === expected.trainNumber
	})
}

const exactBooking = (
	booking: TrenitaliaExactBookingLink | null,
	context: TrenitaliaExactBookingContext,
): booking is TrenitaliaExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	return state !== null && checkoutStateMatches(state, context)
}

const quoteFrom = (
	request: SellerQuoteRequest,
	candidate: Candidate,
	fare: FinalFare,
	booking: TrenitaliaExactBookingLink,
): SellerFareQuote => ({
	id: `${TRENITALIA_SELLER_ID}-${request.isoDay}-${candidate.trains.map(train => train.number).join('-')}`,
	providerId: TRENITALIA_SELLER_ID,
	seller: { id: TRENITALIA_SELLER_ID, name: 'Trenitalia' },
	operators: candidate.operators,
	fareName: fare.name,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: candidate.itinerary,
	total: { amount: fare.amount, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'none', requiredAddOns: 'included',
	},
	terms: fare.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking,
})

/** Trenitalia's exact-itinerary seller flow with final partner reservation pricing. */
export const createTrenitaliaSellerProvider = (
	options: TrenitaliaSellerProviderOptions,
): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null => {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) return { code: 'day', reason: null }
		if (!options.resolveRequestStation(request.origin) || !options.resolveRequestStation(request.destination)) {
			return { code: 'route', reason: null }
		}
		if (request.travelClass !== 'second') return { code: 'travel-class', reason: null }
		if (!oneSupportedAdult(request)) return { code: 'party', reason: null }
		if (request.bikeCarriage) return { code: 'add-on', reason: null }
		if (requestDeparture(request) === null) return { code: 'itinerary', reason: null }
		return null
	}

	return {
		id: TRENITALIA_SELLER_ID,
		name: 'Trenitalia',
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			if (blocks(request)) return { kind: 'success', quotes: [] }
			const origin = options.resolveRequestStation(request.origin)
			const destination = options.resolveRequestStation(request.destination)
			const departureTime = requestDeparture(request)
			if (!origin || !destination || !departureTime) return { kind: 'success', quotes: [] }

			let session: TrenitaliaCookieSession | null = null
			let result: SellerQuoteResult = failure('network', true)
			let closeFailed = false
			try {
				session = await options.cookieJar.createSession()
				const whitelistResponse = await session.request(options.transport, {
					url: WHITELIST_ENDPOINT,
					method: 'POST', headers: jsonHeaders(), body: '{}',
				})
				if (whitelistResponse.status !== 200) {
					result = statusFailure(whitelistResponse)
				} else {
					const token = nonEmpty(parseJson<RawWhitelistResponse>(whitelistResponse.body)?.token)
					if (!token) {
						result = failure('invalid-response', false)
					} else {
						const searchResponse = await session.request(options.transport, {
							url: SOLUTIONS_ENDPOINT,
							method: 'POST', headers: jsonHeaders(token),
							body: JSON.stringify({
								departureLocationId: origin.id,
								arrivalLocationId: destination.id,
								departureTime,
								adults: 1,
								children: 0,
								criteria: {
									frecceOnly: false, regionalOnly: false, noChanges: false,
									order: 'DEPARTURE_DATE', limit: 10, offset: 0,
								},
								advancedSearchRequest: { bestFare: false },
							}),
						})
						if (searchResponse.status !== 200) {
							result = statusFailure(searchResponse)
						} else {
							const parsed = parseJson<RawSolutionsResponse>(searchResponse.body)
							if (!parsed) {
								result = failure('invalid-response', false)
							} else {
								const exactEnvelopes = (parsed.solutions ?? [])
									.map(envelope => ({
										envelope,
										candidate: candidateFrom(envelope, options.resolveReturnedStation),
									}))
									.filter(item => item.candidate !== null &&
										sellerItinerariesMatch(item.candidate.itinerary, request.itinerary))
								if (exactEnvelopes.length === 0) {
									// A search with no complete exact grid is a valid no-final-fare result.
									// Indicative/partial prices remain unavailable and can never win.
									result = { kind: 'success', quotes: [] }
								} else if (exactEnvelopes.length !== 1 || !exactEnvelopes[0]?.candidate) {
									result = failure('unsupported-response', false)
								} else {
									const candidate = exactEnvelopes[0].candidate
									const fare = readOnlyFareFrom(exactEnvelopes[0].envelope, candidate)
									if (!fare) {
										result = { kind: 'success', quotes: [] }
									} else {
										const bookingContext: TrenitaliaExactBookingContext = {
											request,
											origin: { id: origin.id, name: origin.name },
											destination: { id: destination.id, name: destination.name },
											departureTime,
											trains: candidate.trains,
											fare: {
												name: fare.name,
												serviceName: fare.serviceName,
												amount: fare.amount,
												currency: 'EUR',
												terms: fare.terms,
												seatReservationIncluded: true,
											},
										}
										const booking = await options.resolveExactBooking(bookingContext)
										result = exactBooking(booking, bookingContext)
											? { kind: 'success', quotes: [quoteFrom(request, candidate, fare, booking)] }
											: failure(
												'unsupported-response', false,
												'Trenitalia konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
											)
									}
								}
							}
						}
					}
				}
			}
			catch {
				result = failure('network', true)
			} finally {
				if (session) {
					try {
						await session.close()
					} catch {
						closeFailed = true
					}
				}
			}
			return closeFailed ? failure('network', true, 'Trenitalia konnte die Sitzung nicht schlie\u00dfen.') : result
		},
	}
}
