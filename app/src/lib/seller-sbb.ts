import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerQuoteProvider,
	SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import { sellerItinerariesMatch, type SellerItinerary, type SellerStationIdentity } from './seller-match.js'
import type { Transport } from './types.js'

export const SBB_SELLER_ID = 'sbb'

const GRAPHQL_ENDPOINT = 'https://graphql.www.sbb.ch/'
const KEY_ENDPOINT = 'https://shop.sbb.ch/offers/assets/keys/api-keys.json'
const OFFERS_ENDPOINT = 'https://shop.sbb.ch/zvs/offers/ir/api/anonymous/ip/trip-offers'
const WEB_ORIGIN = 'https://www.sbb.ch'
const SHOP_ORIGIN = 'https://shop.sbb.ch'
const WEB_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

const TRIPS_QUERY = `
query Trips($input: TripInput!, $pagingCursor: String, $language: LanguageEnum!) {
  trips(tripInput: $input, pagingCursor: $pagingCursor, language: $language) {
    trips {
      id
      valid
      isBuyable
      legs {
        __typename
        ... on PTRideLeg {
          start { id name }
          end { id name }
          departure { time }
          arrival { time }
          serviceJourney {
            serviceProducts { name line number vehicleMode vehicleSubModeShortName }
          }
        }
      }
    }
  }
}`

const TRANSPORT_MODES = [
	'HIGH_SPEED_TRAIN', 'INTERCITY', 'INTERREGIO', 'REGIO', 'URBAN_TRAIN',
	'SPECIAL_TRAIN', 'SHIP', 'BUS', 'TRAMWAY', 'CABLEWAY_GONDOLA_CHAIRLIFT_FUNICULAR',
]

interface RawPlace {
	id?: string
	name?: string
}

interface RawServiceProduct {
	name?: string
	number?: string
	vehicleMode?: string
	vehicleSubModeShortName?: string
}

interface RawRideLeg {
	__typename?: string
	start?: RawPlace
	end?: RawPlace
	departure?: { time?: string }
	arrival?: { time?: string }
	serviceJourney?: { serviceProducts?: RawServiceProduct[] }
}

interface RawTrip {
	id?: string
	valid?: boolean
	isBuyable?: boolean
	legs?: RawRideLeg[]
}

interface RawTripsResponse {
	data?: { trips?: { trips?: RawTrip[] } }
}

interface RawPrice {
	amount?: number
	currencyCode?: string
}

interface RawCondition {
	condition?: string
}

interface RawFareProduct {
	code?: string
	description?: string
	provider?: string
	trainBound?: boolean
	conditions?: RawCondition[]
}

interface RawAdmission {
	products?: RawFareProduct[]
	includedAccommodations?: unknown[]
}

interface RawAccommodation {
	classification?: string
}

interface RawOffer {
	id?: string
	travelClass?: string
	flexibility?: string
	totalPrice?: RawPrice
	admissions?: RawAdmission[]
	accommodations?: RawAccommodation[]
}

interface RawTravelOffer {
	tripId?: string
	offers?: RawOffer[]
}

interface RawOffersResponse {
	travelOffers?: RawTravelOffer[]
}

export interface SbbStationRecord {
	id: string
	name: string
}

export interface SbbExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

export interface SbbExactBookingContext {
	request: SellerQuoteRequest
	tripId: string
	offerId: string
	fareName: string
	flexibility: string
	total: { amount: number, currency: string }
}

export type SbbExactBookingResolver = (
	context: SbbExactBookingContext,
) => Promise<SbbExactBookingLink | null>

export interface SbbRequestSigner {
	randomId (): string
	dynamicKey (requestId: string, serverOffsetMs?: number): Promise<string>
}

export interface SbbSellerProviderOptions {
	transport: Transport
	/** Resolve a requested canonical station to SBB's current place id. */
	resolveRequestStation (station: SellerStationIdentity): SbbStationRecord | null
	/** Add explicit cross-system aliases to every station returned by SBB. */
	resolveReturnedStation (id: string, name: string): SellerStationIdentity | null
	signer: SbbRequestSigner
	resolveExactBooking: SbbExactBookingResolver
}

