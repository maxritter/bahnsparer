// One SNCF Connect offer read into a normalized fare. An offer is taken only
// when its price, train, comfort class, seat placement and conditions agree.

import type { SellerTravelClass } from './seller-quotes.js'
import type {
	SncfClassAvailability, SncfNormalizedFare, SncfNormalizedLeg,
} from './seller-sncf.js'
import {
	booleanValue, boundedText, euroAmount, folded, isAbsent, normalizedTrain, objectValue, onlyObject,
	stringValue, trainNumber,
} from './seller-sncf-json.js'
import { termsFromConditions } from './seller-sncf-terms.js'

type JsonObject = Record<string, unknown>

interface OfferHead {
	offer: JsonObject
	offerId: string
	amount: number
}

const offerClassMatches = (offer: JsonObject, expectedClass: string): boolean =>
	stringValue(objectValue(offer.comfortClass)?.code) === expectedClass &&
	['PRO', expectedClass].includes(stringValue(objectValue(offer.header)?.type) ?? '')

const offerHead = (value: unknown, travelClass: SellerTravelClass): OfferHead | null => {
	const offer = objectValue(value)
	if (!offer) {
		return null
	}
	const offerId = boundedText(stringValue(offer.id), 300)
	const amount = euroAmount(offer.priceLabel)
	if (!offerId || !amount || stringValue(offer.type) !== 'NORMAL') {
		return null
	}
	const expectedClass = travelClass === 'first' ? 'FIRST' : 'SECOND'
	return offerClassMatches(offer, expectedClass) ? { offer, offerId, amount } : null
}

/** The offer's only traveller, when it pays the offer price for one segment. */
const singleTraveller = (offer: JsonObject, amount: number): JsonObject | null => {
	const traveller = onlyObject(offer.travelersFares)
	if (!traveller || euroAmount(traveller.priceLabel) !== amount) {
		return null
	}
	return Array.isArray(traveller.segmentFares) && traveller.segmentFares.length === 1 ? traveller : null
}

const segmentTrainMatches = (segment: JsonObject, leg: SncfNormalizedLeg): boolean =>
	stringValue(segment.transporterType) === 'TRAIN' &&
	normalizedTrain(stringValue(segment.transporterName) ?? '') === normalizedTrain(leg.trainCategory) &&
	trainNumber(segment.transporterDescription) === leg.trainNumber

const segmentPriceMatches = (segment: JsonObject, expectedComfort: string, amount: number): boolean =>
	stringValue(segment.comfort) === expectedComfort && euroAmount(segment.price) === amount

const subtitleMatches = (traveller: JsonObject, fareName: string): boolean => {
	const subtitles = traveller.subtitles
	return Array.isArray(subtitles) && subtitles.length === 1 && folded(String(subtitles[0])) === folded(fareName)
}

const segmentFare = (
	traveller: JsonObject,
	leg: SncfNormalizedLeg,
	expectedComfort: string,
	amount: number,
): { fareName: string, conditions: string } | null => {
	const segment = onlyObject(traveller.segmentFares)
	if (!segment) {
		return null
	}
	const fareName = boundedText(stringValue(segment.fareName))
	const conditions = boundedText(stringValue(segment.fareSemanticConditions ?? segment.fareConditions), 4000)
	if (!fareName || !conditions) {
		return null
	}
	if (!segmentTrainMatches(segment, leg) || !segmentPriceMatches(segment, expectedComfort, amount)) {
		return null
	}
	return subtitleMatches(traveller, fareName) ? { fareName, conditions } : null
}

const segmentInfoMatches = (
	info: JsonObject,
	proposalId: string,
	leg: SncfNormalizedLeg,
	expectedComfort: string,
): boolean => {
	if (stringValue(info.segmentId) !== proposalId || stringValue(info.comfort) !== expectedComfort) {
		return false
	}
	if (stringValue(info.originLabel) !== leg.originLabel || stringValue(info.destinationLabel) !== leg.destinationLabel) {
		return false
	}
	return normalizedTrain(stringValue(info.transporterDescription) ?? '')
		.includes(normalizedTrain(`${leg.trainCategory}${leg.trainNumber}`))
}

/** True when the offer places the traveller on exactly this train segment without a mandatory space choice. */
const placementMatches = (
	offer: JsonObject,
	proposalId: string,
	leg: SncfNormalizedLeg,
	expectedComfort: string,
): boolean => {
	const placements = objectValue(offer.segmentPlacements)
	if (!placements || booleanValue(placements.isOneOfComfortSpacesMandatory) !== false) {
		return false
	}
	const info = objectValue(onlyObject(placements.segments)?.segmentInfo)
	return info !== null && segmentInfoMatches(info, proposalId, leg, expectedComfort)
}

const parsedFare = (
	value: unknown,
	proposalId: string,
	leg: SncfNormalizedLeg,
	travelClass: SellerTravelClass,
): SncfNormalizedFare | null => {
	const expectedComfort = travelClass === 'first' ? '1re' : '2de'
	const head = offerHead(value, travelClass)
	const traveller = head && singleTraveller(head.offer, head.amount)
	const segment = head && traveller && segmentFare(traveller, leg, expectedComfort, head.amount)
	if (!head || !segment || !placementMatches(head.offer, proposalId, leg, expectedComfort)) {
		return null
	}
	const parsedTerms = termsFromConditions(segment.conditions, true)
	if (!parsedTerms) {
		return null
	}
	return {
		offerId: head.offerId,
		fareName: segment.fareName,
		amountEur: head.amount,
		travelClass,
		terms: parsedTerms.terms,
		uiFlexibility: parsedTerms.uiFlexibility,
	}
}

export const classFares = (
	proposal: JsonObject,
	proposalId: string,
	leg: SncfNormalizedLeg,
	travelClass: SellerTravelClass,
): { status: SncfClassAvailability, fares: SncfNormalizedFare[] } => {
	const key = travelClass === 'first' ? 'firstComfortClassOffers' : 'secondComfortClassOffers'
	if (isAbsent(proposal[key])) {
		return { status: 'none', fares: [] }
	}
	const comfort = objectValue(proposal[key])
	if (!comfort || !Array.isArray(comfort.offers)) {
		return { status: 'invalid', fares: [] }
	}
	if (comfort.offers.length === 0) {
		return { status: 'none', fares: [] }
	}
	const parsed = comfort.offers.map(value => parsedFare(value, proposalId, leg, travelClass))
	const fares = parsed.filter((fare): fare is SncfNormalizedFare => fare !== null)
	return fares.length === parsed.length
		? { status: 'complete', fares }
		: { status: 'invalid', fares: [] }
}
