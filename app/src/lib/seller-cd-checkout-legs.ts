import { sellerStationsMatch } from './seller-match.js'
import type { CdFareEvidenceContext, CdSellerRoute, CdSellerStation } from './seller-cd-types.js'
import {
	CD_PROVIDER_ID, SAFE_TEXT, localParts, type CdChecked, type CdWebLeg,
} from './seller-cd-checkout-input.js'
import { CD_SELLER_ID } from './seller-cd-values.js'

type RequestLeg = CdFareEvidenceContext['request']['itinerary']['legs'][number]

/** The seven-digit CD station id among the station identifiers. */
export const cdProviderId = (station: CdSellerStation): string | null => {
	const value = station.identity.identifiers.find(identifier => identifier.startsWith(`${CD_SELLER_ID}:`))
		?.slice(`${CD_SELLER_ID}:`.length).trim()
	return value && CD_PROVIDER_ID.test(value) ? value : null
}

const routeStations = (route: CdSellerRoute): readonly CdSellerStation[] =>
	[route.origin, route.destination, ...route.stations]

const stationFor = (
	route: CdSellerRoute,
	identity: CdFareEvidenceContext['request']['origin'] | null,
): CdSellerStation | null => {
	if (!identity) {
		return null
	}
	const matching = routeStations(route).filter(station => sellerStationsMatch(station.identity, identity))
	return matching.length === 1 ? matching[0] ?? null : null
}

const soleStationKey = (station: CdSellerStation): number | null =>
	station.stationKeys.length === 1 ? station.stationKeys[0] : null

type LegStations = Pick<CdWebLeg,
	'originId' | 'destinationId' | 'originKey' | 'destinationKey' | 'originNames' | 'destinationNames'>

const legStations = (route: CdSellerRoute, leg: RequestLeg): CdChecked<LegStations> => {
	const origin = stationFor(route, leg.origin)
	const destination = stationFor(route, leg.destination)
	if (!origin || !destination) {
		return { rejection: 'leg-station' }
	}
	const originId = cdProviderId(origin)
	const destinationId = cdProviderId(destination)
	if (!originId || !destinationId) {
		return { rejection: 'leg-station-id' }
	}
	const originKey = soleStationKey(origin)
	const destinationKey = soleStationKey(destination)
	if (originKey === null || destinationKey === null) {
		return { rejection: 'station-key' }
	}
	return {
		value: {
			originId,
			destinationId,
			originKey,
			destinationKey,
			originNames: [...origin.stationNames],
			destinationNames: [...destination.stationNames],
		},
	}
}

type LegSchedule = Pick<CdWebLeg,
	'departure' | 'arrival' | 'departureDate' | 'arrivalDate' | 'departureTime' | 'arrivalTime'>

const legSchedule = (leg: RequestLeg): CdChecked<LegSchedule> => {
	const { departure, arrival } = leg
	const local = { departure: localParts(departure), arrival: localParts(arrival) }
	if (!local.departure || !local.arrival || !departure || !arrival) {
		return { rejection: 'leg-time' }
	}
	return {
		value: {
			departure,
			arrival,
			departureDate: local.departure.date,
			arrivalDate: local.arrival.date,
			departureTime: local.departure.time,
			arrivalTime: local.arrival.time,
		},
	}
}

const safeText = (value: string | null | undefined): value is string => typeof value === 'string' && SAFE_TEXT.test(value)

const legTrain = (leg: RequestLeg): CdChecked<Pick<CdWebLeg, 'trainCategory' | 'trainNumber'>> => {
	const { trainCategory, trainNumber } = leg
	if (!safeText(trainCategory)) {
		return { rejection: 'train-category' }
	}
	if (!safeText(trainNumber)) {
		return { rejection: 'train-number' }
	}
	return { value: { trainCategory, trainNumber } }
}

const webLeg = (route: CdSellerRoute, leg: RequestLeg): CdChecked<CdWebLeg> => {
	if (leg.mode !== 'rail') {
		return { rejection: 'leg-mode' }
	}
	const stations = legStations(route, leg)
	if ('rejection' in stations) {
		return stations
	}
	const schedule = legSchedule(leg)
	if ('rejection' in schedule) {
		return schedule
	}
	const train = legTrain(leg)
	return 'rejection' in train ? train : { value: { ...stations.value, ...schedule.value, ...train.value } }
}

/** The web legs of the request, or the first reason one cannot be reproduced. */
export const cdWebLegs = (context: CdFareEvidenceContext): CdChecked<CdWebLeg[]> => {
	const legs: CdWebLeg[] = []
	for (const leg of context.request.itinerary.legs) {
		const checked = webLeg(context.route, leg)
		if ('rejection' in checked) {
			return checked
		}
		legs.push(checked.value)
	}
	return { value: legs }
}
