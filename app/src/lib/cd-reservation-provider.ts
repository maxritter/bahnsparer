import { RateLimitError, reservationProviderPool, type RequestPool } from './throttle.js'
import type {
	ReservationBooking, ReservationProvider, ReservationProviderQuote, ReservationRequest,
} from './reservation-providers.js'
import {
	CD_RESERVATION_CHECKOUT_ID, type CdReservationBookingResolver,
} from './cd-reservation-checkout.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	exactConnection, exactReservation, formBody, searchBody, supportedCdStationPair,
	type CdConnectionModel, type CdJourneyModel,
} from './cd-reservation-provider-parse.js'
import {
	assignedModel, parseComputedCents, parseSearchGuid, tokenFromHtml,
} from './cd-reservation-provider-responses.js'
import { sellerExplicitInstant } from './seller-request.js'
import type { Transport, TransportRequest } from './types.js'

// This adapter reproduces the public e-shop's read-only quote flow. It never
// calls basket, booking or payment operations. The HTML contract can change,
// so every parser is fail-closed and the UI marks the provider experimental.

const CD_ORIGIN = 'https://www.cd.cz'
export const CD_RESERVATION_URL = `${CD_ORIGIN}/en/spojeni-a-jizdenka/`
const CD_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'RJ', 'RJX'])

const JSON_ACCEPT = 'application/json, text/javascript, */*; q=0.01'
const XHR = 'XMLHttpRequest'

const jsonPost = (url: string, token: string, body: string): TransportRequest => ({
	url,
	method: 'POST',
	headers: {
		Accept: JSON_ACCEPT,
		'Content-Type': 'application/json; charset=UTF-8',
		'X-Requested-With': XHR,
		'X-RequestToken-CD': token,
	},
	body,
})

const htmlGet = (url: string): TransportRequest => ({ url, method: 'GET', headers: {}, body: null })

const unavailable = (): ReservationProviderQuote => ({ kind: 'unavailable' })

const isCdCategory = (category: string | null): boolean => category !== null && CD_CATEGORIES.has(category)

const isSingleSeat = (request: ReservationRequest): boolean => request.seats === 1

const supportsCdReservation = (request: ReservationRequest): boolean =>
	isSingleSeat(request) && isCdCategory(request.train.category) &&
	supportedCdStationPair(request.train.fromExtId, request.train.toExtId)

const isAutomatedFareBooking = (booking: ReservationBooking | null): booking is ReservationBooking =>
	booking !== null && booking.precision === 'fare' && booking.automation === 'same-origin-webview'

const isCdSeatState = (state: AutomatedSellerCheckoutState, request: ReservationRequest): boolean =>
	state.providerId === CD_RESERVATION_CHECKOUT_ID && Boolean(state.handoffToken) &&
	state.travelClass === (request.firstClass ? 'first' : 'second') && state.fareId === 'seat-reservation'

const stateMatchesRoute = (state: AutomatedSellerCheckoutState, request: ReservationRequest): boolean =>
	state.originId === request.train.fromExtId && state.destinationId === request.train.toExtId &&
	state.isoDay === request.train.departure.slice(0, 10)

const stateMatchesTrain = (state: AutomatedSellerCheckoutState, request: ReservationRequest): boolean => {
	const [leg] = state.legs
	if (state.legs.length !== 1 || !leg) {
		return false
	}
	return leg.departure === sellerExplicitInstant(request.train.departure) &&
		leg.arrival === sellerExplicitInstant(request.train.arrival) &&
		leg.trainNumber === request.train.number
}

/** The checkout link must carry exactly the quoted single-leg seat reservation. */
const bookingMatchesRequest = (
	booking: ReservationBooking | null,
	request: ReservationRequest,
): booking is ReservationBooking => {
	if (!isAutomatedFareBooking(booking)) {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.url)
	return state !== null && isCdSeatState(state, request) && stateMatchesRoute(state, request) &&
		stateMatchesTrain(state, request)
}

/** One serialized CD e-shop conversation; the anti-forgery token rotates with every page. */
interface CdSession {
	call: (request: TransportRequest) => Promise<string>
	token: string | null
}

const sessionToken = async (session: CdSession): Promise<string> => {
	if (!session.token) {
		const bootstrap = await session.call(htmlGet(CD_RESERVATION_URL))
		session.token = tokenFromHtml(bootstrap)
	}
	return session.token
}

