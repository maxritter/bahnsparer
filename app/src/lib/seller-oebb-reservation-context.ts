import type { SellerStationIdentity } from './seller-match.js'
import type { ReservationRequest } from './reservation-providers.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type {
	OebbExactFareContext, OebbReservationProviderOptions, OebbStationRecord,
} from './seller-oebb.js'
import { orderedInstants, validStation } from './seller-oebb-values.js'

const OEBB_RESERVATION_CATEGORIES = new Set(['RJ', 'RJX', 'ICE', 'IC', 'EC'])
const OEBB_EXT_ID = /^81\d{5}$/

type ResolveStation = OebbReservationProviderOptions['resolveStation']

/** The reservation train narrowed to the fields an OEBB seat quote needs. */
interface ReservableTrain {
	fromExtId: string
	toExtId: string
	from: string
	to: string
	departure: string
	arrival: string
	category: string
	number: string
}

interface ReservationStations {
	origin: OebbStationRecord
	destination: OebbStationRecord
}

const oebbExtId = (value: string | null): value is string => value !== null && OEBB_EXT_ID.test(value)

const reservableCategory = (value: string | null): value is string =>
	value !== null && OEBB_RESERVATION_CATEGORIES.has(value)

const reservableTrain = (request: ReservationRequest): ReservableTrain | null => {
	const { train } = request
	if (request.firstClass || request.seats !== 1 || !orderedInstants(train.departure, train.arrival)) {
		return null
	}
	const { fromExtId, toExtId, category, number } = train
	if (!oebbExtId(fromExtId) || !oebbExtId(toExtId) || !reservableCategory(category) || !number) {
		return null
	}
	return {
		fromExtId, toExtId, from: train.from, to: train.to,
		departure: train.departure, arrival: train.arrival, category, number,
	}
}

const stationWithEva = (station: OebbStationRecord | null, extId: string): station is OebbStationRecord =>
	validStation(station) && station.eva === Number(extId)

const reservationStations = (
	train: ReservableTrain,
	resolveStation: ResolveStation,
): ReservationStations | null => {
	let origin: OebbStationRecord | null
	let destination: OebbStationRecord | null
	try {
		origin = resolveStation(train.fromExtId, train.from)
		destination = resolveStation(train.toExtId, train.to)
	} catch {
		return null
	}
	return stationWithEva(origin, train.fromExtId) && stationWithEva(destination, train.toExtId)
		? { origin, destination }
		: null
}

const stationIdentity = (extId: string, station: OebbStationRecord, displayName: string): SellerStationIdentity => ({
	identifiers: [`eva:${extId}`, `db:${extId}`, `oebb:${station.searchNumber}`],
	displayName,
})

/** The exact OEBB fare context for one reservable Austrian direct train, or null. */
export const reservationFareContext = (
	request: ReservationRequest,
	resolveStation: ResolveStation,
): OebbExactFareContext | null => {
	const train = reservableTrain(request)
	const stations = train ? reservationStations(train, resolveStation) : null
	if (!train || !stations) {
		return null
	}
	const { origin, destination } = stations
	const originIdentity = stationIdentity(train.fromExtId, origin, train.from)
	const destinationIdentity = stationIdentity(train.toExtId, destination, train.to)
	const sellerRequest: SellerQuoteRequest = {
		origin: originIdentity,
		destination: destinationIdentity,
		isoDay: train.departure.slice(0, 10),
		travelClass: 'second',
		travellers: [{
			type: 'ERWACHSENER', age: 31, bahncard: null, deutschlandTicket: false,
		}],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail', origin: originIdentity, destination: destinationIdentity,
			departure: train.departure, arrival: train.arrival,
			trainCategory: train.category, trainNumber: train.number,
		}] },
	}
	return {
		request: sellerRequest,
		origin,
		destination,
		leg: {
			origin,
			destination,
			departure: train.departure,
			arrival: train.arrival,
			trainCategory: train.category,
			trainNumber: train.number,
		},
	}
}
