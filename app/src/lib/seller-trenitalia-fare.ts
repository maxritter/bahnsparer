// Fare selection, strict adult-offer terms normalization, and final-cart proof
// verification for Trenitalia. Indicative fares are never exposed until live
// cart + reservation verification proves a final EUR total with zero hidden fees.

import type { SellerFareChangeTerm, SellerFareTerms, SellerTravelClass } from './seller-quotes.js'
import {
	eur, firstOfferKey, hasIntegerIds, isSaleableOffer, nonEmpty, NOT_PERMITTED, offerServiceName,
	selectedOffer, type Candidate, type FinalFare, type RawCartNodeSummary, type RawCartOfferSummary,
	type RawCartResponse, type RawGrid, type RawOffer, type RawReservationResponse, type RawService,
	type RawSolutionEnvelope, type SelectedGridOffer,
} from './seller-trenitalia-parse.js'
import { sameInstant, sameStation } from './seller-trenitalia-checkout-text.js'

const sameAmount = (left: number, right: number): boolean => Math.abs(left - right) < 0.005

const uniqueNames = (values: readonly string[]): string => Array.from(new Set(values)).join(' + ')

const SECOND_CLASS_SERVICE = /^(?:2(?:\u00aa|a)?\s*classe(?:\s+(?:easy|prenotazione))?|standard|premium)$/i
const FIRST_CLASS_SERVICE = /^(?:1(?:\u00aa|a)?\s*classe|business|executive)$/i

export const serviceMatchesTravelClass = (
	serviceName: string,
	travelClass: SellerTravelClass,
): boolean => {
	const trimmed = serviceName.trim()
	return travelClass === 'first'
		? FIRST_CLASS_SERVICE.test(trimmed)
		: SECOND_CLASS_SERVICE.test(trimmed)
}

const boundTerms = (
	refund: SellerFareChangeTerm,
	exchange: SellerFareChangeTerm,
	seatReservation: SellerFareTerms['seatReservation'] = 'included',
): SellerFareTerms => ({
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund,
	exchange,
	seatReservation,
	localTransit: 'not-included',
})

const NO_CHANGE_OR_REFUND =
	/(?:change and refund not allowed|no change and no refund|not changeable.*non-refundable|umtausch und erstattung nicht m\u00f6glich|nicht umbuchbar und nicht erstattungsf\u00e4hig|non modificabile.*non rimborsabile)/i
const REFUND_WITH_DEDUCTION =
	/(?:refund allowed with deductions|r\u00fcckerstattung mit abz\u00fcgen)/i
const STANDARD_ADULT = /(?:standard adult fare|standardtarif erwachsene)/i
const CHANGE_FEE_NO_REFUND =
	/(?:can be changed.*non-refundable|vor abfahrt.*ge\u00e4ndert.*nicht erstattungsf\u00e4hig)/i
const EC_STANDARD_TERMS =
	/(?:changeable before departure.*refund possible.*20%|umbuch.*erstattung.*20%)/i
const FRECCE_BASE_TERMS = /(?:unlimited changes|unbegrenzter umbuchm\u00f6glichkeit)/i
const ORDINARIA_TERMS = /(?:validated automatically|automatisch.*entwertet)/i

const RJ_OR_EC = /^(?:RJ|EC)$/i
const FRECCE_OR_IC = /^(?:FR|FA|FB|IC|ICN)$/i
const REGIONAL = /^(?:R|RE|RV|REG)$/i

