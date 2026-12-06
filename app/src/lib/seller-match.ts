/** A station identity resolved by adapters before itinerary comparison. */
export interface SellerStationIdentity {
	/** Stable identifiers and explicitly confirmed aliases; display names do not belong here. */
	identifiers: readonly string[]
	displayName?: string
}

/** Whether a canonical itinerary leg is ridden or only a walking transfer. */
export type SellerLegMode = 'rail' | 'walking'

/** One canonical leg returned by DB or an alternative ticket seller. */
export interface SellerItineraryLeg {
	mode: SellerLegMode
	origin: SellerStationIdentity | null
	destination: SellerStationIdentity | null
	departure: string | null
	arrival: string | null
	trainCategory: string | null
	trainNumber: string | null
}

/** The complete itinerary whose fare is being quoted. */
export interface SellerItinerary {
	legs: readonly SellerItineraryLeg[]
}

const identityKeys = (station: SellerStationIdentity | null): string[] => {
	if (station === null) {
		return []
	}
	return station.identifiers
		.map(identifier => identifier.trim())
		.filter(identifier => identifier.length > 0)
}

/** Match stations only through stable identities or explicitly supplied aliases. */
export const sellerStationsMatch = (
	left: SellerStationIdentity | null,
	right: SellerStationIdentity | null,
): boolean => {
	const leftKeys = identityKeys(left)
	const rightKeys = identityKeys(right)
	if (leftKeys.length === 0 || rightKeys.length === 0) {
		return false
	}
	const rightSet = new Set(rightKeys)
	return leftKeys.some(identifier => rightSet.has(identifier))
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

const instantMs = (value: string | null): number | null => {
	if (value === null || !ISO_INSTANT.test(value)) {
		return null
	}
	const parsed = Date.parse(value)
	return Number.isFinite(parsed) ? parsed : null
}

const trainToken = (value: string | null): string | null => {
	if (value === null) {
		return null
	}
	const normalized = value.trim().toUpperCase().replaceAll(/\s+/g, ' ')
	return normalized.length > 0 ? normalized : null
}

const railLegs = (itinerary: SellerItinerary): SellerItineraryLeg[] | null => {
	if (itinerary.legs.some(leg => leg.mode !== 'rail' && leg.mode !== 'walking')) {
		return null
	}
	const legs = itinerary.legs.filter(leg => leg.mode === 'rail')
	return legs.length > 0 ? legs : null
}

const sameKnown = <T>(left: T | null, right: T | null): boolean =>
	left !== null && left === right

const railLegMatches = (left: SellerItineraryLeg, right: SellerItineraryLeg): boolean => {
	const stationsMatch = sellerStationsMatch(left.origin, right.origin) &&
		sellerStationsMatch(left.destination, right.destination)
	const timesMatch = sameKnown(instantMs(left.departure), instantMs(right.departure)) &&
		sameKnown(instantMs(left.arrival), instantMs(right.arrival))
	const trainMatches = sameKnown(trainToken(left.trainCategory), trainToken(right.trainCategory)) &&
		sameKnown(trainToken(left.trainNumber), trainToken(right.trainNumber))
	return stationsMatch && timesMatch && trainMatches
}

/** Compare every non-walking leg in order; incomplete identities fail closed. */
export const sellerItinerariesMatch = (left: SellerItinerary, right: SellerItinerary): boolean => {
	const leftLegs = railLegs(left)
	const rightLegs = railLegs(right)
	if (leftLegs === null || rightLegs === null) {
		return false
	}
	if (leftLegs.length !== rightLegs.length) {
		return false
	}
	return leftLegs.every((leg, index) => railLegMatches(leg, rightLegs[index]))
}
