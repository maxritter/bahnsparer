import { sellerItinerariesMatch, sellerStationsMatch, type SellerItinerary, type SellerStationIdentity } from './seller-match.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'

export const PKP_SELLER_ID = 'pkp'

const API_BASE = 'https://api-gateway.intercity.pl/server/public/endpoint/'
const JOURNEYS_ENDPOINT = `${API_BASE}Pociagi`
const PRICES_ENDPOINT = `${API_BASE}Sprzedaz`
const BOOKING_ENDPOINT = 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe'
const CLIENT_VERSION = '1.6.4_desktop'
const DEVICE_NUMBER = 956
const SUPER_PROMO_CODE = '30005'
const SUPER_PROMO_NAME = 'Super Promo International'
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

/** One PKP request station with the UIC code accepted by e-IC. */
export interface PkpStationRecord {
	uicCode: number
	name: string
}

/** Dependencies for PKP's anonymous international seller API. */
export interface PkpSellerProviderOptions {
	transport: Transport
	resolveRequestStation (station: SellerStationIdentity): PkpStationRecord | null
	resolveReturnedStation (stationCode: number): SellerStationIdentity | null
	/**
	 * Take the journey's two ends from the request rather than from PKP's answer.
	 *
	 * PKP names Polish stops in its own numbering - Warszawa Centralna comes back
	 * as 242 - and publishes no dictionary for it, so a journey that ends in
	 * Poland cannot be read back station by station. PKP's own search may still
	 * offer it, because the request named both ends itself. Comparing a journey
	 * DB planned may not: there the answer has to be checked against stations
	 * somebody else chose, and an unnamed end is a different journey.
	 */
	trustRequestedEndpoints?: boolean
	/** Restore the exact short-lived proposal in PKP's controlled same-origin checkout. */
	resolveExactBooking?: PkpExactBookingResolver
	/** Current epoch time; injectable because PKP proposals expire within minutes. */
	now?: () => number
}

/** One exact fare handoff proven by PKP's anonymous quote and official webshop. */
export interface PkpExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

export interface PkpExactBookingSegment {
	trainNumber: number
	trainCategory: string
	departureLocal: string
	arrivalLocal: string
	originUic: number
	destinationUic: number
}

/** Short-lived evidence required to select the same PKP proposal in the official shop. */
export interface PkpExactBookingContext {
	request: SellerQuoteRequest
	entryUrl: string
	connectionKey: string
	proposalId: string
	proposalExpiresAt: number
	fareName: string
	total: { amount: number, currency: 'PLN' }
	travelClass: 2
	placeType: 1
	segments: readonly PkpExactBookingSegment[]
}

export type PkpExactBookingResolver = (
	context: PkpExactBookingContext,
) => Promise<PkpExactBookingLink | null>

interface JsonSuccess {
	ok: true
	data: unknown
}

interface JsonFailure {
	ok: false
	failure: SellerProviderFailure
}

type JsonResult = JsonSuccess | JsonFailure

interface ExactSegment {
	trainNumber: number
	trainCategory: string
	departureLocal: string
	arrivalLocal: string
	originUic: number
	destinationUic: number
	remarks: readonly string[]
}

interface ExactConnection {
	itinerary: SellerItinerary
	segments: readonly ExactSegment[]
	connectionKey: string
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
	message: string | null = null,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message } })

const looksLikeChallenge = (body: string): boolean =>
	/captcha|akamai|access denied|verify you are human|sensor_data/i.test(body)

const responseFailure = (status: number, body: string): SellerQuoteResult => {
	if (status === 429) return failure('rate-limited', true)
	if ((status === 401 || status === 403) && looksLikeChallenge(body)) {
		return failure('challenge', false)
	}
	if (status === 401 || status === 403) return failure('blocked', false)
	if (status >= 500) return failure('network', true)
	return failure('invalid-response', false)
}