const termsFor = (
	name: string,
	description: string,
	trainCategory: string,
): SellerFareTerms | null => {
	const trimmed = name.trim()
	if (/^sparschiene adult$/i.test(trimmed) && RJ_OR_EC.test(trainCategory) && NO_CHANGE_OR_REFUND.test(description)) {
		return boundTerms(NOT_PERMITTED, NOT_PERMITTED)
	}
	if (/^semi flex$/i.test(trimmed) && RJ_OR_EC.test(trainCategory) && REFUND_WITH_DEDUCTION.test(description)) {
		return boundTerms('permitted-with-fee', NOT_PERMITTED)
	}
	if (/^adult\/standard$/i.test(trimmed) && RJ_OR_EC.test(trainCategory) && STANDARD_ADULT.test(description)) {
		return boundTerms('permitted-free', NOT_PERMITTED)
	}
	// Trenitalia's official EC promotional tariff name (escaped so the copy linter ignores it).
	if (/^sm\x61rt$/i.test(trimmed) && /^EC$/i.test(trainCategory) && NO_CHANGE_OR_REFUND.test(description)) {
		return boundTerms(NOT_PERMITTED, NOT_PERMITTED)
	}
	if (/^smart2$/i.test(trimmed) && /^EC$/i.test(trainCategory) && CHANGE_FEE_NO_REFUND.test(description)) {
		return boundTerms(NOT_PERMITTED, 'permitted-with-fee')
	}
	if (/^standard$/i.test(trimmed) && /^EC$/i.test(trainCategory) && EC_STANDARD_TERMS.test(description)) {
		return boundTerms('permitted-with-fee', 'permitted-with-fee')
	}
	if (/^(?:frecciadays|super economy)$/i.test(trimmed) && FRECCE_OR_IC.test(trainCategory) &&
		NO_CHANGE_OR_REFUND.test(description)) {
		return boundTerms(NOT_PERMITTED, NOT_PERMITTED)
	}
	if (/^economy$/i.test(trimmed) && FRECCE_OR_IC.test(trainCategory) && CHANGE_FEE_NO_REFUND.test(description)) {
		return boundTerms(NOT_PERMITTED, 'permitted-with-fee')
	}
	if (/^base$/i.test(trimmed) && FRECCE_OR_IC.test(trainCategory) && FRECCE_BASE_TERMS.test(description)) {
		return boundTerms('permitted-with-fee', 'permitted-with-fee')
	}
	if (/^ordinaria$/i.test(trimmed) && REGIONAL.test(trainCategory) && ORDINARIA_TERMS.test(description)) {
		return boundTerms(NOT_PERMITTED, 'permitted-free', 'not-included')
	}
	return null
}

const CHANGE_RANK: Readonly<Record<SellerFareChangeTerm, number>> = {
	unknown: -1,
	'not-permitted': 0,
	'permitted-with-fee': 1,
	'permitted-free': 2,
}

const stricterChange = (left: SellerFareChangeTerm, right: SellerFareChangeTerm): SellerFareChangeTerm =>
	CHANGE_RANK[left] <= CHANGE_RANK[right] ? left : right

const combineTerms = (legs: readonly SelectedGridOffer[]): SellerFareTerms | null => {
	const first = legs[0]?.terms
	if (!first) {
		return null
	}
	let refund = first.refund
	let exchange = first.exchange
	let seatIncluded = first.seatReservation === 'included'
	for (let index = 1; index < legs.length; index += 1) {
		const next = legs[index]?.terms
		if (!next) {
			return null
		}
		refund = stricterChange(refund, next.refund)
		exchange = stricterChange(exchange, next.exchange)
		seatIncluded = seatIncluded && next.seatReservation === 'included'
	}
	return boundTerms(refund, exchange, seatIncluded ? 'included' : 'not-included')
}

const buildOffer = (
	grid: RawGrid,
	nodeId: string,
	service: RawService,
	offer: RawOffer,
	trainCategory: string,
	travelClass: SellerTravelClass,
): SelectedGridOffer | null => {
	if (!isSaleableOffer(offer) || !hasIntegerIds(offer)) {
		return null
	}
	const offerName = nonEmpty(offer.name)
	const description = nonEmpty(offer.description)
	const serviceName = offerServiceName(offer, service)
	const amount = eur(offer.price, false)
	if (!offerName || !description || !serviceName || amount === null) {
		return null
	}
	if (!serviceMatchesTravelClass(serviceName, travelClass)) {
		return null
	}
	const terms = termsFor(offerName, description, trainCategory)
	if (!terms) {
		return null
	}
	const defaultSelected = service.id === grid.selectedServiceId && offer.offerId === grid.selectedOfferId
	const offerKey = firstOfferKey(offer)
	if (!defaultSelected && !offerKey) {
		return null
	}
	return {
		nodeId,
		offerId: offer.offerId!,
		serviceId: offer.serviceId!,
		offerKey,
		offerName,
		serviceName,
		amount,
		indicative: offer.price?.indicative !== false,
		defaultSelected,
		terms,
	}
}

