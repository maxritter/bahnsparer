// Per-leg proof for an exact Trenitalia checkout: every requested rail leg must
// match its quoted train, and the legs must chain from origin to destination.

import type { SellerItineraryLeg } from './seller-match.js'
import type { TrenitaliaBookingTrain, TrenitaliaExactBookingContext } from './seller-trenitalia.js'
import type { TrenitaliaCheckoutLegProof } from './seller-trenitalia-checkout.js'
import {
	boundedText, normalizedTrain, providerId, sameInstant, sameStation,
} from './seller-trenitalia-checkout-text.js'

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_LEGS = 12
type TimedLeg = SellerItineraryLeg & { departure: string, arrival: string }

export interface Endpoints {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
}

const legIds = (leg: SellerItineraryLeg): { originId: string, destinationId: string } | null => {
	const originId = leg.origin && providerId(leg.origin.identifiers)
	const destinationId = leg.destination && providerId(leg.destination.identifiers)
	return originId && destinationId ? { originId, destinationId } : null
}

const trainTexts = (train: TrenitaliaBookingTrain) => {
	const originName = boundedText(train.originName)
	const destinationName = boundedText(train.destinationName)
	const category = boundedText(train.category)
	const number = boundedText(train.number)
	if (!originName || !destinationName) {
		return null
	}
	return category && number ? { originName, destinationName, category, number } : null
}

const instantMatches = (expected: string | null, actual: string): boolean =>
	expected !== null && ISO_INSTANT.test(expected) && sameInstant(actual, expected)

const trainIdentityMatches = (leg: SellerItineraryLeg, train: TrenitaliaBookingTrain): boolean =>
	normalizedTrain(train.category) === normalizedTrain(leg.trainCategory ?? '') && train.number === leg.trainNumber

const legMatchesTrain = (leg: SellerItineraryLeg, train: TrenitaliaBookingTrain): leg is TimedLeg =>
	instantMatches(leg.departure, train.departure) && instantMatches(leg.arrival, train.arrival) &&
	trainIdentityMatches(leg, train)

const legProof = (
	leg: SellerItineraryLeg | undefined,
	train: TrenitaliaBookingTrain | undefined,
): TrenitaliaCheckoutLegProof | null => {
	if (!leg || !train) {
		return null
	}
	const ids = legIds(leg)
	const texts = trainTexts(train)
	if (!ids || !texts || !legMatchesTrain(leg, train)) {
		return null
	}
	return {
		originId: ids.originId,
		destinationId: ids.destinationId,
		originName: texts.originName,
		destinationName: texts.destinationName,
		departure: leg.departure,
		arrival: leg.arrival,
		trainCategory: texts.category,
		trainNumber: texts.number,
	}
}

const legCountSupported = (legs: readonly SellerItineraryLeg[], trainCount: number): boolean => {
	if (legs.length === 0 || legs.length > MAX_LEGS) {
		return false
	}
	return legs.length === trainCount && legs.every(leg => leg.mode === 'rail')
}

export const proofLegs = (context: TrenitaliaExactBookingContext): TrenitaliaCheckoutLegProof[] | null => {
	const requestLegs = context.request.itinerary.legs
	if (!legCountSupported(requestLegs, context.trains.length)) {
		return null
	}
	const legs: TrenitaliaCheckoutLegProof[] = []
	for (let index = 0; index < requestLegs.length; index += 1) {
		const proof = legProof(requestLegs[index], context.trains[index])
		if (!proof) {
			return null
		}
		legs.push(proof)
	}
	return legs
}

// The first origin is checked before the last leg is read, so a rejected origin never touches it.
const routeEndsMatch = (legs: readonly TrenitaliaCheckoutLegProof[], ends: Endpoints): boolean => {
	const first = legs[0]
	if (first?.originId !== ends.originId) {
		return false
	}
	const last = legs.at(-1)
	if (last?.destinationId !== ends.destinationId) {
		return false
	}
	return sameStation(first.originName, ends.originName) && sameStation(last.destinationName, ends.destinationName)
}

const departureMatches = (first: TrenitaliaCheckoutLegProof, context: TrenitaliaExactBookingContext): boolean =>
	first.departure.slice(0, 19) + '.000' === context.departureTime &&
	first.departure.slice(0, 10) === context.request.isoDay

const connects = (previous: TrenitaliaCheckoutLegProof | undefined, leg: TrenitaliaCheckoutLegProof): boolean =>
	previous?.destinationId === leg.originId && sameStation(previous.destinationName, leg.originName)

export const legsChainMatches = (
	legs: readonly TrenitaliaCheckoutLegProof[],
	ends: Endpoints,
	context: TrenitaliaExactBookingContext,
): boolean => {
	const first = legs[0]
	if (!first || !routeEndsMatch(legs, ends)) {
		return false
	}
	return departureMatches(first, context) &&
		legs.every((leg, index) => index === 0 || connects(legs[index - 1], leg))
}