const requestJson = async (
	transport: Transport,
	endpoint: string,
	body: Record<string, unknown>,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: endpoint,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/plain, */*',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
	} catch {
		return { ok: false, failure: { code: 'network', retryable: true, message: null } }
	}
	if (response.status !== 200) {
		const classified = responseFailure(response.status, response.body)
		return classified.kind === 'failure'
			? { ok: false, failure: classified.failure }
			: { ok: false, failure: { code: 'invalid-response', retryable: false, message: null } }
	}
	let data: unknown
	try {
		data = JSON.parse(response.body) as unknown
	} catch {
		return {
			ok: false,
			failure: {
				code: looksLikeChallenge(response.body) ? 'challenge' : 'invalid-response',
				retryable: false,
				message: null,
			},
		}
	}
	return { ok: true, data }
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) return false
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined || (Number.isInteger(traveller.age) && traveller.age >= 27 && traveller.age <= 64)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const requestLegsAreComplete = (
	request: SellerQuoteRequest,
	resolve: PkpSellerProviderOptions['resolveRequestStation'],
): boolean => {
	if (request.itinerary.legs.length === 0 || request.itinerary.legs.some(leg => leg.mode !== 'rail')) return false
	const first = request.itinerary.legs[0]
	const last = request.itinerary.legs[request.itinerary.legs.length - 1]
	if (!first || !last || !sellerStationsMatch(first.origin, request.origin) ||
		!sellerStationsMatch(last.destination, request.destination)) return false
	return request.itinerary.legs.every(leg =>
		leg.origin !== null && leg.destination !== null &&
		resolve(leg.origin) !== null && resolve(leg.destination) !== null &&
		leg.departure !== null && ISO_INSTANT.test(leg.departure) &&
		leg.arrival !== null && ISO_INSTANT.test(leg.arrival) &&
		stringValue(leg.trainCategory) !== null && stringValue(leg.trainNumber) !== null)
}

const blocksRequest = (
	request: SellerQuoteRequest,
	resolve: PkpSellerProviderOptions['resolveRequestStation'],
): SellerProviderBlocker | null => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) return { code: 'day', reason: null }
	if (request.travelClass !== 'second') return { code: 'travel-class', reason: null }
	if (!oneSupportedAdult(request)) return { code: 'party', reason: null }
	if (request.bikeCarriage) return { code: 'add-on', reason: null }
	if (!resolve(request.origin) || !resolve(request.destination)) return { code: 'route', reason: null }
	if (!requestLegsAreComplete(request, resolve)) return { code: 'itinerary', reason: null }
	const departure = request.itinerary.legs[0]?.departure
	if (!departure || departure.slice(0, 10) !== request.isoDay) return { code: 'day', reason: null }
	return null
}

const bookingLink = (
	request: SellerQuoteRequest,
	origin: PkpStationRecord,
	destination: PkpStationRecord,
): string | null => {
	const departure = request.itinerary.legs[0]?.departure
	if (!departure || !ISO_INSTANT.test(departure)) return null
	const time = departure.slice(11, 16)
	if (!/^\d{2}:\d{2}$/.test(time)) return null
	return `${BOOKING_ENDPOINT}?dwyj=${encodeURIComponent(request.isoDay)}` +
		`&swyj=${origin.uicCode}&sprzy=${destination.uicCode}` +
		`&time=${encodeURIComponent(time)}&przy=0&sprzez=` +
		'&ticket100=1010&ticket50=&polbez=0'
}

const offsetMinutes = (reference: string): number | null => {
	const match = reference.match(/(Z|([+-])(\d{2}):(\d{2}))$/)
	if (!match) return null
	if (match[1] === 'Z') return 0
	if (!match[2] || !match[3] || !match[4]) return null
	const value = Number(match[3]) * 60 + Number(match[4])
	return match[2] === '+' ? value : -value
}

const returnedInstant = (value: unknown, reference: string | null): string | null => {
	const raw = stringValue(value)
	if (!raw || !reference || !ISO_INSTANT.test(reference)) return null
	const match = raw.match(LOCAL_DATE_TIME)
	const offset = offsetMinutes(reference)
	if (!match || offset === null) return null
	const milliseconds = Date.UTC(
		Number(match[1]), Number(match[2]) - 1, Number(match[3]),
		Number(match[4]), Number(match[5]), Number(match[6]),
	) - offset * 60_000
	if (!Number.isSafeInteger(milliseconds)) return null
	const parsed = new Date(milliseconds)
	return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

const stringArray = (value: unknown): string[] | null => {
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return null
	return value as string[]
}

const exactConnection = (
	value: unknown,
	request: SellerQuoteRequest,
	options: PkpSellerProviderOptions,
): ExactConnection | null => {
	const raw = objectValue(value)
	if (!raw || !Array.isArray(raw.pociagi) || raw.pociagi.length !== request.itinerary.legs.length) return null
	const itineraryLegs: SellerItinerary['legs'][number][] = []
	const segments: ExactSegment[] = []
	const keySegments: string[] = []
	for (let index = 0; index < raw.pociagi.length; index += 1) {
		const leg = objectValue(raw.pociagi[index])
		const requested = request.itinerary.legs[index]
		if (!leg || !requested || !requested.origin || !requested.destination) return null
		const originCode = integer(leg.stacjaWyjazdu)
		const destinationCode = integer(leg.stacjaPrzyjazdu)
		const trainNumber = integer(leg.nrPociagu)
		const category = stringValue(leg.kategoriaPociagu)
		const departureLocal = stringValue(leg.dataWyjazdu)
		const arrivalLocal = stringValue(leg.dataPrzyjazdu)
		const departure = returnedInstant(leg.dataWyjazdu, requested.departure)
		const arrival = returnedInstant(leg.dataPrzyjazdu, requested.arrival)
		const remarks = stringArray(leg.uwagi)
		const requestOrigin = options.resolveRequestStation(requested.origin)
		const requestDestination = options.resolveRequestStation(requested.destination)
		if (originCode === null || destinationCode === null || trainNumber === null ||
			!category || !departureLocal || !arrivalLocal || !departure || !arrival || !remarks ||
			!requestOrigin || !requestDestination) return null
		// Comparing a journey somebody else planned means every station has to be
		// named back; only PKP's own discovery may take its ends on trust, and it
		// says so through `trustRequestedEndpoints`.
		const trusted = options.trustRequestedEndpoints === true
		const origin = trusted && index === 0
			? requested.origin
			: options.resolveReturnedStation(originCode)
		const destination = trusted && index === raw.pociagi.length - 1
			? requested.destination
			: options.resolveReturnedStation(destinationCode)
		if (!origin || !destination) return null
		itineraryLegs.push({
			mode: 'rail', origin, destination, departure, arrival,
			trainCategory: category, trainNumber: String(trainNumber),
		})
		segments.push({
			trainNumber,
			trainCategory: category,
			departureLocal,
			arrivalLocal,
			originUic: requestOrigin.uicCode,
			destinationUic: requestDestination.uicCode,
			remarks,
		})
		keySegments.push(`${trainNumber}_${originCode}`)
	}
	const itinerary = { legs: itineraryLegs }
	const departureLocal = stringValue(raw.dataWyjazdu)
	const arrivalLocal = stringValue(raw.dataPrzyjazdu)
	const connectionId = integer(raw.idPolaczenia)
	if (!departureLocal || !arrivalLocal || connectionId === null) return null
	const connectionKey = `${departureLocal}_${arrivalLocal}_${connectionId}_${keySegments.join('|')}`
	return sellerItinerariesMatch(itinerary, request.itinerary)
		? { itinerary, segments, connectionKey }
		: null
}

const lastSunday = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

const warsawOffsetMinutes = (
	year: number,
	month: number,
	day: number,
	hour: number,
): number => {
	if (month < 3 || month > 10) return 60
	if (month > 3 && month < 10) return 120
	if (month === 3) {
		const transition = lastSunday(year, 2)
		return day > transition || (day === transition && hour >= 2) ? 120 : 60
	}
	const transition = lastSunday(year, 9)
	return day < transition || (day === transition && hour < 3) ? 120 : 60
}

const proposalExpiryMs = (value: unknown): number | null => {
	const expiry = stringValue(value)
	const match = expiry?.match(LOCAL_DATE_TIME)
	if (!match) return null
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	const hour = Number(match[4])
	const offset = warsawOffsetMinutes(year, month, day, hour)
	const milliseconds = Date.UTC(year, month - 1, day, hour, Number(match[5]), Number(match[6])) -
		offset * 60_000
	return Number.isSafeInteger(milliseconds) ? milliseconds : null
}

const explicitNoRefund = (value: unknown): boolean => {
	const text = stringValue(value)
	return text !== null && /zwrot biletu i rezerwacji niemo\u017cliw/i.test(text)
}

const superPromoName = (raw: Record<string, unknown>): string | null => {
	const codes = stringArray(raw.kodyOfert)
	if (!codes || codes.length !== 1 || codes[0] !== SUPER_PROMO_CODE || !Array.isArray(raw.opisyOfert)) return null
	if (raw.opisyOfert.length !== 1) return null
	const description = objectValue(raw.opisyOfert[0])
	return description?.kodOferty === SUPER_PROMO_CODE && description?.nazwaOferty === SUPER_PROMO_NAME
		? SUPER_PROMO_NAME
		: null
}

const completePassengerTotal = (raw: Record<string, unknown>, total: number): boolean => {
	if (!Array.isArray(raw.podrozni) || raw.podrozni.length !== 1) return false
	const passenger = objectValue(raw.podrozni[0])
	const ticket = integer(passenger?.cenaBilet)
	const reservation = integer(passenger?.cenaRezerwacja)
	const purchaseCode = integer(passenger?.kodZakupowyZnizki)
	return ticket !== null && ticket >= 0 && reservation !== null && reservation >= 0 &&
		purchaseCode !== null && purchaseCode > 0 && purchaseCode < 10_000 &&
		ticket + reservation === total
}

const SUPER_PROMO_TERMS: SellerFareTerms = {
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'included',
	localTransit: 'not-included',
}

const providerIdentifier = (station: SellerStationIdentity | null): string | null =>
	station?.identifiers.find(identifier => identifier.startsWith(`${PKP_SELLER_ID}:`))
		?.slice(`${PKP_SELLER_ID}:`.length) ?? null

const exactBooking = (
	booking: PkpExactBookingLink | null,
	context: PkpExactBookingContext,
): booking is PkpExactBookingLink => {
	if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview') return false
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const railLegs = context.request.itinerary.legs.filter(leg => leg.mode === 'rail')
	return Boolean(state && state.providerId === PKP_SELLER_ID && state.handoffToken &&
		state.originId === providerIdentifier(context.request.origin) &&
		state.destinationId === providerIdentifier(context.request.destination) &&
		state.isoDay === context.request.isoDay && state.travelClass === context.request.travelClass &&
		state.fareId === context.proposalId && state.fareName === context.fareName &&
		state.legs.length === railLegs.length && state.legs.every((leg, index) => {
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
	value: unknown,
	request: SellerQuoteRequest,
	connection: ExactConnection,
	href: string,
	now: number,
	resolveExactBooking?: PkpExactBookingResolver,
): Promise<SellerFareQuote | null> => {
	const raw = objectValue(value)
	if (!raw || integer(raw.klasa) !== 2 || integer(raw.rodzajMiejscaKod) !== 1 ||
		booleanValue(raw.blad) !== false || integer(raw.komunikatKod) !== 0 || raw.komunikatTekst !== '' ||
		booleanValue(raw.czyPropozycjaZwrotna) !== false ||
		booleanValue(raw.czyPropozycjaWymienialna) !== false ||
		integer(raw.oferta) !== 4 || integer(raw.elastycznosc) !== 3 ||
		!explicitNoRefund(raw.zwrotInfo)) return null
	const amountGrosz = integer(raw.cena)
	const proposalId = stringValue(raw.kodPropozycji)
	const expiry = proposalExpiryMs(raw.dataWaznosciPropozycji)
	const fareName = superPromoName(raw)
	if (amountGrosz === null || amountGrosz <= 0 || !proposalId || expiry === null || expiry <= now ||
		!fareName || !completePassengerTotal(raw, amountGrosz)) return null
	if (!connection.segments.every(segment => segment.remarks.includes('RP'))) return null
	const total = { amount: Number((amountGrosz / 100).toFixed(2)), currency: 'PLN' as const }
	let booking: SellerFareQuote['booking'] = { href, precision: 'itinerary' }
	if (resolveExactBooking) {
		const context: PkpExactBookingContext = {
			request,
			entryUrl: href,
			connectionKey: connection.connectionKey,
			proposalId,
			proposalExpiresAt: expiry,
			fareName,
			total,
			travelClass: 2,
			placeType: 1,
			segments: connection.segments.map(segment => ({
				trainNumber: segment.trainNumber,
				trainCategory: segment.trainCategory,
				departureLocal: segment.departureLocal,
				arrivalLocal: segment.arrivalLocal,
				originUic: segment.originUic,
				destinationUic: segment.destinationUic,
			})),
		}
		let resolved: PkpExactBookingLink | null
		try { resolved = await resolveExactBooking(context) } catch { resolved = null }
		if (exactBooking(resolved, context)) booking = { href: resolved.href, precision: 'fare' }
	}
	return {
		id: `${PKP_SELLER_ID}-${proposalId}`,
		providerId: PKP_SELLER_ID,
		seller: { id: PKP_SELLER_ID, name: 'PKP Intercity' },
		operators: [{ id: 'pkp-intercity', name: 'PKP Intercity' }],
		fareName,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: connection.itinerary,
		total,
		completeness: {
			partyTotal: 'complete', itinerary: 'complete',
			requiredFees: 'included', requiredAddOns: 'included',
		},
		terms: SUPER_PROMO_TERMS,
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
		booking,
	}
}

const journeysBody = (
	request: SellerQuoteRequest,
	origin: PkpStationRecord,
	destination: PkpStationRecord,
	href: string,
): Record<string, unknown> => ({
	metoda: 'wyszukajPolaczenia',
	wersja: CLIENT_VERSION,
	url: href,
	dataWyjazdu: `${request.isoDay} 00:00:00`,
	dataPrzyjazdu: `${request.isoDay} 23:59:59`,
	stacjaWyjazdu: origin.uicCode,
	stacjaPrzyjazdu: destination.uicCode,
	czasNaPrzesiadkeMin: 5,
	stacjePrzez: [],
	polaczeniaBezposrednie: 0,
	polaczeniaNajszybsze: 0,
	liczbaPolaczen: 0,
	kategoriePociagow: [],
	kodyPrzewoznikow: [],
	rodzajeMiejsc: [],
	typyMiejsc: [],
	czasNaPrzesiadkeMax: 1440,
	braille: 0,
	liczbaPrzesiadekMax: Math.max(2, request.itinerary.legs.length - 1),
	atrybutyHandlowe: [],
	urzadzenieNr: DEVICE_NUMBER,
})

const priceBody = (connection: ExactConnection, href: string): Record<string, unknown> => ({
	odcinki: connection.segments.map(segment => ({
		pociagNr: segment.trainNumber,
		wyjazdData: segment.departureLocal,
		stacjaOdKod: segment.originUic,
		stacjaDoKod: segment.destinationUic,
	})),
	podrozni: [{
		dataUrodzenia: null,
		podrozZOpiekunem: 0,
		typOpiekuna: 0,
		typBiletuOpiekuna: 0,
		wspolneMiejsce: 0,
	}],
	jezyk: 'EN',
	ofertaKod: 1,
	biletTyp: 4,
	powrot: false,
	metoda: 'sprawdzCene',
	wersja: CLIENT_VERSION,
	url: href,
	urzadzenieNr: DEVICE_NUMBER,
})

/** PKP Intercity's exact international through-ticket seller. */
export const createPkpSellerProvider = (options: PkpSellerProviderOptions): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		blocksRequest(request, options.resolveRequestStation)

	return {
		id: PKP_SELLER_ID,
		name: 'PKP Intercity',
		blocks,

		async quotes (request): Promise<SellerQuoteResult> {
			if (blocks(request)) return { kind: 'success', quotes: [] }
			const origin = options.resolveRequestStation(request.origin)
			const destination = options.resolveRequestStation(request.destination)
			if (!origin || !destination) return { kind: 'success', quotes: [] }
			const href = bookingLink(request, origin, destination)
			if (!href) return { kind: 'success', quotes: [] }

			const journeys = await requestJson(
				options.transport, JOURNEYS_ENDPOINT, journeysBody(request, origin, destination, href),
			)
			if (!journeys.ok) return { kind: 'failure', failure: journeys.failure }
			const journeyRoot = objectValue(journeys.data)
			if (!journeyRoot || !Array.isArray(journeyRoot.polaczenia) || !Array.isArray(journeyRoot.bledy)) {
				return failure('invalid-response', false)
			}
			if (journeyRoot.bledy.length > 0) return failure('incomplete-response', false)
			const matches = journeyRoot.polaczenia
				.map(value => exactConnection(value, request, options))
				.filter((value): value is ExactConnection => value !== null)
			if (matches.length === 0) return { kind: 'success', quotes: [] }
			if (matches.length !== 1) return failure('incomplete-response', false)

			const prices = await requestJson(options.transport, PRICES_ENDPOINT, priceBody(matches[0], href))
			if (!prices.ok) return { kind: 'failure', failure: prices.failure }
			const priceRoot = objectValue(prices.data)
			if (!priceRoot || !Array.isArray(priceRoot.ceny) || !Array.isArray(priceRoot.bledy)) {
				return failure('invalid-response', false)
			}
			const cacheState = integer(priceRoot.cache)
			if (priceRoot.bledy.length > 0 || (cacheState !== 0 && cacheState !== 1)) {
				return failure('incomplete-response', false)
			}
			if (priceRoot.ceny.length === 0) return { kind: 'success', quotes: [] }
			const secondClass = priceRoot.ceny.filter(value => integer(objectValue(value)?.klasa) === 2)
			if (secondClass.length === 0) return { kind: 'success', quotes: [] }
			const now = (options.now ?? Date.now)()
			const quotes = (await Promise.all(secondClass.map(value => quoteFrom(
				value, request, matches[0], href, now, options.resolveExactBooking,
			)))).filter((value): value is SellerFareQuote => value !== null)
			return quotes.length > 0 ? { kind: 'success', quotes } : failure('incomplete-response', false)
		},
	}
}