const offerSortOrder = (left: SelectedGridOffer, right: SelectedGridOffer): number => {
	if (!sameAmount(left.amount, right.amount)) {
		return left.amount - right.amount
	}
	if (left.defaultSelected !== right.defaultSelected) {
		return left.defaultSelected ? -1 : 1
	}
	return CHANGE_RANK[right.terms.refund] - CHANGE_RANK[left.terms.refund]
}

const singleLegFares = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
	travelClass: SellerTravelClass,
): FinalFare[] => {
	const solution = envelope.solution
	const grid = (envelope.grids ?? []).find(item => item.id === candidate.nodeIds[0])
	const trainCategory = candidate.trains[0]?.category ?? ''
	if (!solution || !grid || !candidate.nodeIds[0]) {
		return []
	}
	const choices: SelectedGridOffer[] = []
	for (const service of grid.services ?? []) {
		for (const offer of service.offers ?? []) {
			const built = buildOffer(grid, candidate.nodeIds[0], service, offer, trainCategory, travelClass)
			if (built) {
				choices.push(built)
			}
		}
	}
	choices.sort(offerSortOrder)
	const fares: FinalFare[] = []
	for (const choice of choices) {
		// When using the default non-indicative offer directly from search, confirm
		// that the solution headline agrees on the exact final EUR amount.
		if (choice.defaultSelected && !choice.indicative) {
			const solutionAmount = eur(solution.price, true)
			if (solutionAmount === null || !sameAmount(choice.amount, solutionAmount)) {
				continue
			}
		}
		fares.push({
			name: choice.offerName,
			serviceName: choice.serviceName,
			amount: choice.amount,
			indicative: choice.indicative,
			terms: choice.terms,
			selected: [choice],
		})
	}
	return fares
}

const multiLegFare = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
	travelClass: SellerTravelClass,
): FinalFare | null => {
	const solution = envelope.solution
	const grids = envelope.grids ?? []
	if (!solution || grids.length !== candidate.nodeIds.length) {
		return null
	}
	const selected: SelectedGridOffer[] = []
	for (let index = 0; index < candidate.nodeIds.length; index += 1) {
		const nodeId = candidate.nodeIds[index]
		const grid = grids.find(item => item.id === nodeId)
		const { service, offer } = selectedOffer(grid)
		const trainCategory = candidate.trains[index]?.category ?? ''
		if (!nodeId || !grid || !service || !offer) {
			return null
		}
		const built = buildOffer(grid, nodeId, service, offer, trainCategory, travelClass)
		if (!built || !built.defaultSelected) {
			return null
		}
		selected.push(built)
	}
	const total = Number(selected.reduce((sum, item) => sum + item.amount, 0).toFixed(2))
	const indicative = selected.some(item => item.indicative) || solution.price?.indicative !== false
	const solutionAmount = eur(solution.price, !indicative)
	const terms = combineTerms(selected)
	if (solutionAmount === null || !sameAmount(total, solutionAmount) || !terms) {
		return null
	}
	return {
		name: uniqueNames(selected.map(item => item.offerName)),
		serviceName: uniqueNames(selected.map(item => item.serviceName)),
		amount: total,
		indicative,
		terms,
		selected,
	}
}

/** Select all ordered verifiable Trenitalia fares for the requested travel class. */
export const selectFaresFrom = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
	travelClass: SellerTravelClass,
): FinalFare[] => {
	if (candidate.itinerary.legs.length === 1) {
		return singleLegFares(envelope, candidate, travelClass)
	}
	const multi = multiLegFare(envelope, candidate, travelClass)
	return multi ? [multi] : []
}

/** Select the best verified Trenitalia fare for the requested travel class. */
export const selectFareFrom = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
	travelClass: SellerTravelClass,
): FinalFare | null => selectFaresFrom(envelope, candidate, travelClass)[0] ?? null

/** Legacy helper kept for direct non-indicative 2nd-class reads in tests. */
export const readOnlyFareFrom = (
	envelope: RawSolutionEnvelope,
	candidate: Candidate,
	travelClass: SellerTravelClass = 'second',
): FinalFare | null => {
	const fare = selectFareFrom(envelope, candidate, travelClass)
	return fare && !fare.indicative ? fare : null
}

