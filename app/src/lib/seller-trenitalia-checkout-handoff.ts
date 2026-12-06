// Builds and re-checks the sanitized proof an exact Trenitalia checkout is
// opened from. Every check rejects; nothing here guesses a missing value.

import type { SellerFareTerms, SellerQuoteRequest } from './seller-quotes.js'
import type { TrenitaliaExactBookingContext } from './seller-trenitalia.js'
import type { TrenitaliaCheckoutHandoff } from './seller-trenitalia-checkout.js'
import { legsChainMatches, proofLegs, type Endpoints } from './seller-trenitalia-checkout-legs.js'
import { boundedText, providerId } from './seller-trenitalia-checkout-text.js'
import type { Traveller } from './types.js'
import { utf16CodeUnitAt } from './utf16-code-unit.js'

const SAFE_LINK_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/
const SEARCH_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_FARE_EUR = 10_000
const NOT_PERMITTED = 'not-permitted'

const safeLinkFareName = (value: string): string => {
	const ascii = value.normalize('NFKD').replaceAll(/[^\x20-\x7E]/g, '').replaceAll(/\s+/g, ' ').trim()
	return SAFE_LINK_TEXT.test(ascii) ? ascii : 'Verified Trenitalia fare'
}

const fareFingerprint = (context: TrenitaliaExactBookingContext): string => {
	const value = [
		context.fare.name,
		context.fare.serviceName,
		context.fare.amount.toFixed(2),
		...context.trains.flatMap(train => [train.category, train.number, train.departure, train.arrival]),
	].join('|')
	let hash = 0x811c9dc5
	for (let index = 0; index < value.length; index += 1) {
		hash ^= utf16CodeUnitAt(value, index)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return `ti-${hash.toString(16).padStart(8, '0')}-${Math.round(context.fare.amount * 100)}`
}

const refundSupported = (refund: SellerFareTerms['refund']): boolean =>
	refund === NOT_PERMITTED || refund === 'permitted-free'

const supportedFareTerms = (terms: SellerFareTerms): boolean => {
	if (terms.trainBinding !== 'bound' || terms.validity.kind !== 'itinerary') {
		return false
	}
	if (terms.exchange !== NOT_PERMITTED || !refundSupported(terms.refund)) {
		return false
	}
	return terms.seatReservation === 'included' && terms.localTransit === 'not-included'
}

const amountSupported = (amount: number): boolean =>
	Number.isFinite(amount) && amount > 0 && amount <= MAX_FARE_EUR

const fareSupported = (fare: TrenitaliaExactBookingContext['fare']): boolean => {
	if (!amountSupported(fare.amount) || fare.currency !== 'EUR') {
		return false
	}
	return fare.seatReservationIncluded === true && supportedFareTerms(fare.terms)
}

const requestSupported = (request: SellerQuoteRequest, departureTime: string): boolean => {
	if (!SEARCH_TIME.test(departureTime) || request.travelClass !== 'second') {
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

const fareNames = (context: TrenitaliaExactBookingContext): { fareName: string, serviceName: string } | null => {
	const fareName = boundedText(context.fare.name)
	const serviceName = boundedText(context.fare.serviceName)
	return fareName && serviceName?.startsWith('2') ? { fareName, serviceName } : null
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
	return {
		...ends,
		isoDay: request.isoDay,
		departureTime: context.departureTime,
		fareId: fareFingerprint(context),
		linkFareName: safeLinkFareName(names.fareName),
		fareName: names.fareName,
		serviceName: names.serviceName,
		totalEur: Number(context.fare.amount.toFixed(2)),
		legs,
	}
}