const pageToken = (session: CdSession, html: string): string => {
	const token = tokenFromHtml(html)
	session.token = token
	return token
}

const searchGuid = async (session: CdSession, request: ReservationRequest): Promise<string> => {
	const token = await sessionToken(session)
	const search = await session.call(jsonPost(CD_RESERVATION_URL, token, searchBody(request)))
	return parseSearchGuid(search)
}

/** Select the one exact direct connection; false when the list does not contain it. */
const selectConnection = async (session: CdSession, guid: string, request: ReservationRequest): Promise<boolean> => {
	const listHtml = await session.call(htmlGet(`${CD_RESERVATION_URL}spojeni-tam/${guid}`))
	const token = pageToken(session, listHtml)
	const list = assignedModel<CdConnectionModel>(listHtml, /var\s+isBackNavigation\b/)
	const connection = exactConnection(list, request)
	const train = connection?.trains?.[0]
	if (!connection || !train || connection.id === undefined) {
		return false
	}
	await session.call({
		url: `${CD_RESERVATION_URL}selectconnection/`,
		method: 'POST',
		headers: {
			Accept: '*/*',
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			'X-Requested-With': XHR,
		},
		body: formBody([
			['__RequestVerificationToken', token],
			['model[guid]', guid],
			['model[pageType]', list.pageType ?? 0],
			['model[connID]', connection.id],
			['model[there]', true],
			['model[priceSelect]', false],
			['model[isBuyOnlyReservation]', true],
			['model[groupOrder]', false],
			['model[trainsLogos][0][trainNum]', train.trainNum],
			['model[trainsLogos][0][logos]', train.logos ?? 0],
		]),
	})
	return true
}

const reservedPriceCents = async (
	session: CdSession,
	guid: string,
	request: ReservationRequest,
): Promise<number | null> => {
	const journeyHtml = await session.call(htmlGet(`${CD_RESERVATION_URL}cesta/${guid}`))
	const token = pageToken(session, journeyHtml)
	const journey = assignedModel<CdJourneyModel>(journeyHtml, /mainForm\s*=\s*new\s+AddServices\.AddServicesForm/)
	const reservation = exactReservation(journey, request)
	if (!reservation) {
		return null
	}
	const computed = await session.call(jsonPost(`${CD_RESERVATION_URL}ServiceReservationComputePrice/`, token, JSON.stringify({
		guid,
		packages: false,
		reservation,
		bike: { id: 0, bikeServiceID: 0, bikeReservationID: 0 },
	})))
	return parseComputedCents(computed)
}

const quoteTransaction = async (
	session: CdSession,
	resolveExactBooking: CdReservationBookingResolver,
	request: ReservationRequest,
): Promise<ReservationProviderQuote> => {
	const guid = await searchGuid(session, request)
	if (!await selectConnection(session, guid, request)) {
		return unavailable()
	}
	const cents = await reservedPriceCents(session, guid, request)
	if (cents === null) {
		return unavailable()
	}
	const priceCzk = cents / 100
	const booking = await resolveExactBooking({ request, expectedPriceCzk: priceCzk })
	if (!bookingMatchesRequest(booking, request)) {
		return unavailable()
	}
	return {
		kind: 'available',
		price: { amount: priceCzk, currency: 'CZK' },
		booking,
	}
}

/** Create the first experimental adapter behind the reservation-provider boundary. */
export const createCdReservationProvider = ({
	transport, resolveExactBooking, pool = reservationProviderPool(),
}: {
	transport: Transport
	resolveExactBooking: CdReservationBookingResolver
	pool?: RequestPool
}): ReservationProvider => {
	let transactionTail = Promise.resolve()
	const session: CdSession = {
		token: null,
		call: async request => pool.run(async () => {
			const response = await transport(request)
			if (response.status === 429) {
				throw new RateLimitError(response.status)
			}
			if (response.status !== 200) {
				throw new Error(`\u010cD -> HTTP ${response.status}`)
			}
			return response.body
		}),
	}

	const serializedQuote = (request: ReservationRequest): Promise<ReservationProviderQuote> => {
		const result = transactionTail.then(async () => {
			try {
				return await quoteTransaction(session, resolveExactBooking, request)
			} catch (error) {
				session.token = null
				throw error
			}
		})
		transactionTail = result.then(() => undefined, () => undefined)
		return result
	}

	return {
		id: 'cd',
		name: '\u010cD',
		experimental: true,
		supports: supportsCdReservation,
		quote: serializedQuote,
	}
}
