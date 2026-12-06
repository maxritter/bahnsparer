import type { CdFareEvidence } from './seller-cd-types.js'
import type { SellerFareInclusion, SellerOperatorIdentity } from './seller-quotes.js'
import { SAFE_TEXT, type CdFareProof, type CdWebInput, type CdWebLeg } from './seller-cd-checkout-input.js'
import {
	matching, presentAll, rawProofLeg, sameLeg, stringList, stringValue,
} from './seller-cd-checkout-proof-legs.js'
import { integer, objectValue } from './seller-cd-values.js'

export const FARE_ID = /^cd-[1-9]\d{0,3}-[1-9]\d{0,3}-\d{1,3}$/
const NOT_INCLUDED = 'not-included'

interface CdSelectionProof {
	fareId: string
	fareName: string
	priceHellers: number
	seatReservation: SellerFareInclusion
	operatorNames: readonly string[]
	legs: readonly CdWebLeg[]
}

export type CdFareTerms = Pick<CdFareProof, 'trainBinding' | 'refund' | 'exchange'>

type ObservedTerms = Readonly<Partial<Record<keyof CdFareTerms, unknown>>>

/** The only two CD fares the flow supports, each with the exact terms CD must state for it. */
const CD_FARE_TERMS: ReadonlyMap<string, CdFareTerms> = new Map<string, CdFareTerms>([
	['First Minute Europe', { trainBinding: 'bound', refund: 'permitted-with-fee', exchange: 'not-permitted' }],
	['International', { trainBinding: 'unbound', refund: 'permitted-free', exchange: 'permitted-free' }],
])

/** The supported terms of this fare when the observed terms are exactly those, otherwise null. */
export const knownCdFareTerms = (
	fareName: string | null,
	observed: ObservedTerms | null | undefined,
): CdFareTerms | null => {
	const terms = fareName === null ? undefined : CD_FARE_TERMS.get(fareName)
	if (!terms || !observed) {
		return null
	}
	const matches = terms.trainBinding === observed.trainBinding && terms.refund === observed.refund &&
		terms.exchange === observed.exchange
	return matches ? terms : null
}

const CD_OPERATORS: ReadonlyMap<string, SellerOperatorIdentity> = new Map([
	['Deutsche Bahn AG', { id: 'db-fernverkehr', name: 'DB Fernverkehr' }],
	['\u010cesk\u00e9 dr\u00e1hy, a.s.', { id: 'cd', name: '\u010cesk\u00e9 dr\u00e1hy' }],
	['\u00d6BB Personenverkehr', { id: 'oebb', name: '\u00d6BB Personenverkehr' }],
])

const operator = (name: string): SellerOperatorIdentity | null => {
	const known = CD_OPERATORS.get(name)
	return known ? { ...known } : null
}

const validityDaysValid = (days: number | null): days is number => days !== null && days !== 0 && days <= 7

/** The fare proof a quote script reported, accepted only for a supported fare at the expected price. */
export const cdFareProofFrom = (value: unknown, expected: CdWebInput): CdFareProof | null => {
	const proof = objectValue(value)
	const fareId = stringValue(proof?.fareId)
	const fareName = stringValue(proof?.fareName)
	const priceHellers = integer(proof?.priceHellers)
	const validityDays = integer(proof?.validityDays)
	const terms = knownCdFareTerms(fareName, proof)
	if (!matching(FARE_ID, fareId) || !fareName || !terms) {
		return null
	}
	if (priceHellers !== expected.priceHellers || !validityDaysValid(validityDays) || proof?.localTransit !== NOT_INCLUDED) {
		return null
	}
	return { fareId, fareName, priceHellers, validityDays, ...terms, localTransit: NOT_INCLUDED }
}

const selectedFareMatches = (
	proof: Record<string, unknown> | null,
	fare: CdFareProof,
	expected: CdWebInput,
): boolean => {
	const fareId = stringValue(proof?.fareId)
	return (fareId === null || fareId === fare.fareId) && stringValue(proof?.fareName) === fare.fareName &&
		integer(proof?.priceHellers) === expected.priceHellers
}

const isSeatTerm = (value: unknown): value is SellerFareInclusion => value === 'included' || value === NOT_INCLUDED

const operatorNamesValid = (names: readonly string[]): boolean =>
	names.length >= 1 && names.length <= 8 && new Set(names).size === names.length &&
	names.every(name => SAFE_TEXT.test(name))

const supportedOperatorsValid = (names: readonly string[]): boolean => {
	const ids = names.map(name => operator(name)?.id)
	return names.length >= 1 && new Set(ids).size === ids.length
}

const legsMatch = (legs: readonly CdWebLeg[] | null, expected: readonly CdWebLeg[]): legs is readonly CdWebLeg[] =>
	legs !== null && legs.length === expected.length && legs.every((leg, index) => sameLeg(leg, expected[index]))

/** The selection a quote script reported, accepted only for the proven fare and the exact expected legs. */
export const cdSelectionProofFrom = (
	value: unknown,
	expected: CdWebInput,
	fare: CdFareProof,
): CdSelectionProof | null => {
	const proof = objectValue(value)
	const seatReservation = proof?.seatReservation
	const operatorNames = stringList(proof?.operatorNames)
	const supportedOperatorNames = operatorNames.filter(name => operator(name) !== null)
	const legs = Array.isArray(proof?.legs) ? presentAll(proof.legs.map(rawProofLeg)) : []
	if (!selectedFareMatches(proof, fare, expected) || !isSeatTerm(seatReservation)) {
		return null
	}
	if (!operatorNamesValid(operatorNames) || !supportedOperatorsValid(supportedOperatorNames)) {
		return null
	}
	if (!legsMatch(legs, expected.legs)) {
		return null
	}
	return {
		fareId: fare.fareId, fareName: fare.fareName, priceHellers: expected.priceHellers, seatReservation,
		operatorNames: supportedOperatorNames, legs,
	}
}

/** Combine both proofs into fare evidence when every reported operator is known. */
export const cdEvidenceFrom = (
	fare: CdFareProof,
	selection: CdSelectionProof,
): CdFareEvidence | null => {
	const operators = presentAll(selection.operatorNames.map(operator))
	if (!operators) {
		return null
	}
	return {
		fareId: fare.fareId,
		fareName: fare.fareName,
		terms: {
			trainBinding: fare.trainBinding,
			validity: { kind: 'period', days: fare.validityDays },
			refund: fare.refund,
			exchange: fare.exchange,
			seatReservation: selection.seatReservation,
			localTransit: fare.localTransit,
		},
		requiredFees: 'none',
		requiredAddOns: 'none',
		operators,
	}
}
