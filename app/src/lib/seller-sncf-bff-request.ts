// The public SNCF Connect itinerary request for one exact search.

import type { SncfConnectItineraryRequest, SncfSearchInput } from './seller-sncf.js'
import { validInstant } from './seller-sncf-json.js'
import { SNCF_CONNECT_ITINERARIES_ENDPOINT, SNCF_CONNECT_PUBLIC_BFF_KEY } from './seller-sncf-values.js'
import type { TransportRequest } from './types.js'

const SNCF_CONNECT_ORIGIN = 'https://www.sncf-connect.com'
const SNCF_CONNECT_REFERER = `${SNCF_CONNECT_ORIGIN}/en-en/`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const shiftedSearchAnchor = (departure: string): string | null => {
	const parsed = Date.parse(departure)
	if (!Number.isFinite(parsed)) {
		return null
	}
	return new Date(parsed - 60 * 60_000).toISOString()
}

const randomIds = (randomUuid: () => string): { passengerId: string, itineraryId: string } | null => {
	let passengerId: string
	let itineraryId: string
	try {
		passengerId = randomUuid()
		itineraryId = randomUuid()
	} catch {
		return null
	}
	return UUID.test(passengerId) && UUID.test(itineraryId) ? { passengerId, itineraryId } : null
}

export const connectRequest = (
	input: SncfSearchInput,
	randomUuid: () => string,
): SncfConnectItineraryRequest | null => {
	const departure = input.request.itinerary.legs[0]?.departure
	if (!validInstant(departure)) {
		return null
	}
	const date = shiftedSearchAnchor(departure)
	const ids = randomIds(randomUuid)
	if (!date || !ids) {
		return null
	}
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
			id: ids.passengerId,
			typology: 'ADULT',
			age: input.request.travellers[0]?.age ?? 30,
			withoutSeatAssignment: false,
			hasDisability: false,
			hasWheelchair: false,
			discountCards: [],
		}],
		pets: [],
		itineraryId: ids.itineraryId,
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

export const bffRequest = (body: SncfConnectItineraryRequest): TransportRequest => ({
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