const base64 = (bytes: Uint8Array): string => {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
	let result = ''
	for (let index = 0; index < bytes.length; index += 3) {
		const first = bytes[index] ?? 0
		const second = bytes[index + 1]
		const third = bytes[index + 2]
		const block = (first << 16) | ((second ?? 0) << 8) | (third ?? 0)
		result += alphabet[(block >> 18) & 63]
		result += alphabet[(block >> 12) & 63]
		result += second === undefined ? '=' : alphabet[(block >> 6) & 63]
		result += third === undefined ? '=' : alphabet[block & 63]
	}
	return result
}

const uuidFrom = (bytes: Uint8Array): string => {
	const copy = new Uint8Array(bytes)
	copy[6] = ((copy[6] ?? 0) & 0x0f) | 0x40
	copy[8] = ((copy[8] ?? 0) & 0x3f) | 0x80
	const hex = [...copy].map(value => value.toString(16).padStart(2, '0')).join('')
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
		`${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The signing algorithm shipped by SBB's public anonymous webshop client. */
export const createWebCryptoSbbSigner = (webCrypto: Crypto = crypto): SbbRequestSigner => ({
	randomId: () => uuidFrom(webCrypto.getRandomValues(new Uint8Array(16))),
	async dynamicKey (requestId, serverOffsetMs = 0) {
		const keyBytes = new TextEncoder().encode(requestId.replace(/-/g, ''))
		if (keyBytes.length !== 32) throw new Error('SBB request id must encode a 256-bit key')
		const key = await webCrypto.subtle.importKey(
			'raw', keyBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
		)
		const iv = webCrypto.getRandomValues(new Uint8Array(12))
		const plaintext = new TextEncoder().encode(String(Date.now() + serverOffsetMs))
		const encrypted = await webCrypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, tagLength: 128 }, key, plaintext,
		)
		const bytes = new Uint8Array(iv.length + encrypted.byteLength)
		bytes.set(iv)
		bytes.set(new Uint8Array(encrypted), iv.length)
		return base64(bytes)
	},
})

const parseJson = <T>(body: string): T | null => {
	try {
		return JSON.parse(body) as T
	} catch {
		return null
	}
}

const failure = (
	code: 'network' | 'rate-limited' | 'blocked' | 'invalid-response' | 'incomplete-response',
	retryable: boolean,
	message: string | null = null,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message } })

const responseFailure = (status: number): SellerQuoteResult => {
	if (status === 429) return failure('rate-limited', true)
	if (status === 401 || status === 403) return failure('blocked', false)
	if (status >= 500) return failure('network', true)
	return failure('invalid-response', false)
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined || (traveller.age >= 27 && traveller.age <= 64)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const representativeBirthDate = (request: SellerQuoteRequest): string => {
	const year = Number(request.isoDay.slice(0, 4))
	const age = request.travellers[0]?.age ?? 30
	return `${year - age}-01-01T00:00:00.000Z`
}

const requestDepartureTime = (request: SellerQuoteRequest): string | null => {
	const departure = request.itinerary.legs.find(leg => leg.mode === 'rail')?.departure
	if (!departure || departure.slice(0, 10) !== request.isoDay) return null
	const time = departure.slice(11, 16)
	return /^\d{2}:\d{2}$/.test(time) ? time : null
}

const returnedStation = (
	place: RawPlace | undefined,
	resolve: SbbSellerProviderOptions['resolveReturnedStation'],
): SellerStationIdentity | null => {
	if (!place?.id || !place.name) return null
	return resolve(place.id, place.name)
}

const itineraryFrom = (
	trip: RawTrip,
	resolve: SbbSellerProviderOptions['resolveReturnedStation'],
): SellerItinerary | null => {
	const legs = []
	for (const leg of trip.legs ?? []) {
		if (leg.__typename !== 'PTRideLeg') continue
		const products = leg.serviceJourney?.serviceProducts ?? []
		const product = products.find(candidate => candidate.vehicleMode === 'TRAIN')
		if (!product || products.some(candidate => candidate.vehicleMode !== 'TRAIN')) return null
		const category = product.vehicleSubModeShortName?.trim()
		const number = product.number?.trim()
		if (!category || !number) return null
		legs.push({
			mode: 'rail' as const,
			origin: returnedStation(leg.start, resolve),
			destination: returnedStation(leg.end, resolve),
			departure: leg.departure?.time ?? null,
			arrival: leg.arrival?.time ?? null,
			trainCategory: category,
			trainNumber: number,
		})
	}
	return legs.length > 0 ? { legs } : null
}

const graphHeaders = (): Record<string, string> => ({
	Accept: 'application/graphql-response+json',
	'Content-Type': 'application/json',
	'Apollographql-Client-Name': 'undefined',
	'Apollographql-Client-Origin': WEB_ORIGIN,
	'Apollographql-Client-Version': '16.10.1',
	Origin: WEB_ORIGIN,
	Referer: `${WEB_ORIGIN}/`,
	'User-Agent': WEB_USER_AGENT,
})

const signedHeaders = async (
	apiKey: string,
	signer: SbbRequestSigner,
	processId: string,
	correlationId: string,
	contentType = false,
): Promise<Record<string, string>> => {
	const requestId = signer.randomId()
	return {
		Accept: 'application/json',
		'Channel-ID': '41',
		'Content-Language': 'en',
		'Kommlog-Sender-App': 'WebshopOffersWeb',
		'Process-ID': processId,
		'Request-ID': requestId,
		'Correlation-ID': correlationId,
		'X-API-Key': apiKey,
		'X-Dynamic-Key': await signer.dynamicKey(requestId),
		Origin: SHOP_ORIGIN,
		Referer: `${SHOP_ORIGIN}/offers/`,
		'User-Agent': WEB_USER_AGENT,
		...(contentType ? { 'Content-Type': 'application/json' } : {}),
	}
}

const termsFrom = (offer: RawOffer, product: RawFareProduct): SellerFareTerms => {
	const conditions = (product.conditions ?? []).map(item => item.condition ?? '').join(' ')
	const noChanges = /no exchange\s*\/\s*no refund/i.test(conditions)
	const noRefund = /no refund/i.test(conditions)
	const mentionsExchange = /exchange possible/i.test(conditions)
	const mentionsRefund = /refund possible/i.test(conditions)
	const cityTicket = /city-ticket/i.test(conditions)
	const selectedTrains = /restricted to the booked train|only valid on trains\/days selected/i.test(conditions)
	const flexibility = offer.flexibility
	return {
		trainBinding: selectedTrains || product.trainBound === true ? 'bound' :
			flexibility === 'FULL_FLEX' ? 'unbound' : 'unknown',
		validity: selectedTrains ? { kind: 'itinerary' } :
			flexibility === 'FULL_FLEX' ? { kind: 'day' } : { kind: 'unknown' },
		refund: noChanges || noRefund ? 'not-permitted' : mentionsRefund ?
			(flexibility === 'FULL_FLEX' ? 'permitted-free' : 'permitted-with-fee') : 'unknown',
		exchange: noChanges ? 'not-permitted' : mentionsExchange ?
			(flexibility === 'FULL_FLEX' ? 'permitted-free' : 'permitted-with-fee') : 'unknown',
		seatReservation: (offer.admissions ?? []).some(admission =>
			(admission.includedAccommodations?.length ?? 0) > 0)
			? 'included' : 'not-included',
		localTransit: cityTicket ? 'included' :
			(product.code === 'SSP' || product.code === 'SPP') ? 'not-included' : 'unknown',
	}
}

const exactBooking = (
	booking: SbbExactBookingLink | null,
	context: SbbExactBookingContext,
): booking is SbbExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const providerIdentifier = (station: SellerStationIdentity | null): string | null =>
		station?.identifiers.find(identifier => identifier.startsWith(`${SBB_SELLER_ID}:`))
			?.slice(`${SBB_SELLER_ID}:`.length) ?? null
	const railLegs = context.request.itinerary.legs.filter(leg => leg.mode === 'rail')
	return Boolean(state && state.providerId === SBB_SELLER_ID && state.handoffToken &&
		state.originId === providerIdentifier(context.request.origin) &&
		state.destinationId === providerIdentifier(context.request.destination) &&
		state.isoDay === context.request.isoDay && state.travelClass === context.request.travelClass &&
		state.fareId === context.offerId && state.legs.length === railLegs.length &&
		state.legs.every((leg, index) => {
			const expected = railLegs[index]
			return Boolean(expected && leg.originId === providerIdentifier(expected.origin) &&
				leg.destinationId === providerIdentifier(expected.destination) &&
				leg.departure === expected.departure && leg.arrival === expected.arrival &&
				leg.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, '') ===
					expected.trainCategory?.toLowerCase().replace(/[^a-z0-9]/g, '') &&
				leg.trainNumber === expected.trainNumber)
		}))
}

const quoteFrom = async (
	providerId: string,
	request: SellerQuoteRequest,
	tripId: string,
	itinerary: SellerItinerary,
	offer: RawOffer,
	resolveExactBooking: SbbExactBookingResolver,
): Promise<SellerFareQuote | null> => {
	const expectedClass = request.travelClass === 'first' ? 'FIRST' : 'SECOND'
	if (offer.travelClass !== expectedClass || !offer.id) return null
	const amount = offer.totalPrice?.amount
	const currency = offer.totalPrice?.currencyCode
	if (!Number.isInteger(amount) || (amount ?? -1) < 0 || !currency) return null
	const products = (offer.admissions ?? []).flatMap(admission => admission.products ?? [])
	const product = products[0]
	if (products.length !== 1 || !product) return null
	const { provider, description } = product
	if (!provider || !description) return null
	const mandatoryAccommodation = (offer.accommodations ?? []).some(accommodation =>
		accommodation.classification !== undefined && accommodation.classification !== 'OPTIONAL')
	const context: SbbExactBookingContext = {
		request,
		tripId,
		offerId: offer.id,
		fareName: description,
		flexibility: offer.flexibility ?? '',
		total: { amount: Number(((amount as number) / 100).toFixed(2)), currency },
	}
	let booking: SbbExactBookingLink | null
	try { booking = await resolveExactBooking(context) } catch { booking = null }
	if (!exactBooking(booking, context)) return null
	return {
		id: offer.id,
		providerId,
		seller: { id: SBB_SELLER_ID, name: 'SBB' },
		operators: [{ id: provider, name: provider === 'DBA' ? 'DB Fernverkehr' : provider }],
		fareName: description,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary,
		total: { amount: Number(((amount as number) / 100).toFixed(2)), currency },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: 'included',
			requiredAddOns: mandatoryAccommodation ? 'excluded' : 'none',
		},
		terms: termsFrom(offer, product),
		discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applicable' },
		booking: { href: booking.href, precision: 'fare' },
	}
}

/** SBB's exact-trip, anonymous international ticket seller. */
export const createSbbSellerProvider = (options: SbbSellerProviderOptions): SellerQuoteProvider => {
	let cachedApiKey: string | null = null

	const loadApiKey = async (): Promise<string | null> => {
		if (cachedApiKey !== null) return cachedApiKey
		const response = await options.transport({
			url: KEY_ENDPOINT,
			method: 'GET',
			headers: { Accept: 'application/json', Referer: `${SHOP_ORIGIN}/offers/`, 'User-Agent': WEB_USER_AGENT },
			body: null,
		})
		if (response.status !== 200) return null
		const parsed = parseJson<{ webshopOffersApiKey?: string }>(response.body)
		if (!parsed?.webshopOffersApiKey || parsed.webshopOffersApiKey.length !== 32) return null
		cachedApiKey = parsed.webshopOffersApiKey
		return cachedApiKey
	}

	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null => {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) return { code: 'day', reason: null }
		if (!options.resolveRequestStation(request.origin) || !options.resolveRequestStation(request.destination)) {
			return { code: 'route', reason: null }
		}
		if (!oneSupportedAdult(request)) return { code: 'party', reason: null }
		if (request.bikeCarriage) return { code: 'add-on', reason: null }
		if (requestDepartureTime(request) === null) return { code: 'itinerary', reason: null }
		return null
	}

	return {
		id: SBB_SELLER_ID,
		name: 'SBB',
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			if (blocks(request)) return { kind: 'success', quotes: [] }
			const from = options.resolveRequestStation(request.origin)
			const to = options.resolveRequestStation(request.destination)
			if (!from || !to) return { kind: 'success', quotes: [] }
			try {
				const tripResponse = await options.transport({
					url: GRAPHQL_ENDPOINT,
					method: 'POST',
					headers: graphHeaders(),
					body: JSON.stringify({
						query: TRIPS_QUERY,
						variables: {
							input: {
								places: [{ type: 'ID', value: from.id }, { type: 'ID', value: to.id }],
								time: {
									date: request.isoDay,
									time: requestDepartureTime(request) as string,
									type: 'DEPARTURE',
								},
								includeEconomic: false,
								directConnection: false,
								includeAccessibility: 'NONE',
								includeNoticeAttributes: [],
								includeTransportModes: TRANSPORT_MODES,
								includeUnsharp: false,
								occupancy: 'ALL',
								walkSpeed: 100,
							},
							language: 'EN',
						},
					}),
				})
				if (tripResponse.status !== 200) return responseFailure(tripResponse.status)
				const parsedTrips = parseJson<RawTripsResponse>(tripResponse.body)
				if (!parsedTrips) return failure('invalid-response', false)
				const found = (parsedTrips.data?.trips?.trips ?? [])
					.filter(trip => trip.valid !== false && trip.isBuyable !== false && trip.id)
					.map(trip => ({ trip, itinerary: itineraryFrom(trip, options.resolveReturnedStation) }))
					.find(candidate => candidate.itinerary !== null &&
						sellerItinerariesMatch(candidate.itinerary, request.itinerary))
				if (!found?.trip.id || !found.itinerary) return { kind: 'success', quotes: [] }
				const itinerary = found.itinerary

				const apiKey = await loadApiKey()
				if (!apiKey) return failure('incomplete-response', true)
				const processId = options.signer.randomId()
				const correlationId = options.signer.randomId()
				const travelerId = options.signer.randomId()
				const offerResponse = await options.transport({
					url: OFFERS_ENDPOINT,
					method: 'POST',
					headers: await signedHeaders(apiKey, options.signer, processId, correlationId, true),
					body: JSON.stringify({
						travelers: [{
							id: travelerId,
							dateOfBirth: representativeBirthDate(request),
							reduction: { reductionCardCodes: [] },
						}],
						trips: [{ tripDirection: 'OUTWARD', tripId: found.trip.id }],
						includeAlternativeTrips: true,
					}),
				})
				if (offerResponse.status !== 200) return responseFailure(offerResponse.status)
				const parsedOffers = parseJson<RawOffersResponse>(offerResponse.body)
				if (!parsedOffers) return failure('invalid-response', false)
				const travelOffer = (parsedOffers.travelOffers ?? []).find(item => item.tripId === found.trip.id)
				if (!travelOffer) return { kind: 'success', quotes: [] }
				const quotes: SellerFareQuote[] = []
				for (const offer of travelOffer.offers ?? []) {
					const quote = await quoteFrom(
						SBB_SELLER_ID, request, found.trip.id as string, itinerary, offer,
						options.resolveExactBooking,
					)
					if (quote) quotes.push(quote)
				}
				return { kind: 'success', quotes }
			} catch (error) {
				return failure('network', true, error instanceof Error ? error.message : null)
			}
		},
	}
}