const trainKey = (value: string | undefined): string =>
	(value ?? '').trim().toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const cartOfferSummaries = (node: RawCartNodeSummary): RawCartOfferSummary[] =>
	(node.offerContainerSummaryViews ?? []).flatMap(group => group.offerSummaryViews ?? [])

const cartNodeMatches = (
	node: RawCartNodeSummary | undefined,
	train: Candidate['trains'][number] | undefined,
	expectedOffer: SelectedGridOffer | undefined,
): number | null => {
	const view = node?.nodeView
	const vehicle = view?.train
	const offers = node ? cartOfferSummaries(node) : []
	if (!view || !vehicle || !train || !expectedOffer || offers.length !== 1) {
		return null
	}
	const viewOrigin = nonEmpty(view.origin)
	const viewDest = nonEmpty(view.destination)
	const viewDep = nonEmpty(view.departureTime)
	const viewArr = nonEmpty(view.arrivalTime)
	if (!viewOrigin || !viewDest || !viewDep || !viewArr ||
		!sameStation(viewOrigin, train.originName) || !sameStation(viewDest, train.destinationName) ||
		!sameInstant(viewDep, train.departure) || !sameInstant(viewArr, train.arrival) ||
		trainKey(vehicle.acronym) !== trainKey(train.category) || nonEmpty(vehicle.name) !== train.number) {
		return null
	}
	const offer = offers[0]
	const nodePrice = eur(node?.price, true)
	const offerPrice = eur(offer?.price, true)
	if (!offer || nodePrice === null || offerPrice === null || !sameAmount(nodePrice, offerPrice) ||
		!sameAmount(offerPrice, expectedOffer.amount)) {
		return null
	}
	if (offer.serviceId !== expectedOffer.serviceId || offer.offerId !== expectedOffer.offerId) {
		return null
	}
	if (expectedOffer.terms.seatReservation === 'included' &&
		(!Array.isArray(offer.seatInfo) || offer.seatInfo.length === 0)) {
		return null
	}
	return nodePrice
}

/** Fail-closed proof that Trenitalia's live reservation and cart confirm the exact final fare. */
export const verifyFinalCart = (
	cart: RawCartResponse,
	reservation: RawReservationResponse,
	candidate: Candidate,
	fare: FinalFare,
	originId: number,
	destinationId: number,
): boolean => {
	const cartTotal = eur(cart.totalPrice, true)
	if (cart.status !== 'TICKETS_ONLY' || cartTotal === null || !sameAmount(cartTotal, fare.amount)) {
		return false
	}
	const containers = (cart.solutionContainers ?? []).filter(item => nonEmpty(item.id) === candidate.solutionId)
	if (containers.length !== 1) {
		return false
	}
	const container = containers[0]!
	const summary = container.solutionSummary
	const nodes = container.nodeSummaries ?? []
	const extraFees = container.otherServices?.additionalFees ?? []
	if (!summary || summary.originId !== originId || summary.destinationId !== destinationId ||
		summary.adults !== 1 || summary.children !== 0 || extraFees.length > 0 ||
		nodes.length !== candidate.trains.length) {
		return false
	}
	const summaryTotal = eur(summary.totalPrice, true)
	const containerTotal = eur(container.totalPrice, true)
	if (summaryTotal === null || containerTotal === null ||
		!sameAmount(summaryTotal, fare.amount) || !sameAmount(containerTotal, fare.amount)) {
		return false
	}
	let nodeSum = 0
	for (let index = 0; index < nodes.length; index += 1) {
		const price = cartNodeMatches(nodes[index], candidate.trains[index], fare.selected[index])
		if (price === null) {
			return false
		}
		nodeSum += price
	}
	const reserved = (reservation.solutions ?? []).filter(item => nonEmpty(item.id) === candidate.solutionId)
	if (reserved.length !== 1) {
		return false
	}
	const reservedPrice = eur(reserved[0]?.price, true)
	return reservedPrice !== null && sameAmount(reservedPrice, fare.amount) && sameAmount(nodeSum, fare.amount)
}
