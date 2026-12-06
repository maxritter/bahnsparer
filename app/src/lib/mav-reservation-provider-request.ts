// Turning one reservation request into MAV's public offer request, and
// classifying MAV's answer before anything reads it.

import type {
	MavReservationStation, MavReservationStationInput, MavReservationStationResolver,
} from './mav-reservation-provider.js'
import { invalidResponse, MavReservationProviderError } from './mav-reservation-provider-error.js'
import { normalizedTrainCategory, shiftedWallInstant, wallInstant } from './mav-reservation-provider-values.js'
import type { ReservationRequest } from './reservation-providers.js'
import { RateLimitError, type RequestPool } from './throttle.js'
import type { Transport, TransportResponse } from './types.js'

export const MAV_RESERVATION_OFFER_ENDPOINT =
	'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest'

const MAV_WEB_ORIGIN = 'https://jegy.mav.hu'
const MAV_REFERER = `${MAV_WEB_ORIGIN}/`
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const STATION_CODE = /^\d{9}$/
const HUNGARIAN_STATION_PREFIX = '0055'
const SUPPORTED_TRAIN_CATEGORIES = new Set(['ec', 'rj', 'rjx'])

export interface PreparedRequest {
	origin: MavReservationStation
	destination: MavReservationStation
	departure: string
	arrival: string
	returnDate: string
	trainCategory: string
	trainNumber: string
}

const stationRecord = (value: MavReservationStation | null): MavReservationStation | null =>
	value && STATION_CODE.test(value.code) && value.name.trim().length > 0
		? { code: value.code, name: value.name.trim() }
		: null

const safeResolveStation = (
	resolver: MavReservationStationResolver,
	station: MavReservationStationInput,
): MavReservationStation | null => {
	try {
		return stationRecord(resolver(station))
	} catch {
		return null
	}
}

const supportedCategory = (category: string | null | undefined): category is string =>
	!!category && SUPPORTED_TRAIN_CATEGORIES.has(normalizedTrainCategory(category))

/** Only one second-class seat on a running EC/RJ/RJX train is quoted. */
const supportedRequest = ({ firstClass, seats, train }: ReservationRequest): boolean =>
	!firstClass && seats === 1 && !train.cancelled

interface PreparedTimes { departure: string, arrival: string, returnDate: string }

const preparedTimes = (train: ReservationRequest['train']): PreparedTimes | null => {
	const departure = wallInstant(train.departure)
	const arrival = wallInstant(train.arrival)
	const returnDate = shiftedWallInstant(train.departure, 30)
	if (!departure || !arrival || !returnDate) {
		return null
	}
	return Date.parse(arrival) > Date.parse(departure) ? { departure, arrival, returnDate } : null
}

/** Two different stations, at least one of them in Hungary. */
const sellableStations = (origin: MavReservationStation, destination: MavReservationStation): boolean =>
	origin.code !== destination.code &&
	(origin.code.startsWith(HUNGARIAN_STATION_PREFIX) || destination.code.startsWith(HUNGARIAN_STATION_PREFIX))

const preparedStations = (
	train: ReservationRequest['train'],
	resolveStation: MavReservationStationResolver,
): Pick<PreparedRequest, 'origin' | 'destination'> | null => {
	const origin = safeResolveStation(resolveStation, {
		extId: train.fromExtId, uic: train.fromUic, name: train.from,
	})
	const destination = safeResolveStation(resolveStation, {
		extId: train.toExtId, uic: train.toUic, name: train.to,
	})
	return origin && destination && sellableStations(origin, destination) ? { origin, destination } : null
}

export const prepare = (
	request: ReservationRequest,
	resolveStation: MavReservationStationResolver,
): PreparedRequest | null => {
	const { train } = request
	if (!supportedRequest(request) || !supportedCategory(train.category) || !train.number) {
		return null
	}
	const times = preparedTimes(train)
	if (!times || train.number.trim().length === 0) {
		return null
	}
	const stations = preparedStations(train, resolveStation)
	if (!stations) {
		return null
	}
	return {
		...stations,
		...times,
		trainCategory: normalizedTrainCategory(train.category),
		trainNumber: train.number.trim(),
	}
}

const requestBody = (prepared: PreparedRequest): Record<string, unknown> => ({
	offerkind: '4',
	startStationCode: prepared.origin.code,
	innerStationsCodes: [],
	endStationCode: prepared.destination.code,
	modalities: [100],
	passangers: [{
		passengerCount: 1,
		passengerId: 0,
		customerTypeKey: '44',
		customerDiscountsKeys: [],
	}],
	isOneWayTicket: true,
	isTravelEndTime: false,
	isSupplementaryTicketsOnly: true,
	hasHungaryPass: false,
	travelStartDate: prepared.departure,
	travelReturnDate: prepared.returnDate,
	selectedServices: [62],
	selectedSearchServices: ['IK_CSAK_FELARAK', 'ATSZALLAS_NELKUL'],
	eszkozSzamok: [],
	isOfDetailedSearch: false,
	isFromTimeTable: false,
})

const looksLikeAccessBlock = (body: string): boolean =>
	/access (?:was )?denied|access policy|session could not be established|hozz\u00e1f\u00e9r\u00e9si szab\u00e1lyzat/i.test(body)

const looksLikeChallenge = (body: string): boolean =>
	/captcha|recaptcha|verify you are human|cloudflare|akamai/i.test(body)

const sendOfferRequest = async (
	transport: Transport,
	pool: RequestPool,
	sessionId: string,
	prepared: PreparedRequest,
): Promise<TransportResponse> => {
	try {
		return await pool.run(async () => {
			const result = await transport({
				url: MAV_RESERVATION_OFFER_ENDPOINT,
				method: 'POST',
				headers: {
					Accept: 'application/json, text/plain, */*',
					'Content-Type': 'application/json; charset=UTF-8',
					Language: 'en',
					Origin: MAV_WEB_ORIGIN,
					Referer: MAV_REFERER,
					'User-Agent': BROWSER_USER_AGENT,
					UserSessionId: JSON.stringify(sessionId),
				},
				body: JSON.stringify(requestBody(prepared)),
			})
			if (result.status === 429) {
				throw new RateLimitError(result.status)
			}
			return result
		})
	} catch (error) {
		if (error instanceof RateLimitError) {
			throw new MavReservationProviderError('rate-limit', true)
		}
		throw new MavReservationProviderError('network', true)
	}
}

/** The failure a response stands for, or null when it can be read. */
const responseFailure = (response: TransportResponse): MavReservationProviderError | null => {
	if (looksLikeAccessBlock(response.body)) {
		return new MavReservationProviderError('access-block', false)
	}
	if (looksLikeChallenge(response.body)) {
		return new MavReservationProviderError('challenge', false)
	}
	if (response.status === 200) {
		return null
	}
	return new MavReservationProviderError('server', response.status >= 500)
}

export const responseData = async (
	transport: Transport,
	pool: RequestPool,
	sessionId: string,
	prepared: PreparedRequest,
): Promise<unknown> => {
	const response = await sendOfferRequest(transport, pool, sessionId, prepared)
	const failure = responseFailure(response)
	if (failure) {
		throw failure
	}
	try {
		return JSON.parse(response.body) as unknown
	} catch {
		throw invalidResponse()
	}
}
