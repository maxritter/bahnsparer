// Builds and re-checks the sanitized proof an exact Trenitalia checkout is
// opened from. Every check rejects; nothing here guesses a missing value.

import type { SellerFareChangeTerm, SellerFareTerms, SellerQuoteRequest } from './seller-quotes.js'
import type { TrenitaliaExactBookingContext } from './seller-trenitalia.js'
import type {
	TrenitaliaCheckoutHandoff, TrenitaliaCheckoutSelectedOffer,
} from './seller-trenitalia-checkout.js'
import { legsChainMatches, proofLegs, type Endpoints } from './seller-trenitalia-checkout-legs.js'
import { boundedText, providerId } from './seller-trenitalia-checkout-text.js'
import { serviceMatchesTravelClass } from './seller-trenitalia-fare.js'
import type { Traveller } from './types.js'
import { utf16CodeUnitAt } from './utf16-code-unit.js'

const SAFE_LINK_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/
const SEARCH_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_FARE_EUR = 10_000

const safeLinkFareName = (value: string): string => {
	const ascii = value.normalize('NFKD').replaceAll(/[^\x20-\x7E]/g, '').replaceAll(/\s+/g, ' ').trim()
	return SAFE_LINK_TEXT.test(ascii) ? ascii : 'Verified Trenitalia fare'
}

const fareFingerprint = (context: TrenitaliaExactBookingContext): string => {
	const value = [
		context.request.travelClass,
		context.fare.name,
		context.fare.serviceName,
		context.fare.amount.toFixed(2),
		...context.fare.legs.map(leg => `${leg.serviceId}:${leg.offerId}:${leg.amount.toFixed(2)}`),
		...context.trains.flatMap(train => [train.category, train.number, train.departure, train.arrival]),
	].join('|')
	let hash = 0x811c9dc5
	for (let index = 0; index < value.length; index += 1) {
		hash ^= utf16CodeUnitAt(value, index)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return `ti-${hash.toString(16).padStart(8, '0')}-${Math.round(context.fare.amount * 100)}`
}

const changeTermSupported = (term: SellerFareChangeTerm): boolean =>
	term === 'not-permitted' || term === 'permitted-with-fee' || term === 'permitted-free'

const seatTermSupported = (term: SellerFareTerms['seatReservation']): boolean =>
	term === 'included' || term === 'not-included'

const supportedFareTerms = (terms: SellerFareTerms): boolean => {
	if (terms.trainBinding !== 'bound' || terms.validity.kind !== 'itinerary') {
		return false
	}
	if (!changeTermSupported(terms.refund) || !changeTermSupported(terms.exchange)) {
		return false
	}
	return seatTermSupported(terms.seatReservation) && terms.localTransit === 'not-included'
}

const amountSupported = (amount: number): boolean =>
	Number.isFinite(amount) && amount > 0 && amount <= MAX_FARE_EUR

const fareSupported = (fare: TrenitaliaExactBookingContext['fare']): boolean => {
	if (!amountSupported(fare.amount) || fare.currency !== 'EUR') {
		return false
	}
	const expectedSeatIncluded = fare.terms.seatReservation === 'included'
	return fare.seatReservationIncluded === expectedSeatIncluded && supportedFareTerms(fare.terms)
}

const requestSupported = (request: SellerQuoteRequest, departureTime: string): boolean => {
	if (!SEARCH_TIME.test(departureTime)) {
		return false
	}
	if (request.travelClass !== 'second' && request.travelClass !== 'first') {
		return false
	}
	if (request.travelClass === 'first' && request.itinerary.legs.length > 1) {
		return false
	}
	if (request.bikeCarriage || request.travellers.length !== 1) {
		return false
	}
	return ISO_DAY.test(request.isoDay)
}

const adultAgeSupported = (age: number | undefined): boolean => {
	if (age === undefined) {
		return true
	}
	return Number.isInteger(age) && age >= 27 && age <= 64
}

const travellerSupported = (traveller: Traveller | undefined): boolean => {
	if (traveller?.type !== 'ERWACHSENER' || traveller.bahncard !== null) {
		return false
	}
	return traveller.deutschlandTicket !== true && adultAgeSupported(traveller.age)
}

const endpoints = (context: TrenitaliaExactBookingContext): Endpoints | null => {
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	if (!originId || !destinationId) {
		return null
	}
	if (Number(originId) !== context.origin.id || Number(destinationId) !== context.destination.id) {
		return null
	}
	const originName = boundedText(context.origin.name)
	const destinationName = boundedText(context.destination.name)
	return originName && destinationName ? { originId, destinationId, originName, destinationName } : null
}

const selectedOffersFor = (
	context: TrenitaliaExactBookingContext,
	legCount: number,
): TrenitaliaCheckoutSelectedOffer[] | null => {
	if (context.fare.legs.length !== legCount) {
		return null
	}
	const offers: TrenitaliaCheckoutSelectedOffer[] = []
	let sum = 0
	for (const leg of context.fare.legs) {
		const serviceName = boundedText(leg.serviceName)
		const offerName = boundedText(leg.offerName)
		if (!serviceName || !offerName || !amountSupported(leg.amount) ||
			!Number.isInteger(leg.serviceId) || !Number.isInteger(leg.offerId)) {
			return null
		}
		if (!serviceMatchesTravelClass(serviceName, context.request.travelClass)) {
			return null
		}
		if (legCount > 1 && !leg.defaultSelected) {
			return null
		}
		const amountEur = Number(leg.amount.toFixed(2))
		sum += amountEur
		offers.push({
			serviceId: leg.serviceId,
			offerId: leg.offerId,
			serviceName,
			offerName,
			amountEur,
			seatReservationIncluded: leg.seatReservationIncluded,
			defaultSelected: leg.defaultSelected,
		})
	}
	if (Math.abs(sum - context.fare.amount) >= 0.005) {
		return null
	}
	return offers
}

const fareNames = (context: TrenitaliaExactBookingContext): { fareName: string, serviceName: string } | null => {
	const fareName = boundedText(context.fare.name)
	const serviceName = boundedText(context.fare.serviceName)
	if (!fareName || !serviceName) {
		return null
	}
	const parts = serviceName.split(' + ')
	return parts.every(part => serviceMatchesTravelClass(part, context.request.travelClass))
		? { fareName, serviceName }
		: null
}

export const checkoutHandoff = (context: TrenitaliaExactBookingContext): TrenitaliaCheckoutHandoff | null => {
	const request = context.request
	const ends = endpoints(context)
	const names = fareNames(context)
	if (!ends || !names) {
		return null
	}
	if (!fareSupported(context.fare) || !requestSupported(request, context.departureTime) ||
		!travellerSupported(request.travellers[0])) {
		return null
	}
	const legs = proofLegs(context)
	if (!legs || !legsChainMatches(legs, ends, context)) {
		return null
	}
	const selectedOffers = selectedOffersFor(context, legs.length)
	if (!selectedOffers) {
		return null
	}
	return {
		...ends,
		isoDay: request.isoDay,
		departureTime: context.departureTime,
		travelClass: request.travelClass,
		fareId: fareFingerprint(context),
		linkFareName: safeLinkFareName(names.fareName),
		fareName: names.fareName,
		serviceName: names.serviceName,
		totalEur: Number(context.fare.amount.toFixed(2)),
		seatReservationIncluded: context.fare.seatReservationIncluded,
		legs,
		selectedOffers,
	}
}
