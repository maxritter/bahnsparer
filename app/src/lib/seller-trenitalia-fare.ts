// Final, read-only fare of one exact Trenitalia solution, with the terms the
// official fare table documents. Anything less than a final EUR price is no fare.

import type { SellerFareTerms } from './seller-quotes.js'
import {
	eur, isSaleableOffer, nonEmpty, NOT_PERMITTED, offerServiceName, selectedOffer,
	type Candidate, type FinalFare, type RawOffer, type RawSolution, type RawSolutionEnvelope,
} from './seller-trenitalia-parse.js'

const sameAmount = (left: number, right: number): boolean => Math.abs(left - right) < 0.005

const boundItineraryTerms = (refund: SellerFareTerms['refund']): SellerFareTerms => ({
	trainBinding: 'bound', validity: { kind: 'itinerary' },
	refund, exchange: NOT_PERMITTED,
	seatReservation: 'included', localTransit: 'not-included',
})

const termsFor = (
	name: string,
	description: string,
	seatIncluded: boolean,
	trainCategory: string,
): SellerFareTerms | null => {
	if (!seatIncluded) {
		return null
	}
	const knownNoChange = /(change and refund not allowed|umtausch und erstattung nicht m\u00f6glich)/i.test(description)
	if (/sparschiene/i.test(name) && knownNoChange) {
		return boundItineraryTerms(NOT_PERMITTED)
	}
	const adultStandard = /^adult\/standard$/i.test(name) &&
		/(standard adult fare|standardtarif erwachsene)/i.test(description)
	// Current official international-fare table: DB/OEBB Railjet/Eurocity Adult/Standard
	// is refundable without deduction until 24h before departure; booking changes are forbidden.
	// https://www.trenitalia.com/en/html/trenitalia/Info_Tariffe_en_LeFrecce.html
	if (adultStandard && /^(?:RJ|EC)$/i.test(trainCategory)) {
		return boundItineraryTerms('permitted-free')
	}
	return null
}

const seatReservationIncluded = (description: string | null): boolean =>
	description !== null && /(?:seat reservation|sitzplatzreservierung) (?:is )?included/i.test(description)

/** The final amount, when the offer and the solution agree on one final EUR price. */
const finalAmount = (offer: RawOffer, solution: RawSolution): number | null => {
	const amount = eur(offer.price, true)
	const solutionAmount = eur(solution.price, true)
	if (amount === null || solutionAmount === null) {
		return null
	}
	return sameAmount(amount, solutionAmount) ? amount : null
}

export const readOnlyFareFrom = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
): FinalFare | null => {
	const solution = envelope.solution
	const grids = envelope.grids ?? []
	if (!solution || candidate.itinerary.legs.length !== 1 || grids.length !== 1) {
		return null
	}
	const { service, offer } = selectedOffer(grids[0])
	if (!isSaleableOffer(offer)) {
		return null
	}
	const amount = finalAmount(offer, solution)
	const name = nonEmpty(offer.name)
	const description = nonEmpty(offer.description)
	const serviceName = offerServiceName(offer, service)
	const trainCategory = candidate.trains[0]?.category ?? ''
	const terms = name && description
		? termsFor(name, description, seatReservationIncluded(description), trainCategory)
		: null
	if (amount === null || !terms) {
		return null
	}
	if (!name || !serviceName?.startsWith('2')) {
		return null
	}
	return { name, serviceName, amount, terms }
}
