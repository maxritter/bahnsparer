import { sellerItinerariesMatch, type SellerItinerary, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type { SbbSellerProviderOptions, SbbStationRecord } from './seller-sbb.js'

const WEB_ORIGIN = 'https://www.sbb.ch'
export const SBB_WEB_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

const TRIPS_QUERY = [
	'',
	'query Trips($input: TripInput!, $pagingCursor: String, $language: LanguageEnum!) {',
	'  trips(tripInput: $input, pagingCursor: $pagingCursor, language: $language) {',
	'    trips {',
	'      id',
	'      valid',
	'      isBuyable',
	'      legs {',
	'        __typename',
	'        ... on PTRideLeg {',
	'          start { id name }',
	'          end { id name }',
	'          departure { time }',
	'          arrival { time }',
	'          serviceJourney {',
	'            serviceProducts { name line number vehicleMode vehicleSubModeShortName }',
	'          }',
	'        }',
	'      }',
	'    }',
	'  }',
	'}',
].join('\n')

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

export interface RawTripsResponse {
	data?: { trips?: { trips?: RawTrip[] } }
}

type ReturnedStationResolver = SbbSellerProviderOptions['resolveReturnedStation']

const returnedStation = (
	place: RawPlace | undefined,
	resolve: ReturnedStationResolver,
): SellerStationIdentity | null => {
	if (!place?.id || !place.name) {
		return null
	}
	return resolve(place.id, place.name)
}

/** The one train product of a ride leg; any non-train product disqualifies the leg. */
const onlyTrainProduct = (leg: RawRideLeg): RawServiceProduct | null => {
	const products = leg.serviceJourney?.serviceProducts ?? []
	if (products.some(candidate => candidate.vehicleMode !== 'TRAIN')) {
		return null
	}
	return products[0] ?? null
}

const railLegFrom = (leg: RawRideLeg, resolve: ReturnedStationResolver): SellerItineraryLeg | null => {
	const product = onlyTrainProduct(leg)
	const category = product?.vehicleSubModeShortName?.trim()
	const number = product?.number?.trim()
	if (!category || !number) {
		return null
	}
	return {
		mode: 'rail',
		origin: returnedStation(leg.start, resolve),
		destination: returnedStation(leg.end, resolve),
		departure: leg.departure?.time ?? null,
		arrival: leg.arrival?.time ?? null,
		trainCategory: category,
		trainNumber: number,
	}
}

const itineraryFrom = (trip: RawTrip, resolve: ReturnedStationResolver): SellerItinerary | null => {
	const legs: SellerItineraryLeg[] = []
	for (const leg of trip.legs ?? []) {
		if (leg.__typename !== 'PTRideLeg') {
			continue
		}
		const railLeg = railLegFrom(leg, resolve)
		if (!railLeg) {
			return null
		}
		legs.push(railLeg)
	}
	return legs.length > 0 ? { legs } : null
}

export const graphHeaders = (): Record<string, string> => ({
	Accept: 'application/graphql-response+json',
	'Content-Type': 'application/json',
	'Apollographql-Client-Name': 'undefined',
	'Apollographql-Client-Origin': WEB_ORIGIN,
	'Apollographql-Client-Version': '16.10.1',
	Origin: WEB_ORIGIN,
	Referer: `${WEB_ORIGIN}/`,
	'User-Agent': SBB_WEB_USER_AGENT,
})

/** SBB's own trip search for the requested departure minute between two place ids. */
export const tripsBody = (
	request: SellerQuoteRequest,
	from: SbbStationRecord,
	to: SbbStationRecord,
	time: string,
): string => JSON.stringify({
	query: TRIPS_QUERY,
	variables: {
		input: {
			places: [{ type: 'ID', value: from.id }, { type: 'ID', value: to.id }],
			time: {
				date: request.isoDay,
				time,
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
})

/** A buyable SBB trip whose itinerary reproduces the request exactly. */
export interface MatchingTrip {
	tripId: string
	itinerary: SellerItinerary
}

const buyable = (trip: RawTrip): boolean => trip.valid !== false && trip.isBuyable !== false && Boolean(trip.id)

export const matchingTrip = (
	response: RawTripsResponse,
	request: SellerQuoteRequest,
	resolve: ReturnedStationResolver,
): MatchingTrip | null => {
	for (const trip of response.data?.trips?.trips ?? []) {
		const itinerary = buyable(trip) ? itineraryFrom(trip, resolve) : null
		if (trip.id && itinerary && sellerItinerariesMatch(itinerary, request.itinerary)) {
			return { tripId: trip.id, itinerary }
		}
	}
	return null
}
