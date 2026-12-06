// SNCF fare conditions text read into refund and exchange terms. Only the
// measured wordings are recognised; anything else is no fare.

import type { SellerFareTerms } from './seller-quotes.js'
import type { SncfNormalizedFare } from './seller-sncf.js'
import { folded } from './seller-sncf-json.js'

interface Flexibility {
	refund: SellerFareTerms['refund']
	exchange: SellerFareTerms['exchange']
	uiFlexibility: SncfNormalizedFare['uiFlexibility']
}

const NOT_PERMITTED = 'not-permitted'

const NO_CHANGE: Flexibility = { refund: NOT_PERMITTED, exchange: NOT_PERMITTED, uiFlexibility: 'none' }
const FREE_CHANGE: Flexibility = { refund: 'permitted-free', exchange: 'permitted-free', uiFlexibility: 'free' }
const PAID_CHANGE: Flexibility = {
	refund: 'permitted-with-fee', exchange: 'permitted-with-fee', uiFlexibility: 'conditional',
}

const includesAll = (text: string, parts: readonly string[]): boolean => parts.every(part => text.includes(part))

const isNoChange = (text: string): boolean =>
	text.includes('ni echangeable ni remboursable') || includesAll(text, ['non echangeable', 'non remboursable'])

const isFreeChange = (text: string): boolean =>
	includesAll(text, ['echange', 'remboursement sans frais', '30 min apres depart'])

const isPaidChange = (text: string): boolean =>
	includesAll(text, ['echangeable', 'remboursable', 'frais']) && (text.includes('j-7') || text.includes('19'))

const flexibilityFrom = (text: string): Flexibility | null => {
	if (isNoChange(text)) {
		return NO_CHANGE
	}
	if (isFreeChange(text)) {
		return FREE_CHANGE
	}
	return isPaidChange(text) ? PAID_CHANGE : null
}

export const termsFromConditions = (
	conditions: string,
	placementIncluded: boolean,
): { terms: SellerFareTerms, uiFlexibility: SncfNormalizedFare['uiFlexibility'] } | null => {
	if (!placementIncluded) {
		return null
	}
	const flexibility = flexibilityFrom(folded(conditions))
	if (!flexibility) {
		return null
	}
	return {
		terms: {
			trainBinding: 'bound',
			validity: { kind: 'itinerary' },
			refund: flexibility.refund,
			exchange: flexibility.exchange,
			seatReservation: 'included',
			localTransit: 'not-included',
		},
		uiFlexibility: flexibility.uiFlexibility,
	}
}
