import type { SellerStationIdentity } from './seller-match.js'
import type {
	SellerProviderBlocker, SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'
import { exactConnection, type ExactConnection } from './seller-pkp-connection.js'
import { quoteFrom } from './seller-pkp-fare.js'
import { requestJson } from './seller-pkp-http.js'
import { blocksRequest, bookingLink, type StationResolver } from './seller-pkp-request.js'
import {
	PKP_SELLER_ID, PKP_SELLER_NAME, incompleteResponse, integer, invalidResponse, noQuotes, objectValue,
} from './seller-pkp-values.js'

export { PKP_SELLER_ID } from './seller-pkp-values.js'

const API_BASE = 'https://api-gateway.intercity.pl/server/public/endpoint/'
const JOURNEYS_ENDPOINT = `${API_BASE}Pociagi`
const PRICES_ENDPOINT = `${API_BASE}Sprzedaz`
const CLIENT_VERSION = '1.6.4_desktop'
const DEVICE_NUMBER = 956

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

type Step<T> = { ok: true, value: T } | { ok: false, result: SellerQuoteResult }

const stop = <T>(result: SellerQuoteResult): Step<T> => ({ ok: false, result })

interface PkpRoute {
	origin: PkpStationRecord
	destination: PkpStationRecord
	href: string
}

const routeFor = (request: SellerQuoteRequest, resolve: StationResolver): PkpRoute | null => {
	const origin = resolve(request.origin)
	const destination = resolve(request.destination)
	if (!origin || !destination) {
		return null
	}
	const href = bookingLink(request, origin, destination)
	return href ? { origin, destination, href } : null
}

/** The one PKP connection that reproduces the request, a valid empty result, or a failure. */
const findConnection = async (
	request: SellerQuoteRequest,
	route: PkpRoute,
	options: PkpSellerProviderOptions,
): Promise<Step<ExactConnection>> => {
	const journeys = await requestJson(
		options.transport, JOURNEYS_ENDPOINT, journeysBody(request, route.origin, route.destination, route.href),
	)
	if (!journeys.ok) {
		return stop({ kind: 'failure', failure: journeys.failure })
	}
	const root = objectValue(journeys.data)
	if (!root || !Array.isArray(root.polaczenia) || !Array.isArray(root.bledy)) {
		return stop(invalidResponse())
	}
	if (root.bledy.length > 0) {
		return stop(incompleteResponse())
	}
	const matches = root.polaczenia
		.map(value => exactConnection(value, request, options))
		.filter((value): value is ExactConnection => value !== null)
	if (matches.length > 1) {
		return stop(incompleteResponse())
	}
	const [match] = matches
	return match ? { ok: true, value: match } : stop(noQuotes())
}

const settledCache = (value: unknown): boolean => {
	const cacheState = integer(value)
	return cacheState === 0 || cacheState === 1
}

/** PKP's second-class price proposals for the connection, a valid empty result, or a failure. */
const secondClassPrices = async (
	connection: ExactConnection,
	href: string,
	transport: Transport,
): Promise<Step<unknown[]>> => {
	const prices = await requestJson(transport, PRICES_ENDPOINT, priceBody(connection, href))
	if (!prices.ok) {
		return stop({ kind: 'failure', failure: prices.failure })
	}
	const root = objectValue(prices.data)
	if (!root || !Array.isArray(root.ceny) || !Array.isArray(root.bledy)) {
		return stop(invalidResponse())
	}
	if (root.bledy.length > 0 || !settledCache(root.cache)) {
		return stop(incompleteResponse())
	}
	const secondClass = root.ceny.filter(value => integer(objectValue(value)?.klasa) === 2)
	return secondClass.length > 0 ? { ok: true, value: secondClass } : stop(noQuotes())
}

/** PKP Intercity's exact international through-ticket seller. */
export const createPkpSellerProvider = (options: PkpSellerProviderOptions): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		blocksRequest(request, options.resolveRequestStation)

	return {
		id: PKP_SELLER_ID,
		name: PKP_SELLER_NAME,
		blocks,

		async quotes (request): Promise<SellerQuoteResult> {
			const route = blocks(request) ? null : routeFor(request, options.resolveRequestStation)
			if (!route) {
				return noQuotes()
			}
			const connection = await findConnection(request, route, options)
			if (!connection.ok) {
				return connection.result
			}
			const prices = await secondClassPrices(connection.value, route.href, options.transport)
			if (!prices.ok) {
				return prices.result
			}
			const context = {
				request,
				connection: connection.value,
				href: route.href,
				now: (options.now ?? Date.now)(),
				resolveExactBooking: options.resolveExactBooking,
			}
			const quotes = (await Promise.all(prices.value.map(value => quoteFrom(value, context))))
				.filter(value => value !== null)
			return quotes.length > 0 ? { kind: 'success', quotes } : incompleteResponse()
		},
	}
}
