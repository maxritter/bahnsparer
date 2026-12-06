import { berlinWallClock } from './shop-link.js'
import type { Connection, FareOffer, FareOptions } from './types.js'
import { regionalTicketProduct, type RegionalTicketProduct } from './regional-ticket-catalog.js'
import {
	canCheckRegionalTickets, matchesJourney, partyFits, trafficFits,
} from './regional-ticket-recommendations-fit.js'
import { scheduledInstant, validity, type ValidityWindow } from './regional-ticket-recommendations-time.js'

export { canCheckRegionalTickets } from './regional-ticket-recommendations-fit.js'

export interface RegionalTicketRequest {
	direction: 'outbound' | 'inbound'
	connection: Connection
	options: FareOptions
	offers: FareOffer[]
}
export interface RegionalTicketOption {
	product: RegionalTicketProduct
	price: number
	firstClass: boolean
	validFrom: number
	validUntil: number
	directions: Array<'outbound' | 'inbound'>
	partyKey: string
}
export interface RegionalTicketResult {
	kind: 'none' | 'ready' | 'unknown'
	offers: RegionalTicketOption[]
}

type RegionalEvidence = NonNullable<FareOffer['regionalEvidence']>

const evidenceComplete = (evidence: RegionalEvidence): boolean =>
	evidence.currency === 'EUR' && evidence.coverageKnown === true
	&& evidence.classKnown === true && !evidence.explicitlyUnavailable

const pricedPlainly = (offer: FareOffer): boolean =>
	Number.isFinite(offer.price) && offer.price > 0 && !offer.partial

const withoutDiscountOrUpgrade = (offer: FareOffer): boolean =>
	!offer.requiresSecondClassTicket && !offer.isBahnCardOffer && offer.bahncardSaving === null

const classFits = (product: RegionalTicketProduct, offer: FareOffer, firstClass: boolean): boolean =>
	offer.firstClass === firstClass && (!firstClass || Boolean(product.firstClassPurchaseUrl))

const offerTrustworthy = (
	product: RegionalTicketProduct, offer: FareOffer, evidence: RegionalEvidence, firstClass: boolean,
): boolean =>
	evidenceComplete(evidence) && pricedPlainly(offer)
	&& withoutDiscountOrUpgrade(offer) && classFits(product, offer, firstClass)

const fitsRequest = (
	product: RegionalTicketProduct, offer: FareOffer, evidence: RegionalEvidence, request: RegionalTicketRequest,
): boolean =>
	evidence.partyKey === JSON.stringify(request.options.travellers)
	&& matchesJourney(request.connection, offer)
	&& trafficFits(product, request.connection, offer)
	&& partyFits(product, request.options)

const windowCovers = ([validFrom, validUntil]: ValidityWindow, connection: Connection): boolean => {
	const wellFormed = Number.isFinite(validFrom) && Number.isFinite(validUntil) && validFrom < validUntil
	const startsTooEarly = scheduledInstant(connection.departure) < validFrom
	const endsTooLate = scheduledInstant(connection.arrival) > validUntil
	return wellFormed && !startsTooEarly && !endsTooLate
}

/** The checked option for this offer, or null when it cannot be confirmed. */
const confirmedOption = (
	request: RegionalTicketRequest, product: RegionalTicketProduct, offer: FareOffer,
): RegionalTicketOption | null => {
	const { connection, options } = request
	const evidence = offer.regionalEvidence
	const window = validity(product, offer)
	const firstClass = connection.firstClass ?? options.firstClass
	if (!canCheckRegionalTickets(connection) || !evidence || !window) {
		return null
	}
	if (!offerTrustworthy(product, offer, evidence, firstClass) || !fitsRequest(product, offer, evidence, request)) {
		return null
	}
	if (!windowCovers(window, connection)) {
		return null
	}
	const [validFrom, validUntil] = window
	return {
		product, price: offer.price, firstClass, validFrom, validUntil,
		directions: [request.direction], partyKey: evidence.partyKey,
	}
}

const sameTicket = (left: RegionalTicketOption, right: RegionalTicketOption): boolean =>
	left.product.id === right.product.id && left.firstClass === right.firstClass && left.price === right.price

const sameTerms = (left: RegionalTicketOption, right: RegionalTicketOption): boolean =>
	left.partyKey === right.partyKey && left.validFrom === right.validFrom && left.validUntil === right.validUntil

/** One ticket valid for both directions is listed once, naming both. */
const addOption = (accepted: RegionalTicketOption[], candidate: RegionalTicketOption): void => {
	const shared = accepted.find(option => sameTicket(option, candidate) && sameTerms(option, candidate))
	if (!shared) {
		accepted.push(candidate)
		return
	}
	for (const direction of candidate.directions) {
		if (!shared.directions.includes(direction)) {
			shared.directions.push(direction)
		}
	}
}

const resultKind = (accepted: RegionalTicketOption[], unknown: boolean): RegionalTicketResult['kind'] => {
	if (accepted.length > 0) {
		return 'ready'
	}
	return unknown ? 'unknown' : 'none'
}

export const regionalTicketOptions = (requests: RegionalTicketRequest[]): RegionalTicketResult => {
	const accepted: RegionalTicketOption[] = []
	let unknown = false
	for (const request of requests) {
		for (const offer of request.offers) {
			const product = regionalTicketProduct(offer.name, request.connection.departure.slice(0, 10))
			if (!product) {
				continue
			}
			const option = confirmedOption(request, product, offer)
			if (option) {
				addOption(accepted, option)
			} else {
				unknown = true
			}
		}
	}
	accepted.sort((a, b) => a.price - b.price || a.product.name.localeCompare(b.product.name))
	return { kind: resultKind(accepted, unknown), offers: accepted }
}

export const regionalTicketValidityLabel = (option: RegionalTicketOption): string => {
	const start = berlinWallClock(new Date(option.validFrom).toISOString())
	const end = berlinWallClock(new Date(option.validUntil).toISOString())
	return `${start.slice(8, 10)}.${start.slice(5, 7)}. ${start.slice(11, 16)} \u2013 ${end.slice(8, 10)}.${end.slice(5, 7)}. ${end.slice(11, 16)}`
}
