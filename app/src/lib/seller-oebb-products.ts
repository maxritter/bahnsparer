import type { SellerFareTerms } from './seller-quotes.js'
import type { OebbExactLegEvidence } from './seller-oebb.js'
import {
	OEBB_NAME, SAFE_TEXT, closeMoney, emptyArray, englishText, finiteNumber, flexTerms, nonFlexTerms,
	objectArray, objectValue, property, rideName, singlePassenger, stringValue, textKey, titleKey,
	validityNamesTimes, type Flexibility,
} from './seller-oebb-values.js'

interface FareProperties {
	cancellation: Record<string, unknown>
	validity: Record<string, unknown>
	rides: Record<string, unknown>
}

interface ProductExpectation {
	amount: number
	passengerId: number
}

const seatDetailMatches = (detail: Record<string, unknown>, price: number, passengerId: number): boolean =>
	detail.class === '2' && closeMoney(finiteNumber(detail.price) ?? Number.NaN, price) &&
	singlePassenger(detail.passengerIds, passengerId)

/** The optional seat price offered with a fare, proven for this one passenger. */
export const optionalSeatPrice = (raw: Record<string, unknown>, passengerId: number): number | null => {
	const reservation = objectValue(raw.reservation)
	const price = finiteNumber(reservation?.price)
	if (reservation?.isSelected !== false || reservation.isChangeable !== true) {
		return null
	}
	const details = objectArray(reservation.details)
	const detail = details.length === 1 ? details[0] : null
	if (price === null || price < 0 || !detail) {
		return null
	}
	return seatDetailMatches(detail, price, passengerId) ? price : null
}

const passengerPriceMatches = (value: unknown, expected: ProductExpectation): boolean => {
	const prices = objectArray(value)
	const price = prices.length === 1 ? prices[0] : null
	const amount = finiteNumber(price?.price)
	if (amount === null || !closeMoney(amount, expected.amount)) {
		return false
	}
	return price?.passengerId === expected.passengerId && price.ticketState === 'NONE'
}

const soldByOebb = (value: unknown): boolean => {
	const owners = objectArray(value)
	return owners.length === 1 && stringValue(owners[0]?.nameShort) === OEBB_NAME
}

/** Every proof one ticket product must carry, in the order the shop's fields are read. */
const PRODUCT_PROOFS: ReadonlyArray<(product: Record<string, unknown>, expected: ProductExpectation) => boolean> = [
	product => product.class === '2' && product.trafficType === 'ONEWAY',
	(product, expected) => closeMoney(finiteNumber(product.price) ?? Number.NaN, expected.amount),
	product => emptyArray(product.relevantReductions),
	(product, expected) => singlePassenger(product.passengerIds, expected.passengerId),
	product => objectArray(product.scopes).length === 1,
	(product, expected) => passengerPriceMatches(product.passengerPriceDetails, expected),
	product => soldByOebb(product.owners),
]

export const productFareName = (product: Record<string, unknown>, expected: ProductExpectation): string | null => {
	const name = objectValue(product.name)
	const fareName = stringValue(name?.de) ?? stringValue(name?.en)
	if (!fareName || !SAFE_TEXT.test(fareName)) {
		return null
	}
	return PRODUCT_PROOFS.every(check => check(product, expected)) ? fareName : null
}

const nonFlexPropertiesMatch = (properties: FareProperties, leg: OebbExactLegEvidence): boolean =>
	titleKey(properties.cancellation) === 'cancellationnotpossible' &&
	titleKey(properties.validity) === 'depdateandtimecannotbechanged' &&
	validityNamesTimes(properties.validity, leg) && textKey(properties.rides) === rideName(leg)

const flexValidityText = (text: string): boolean =>
	/^valid from /i.test(text) && text.includes('00:00') && text.includes('23:59')

const freeChoiceOfTrains = (rides: Record<string, unknown>): boolean =>
	titleKey(rides) === 'transportscanbeselected' && textKey(rides) === 'freechoiceofthemeansoftransport'

const flexPropertiesMatch = (properties: FareProperties): boolean =>
	titleKey(properties.cancellation).startsWith('cancellationfreeofchargeuntil') &&
	titleKey(properties.validity) === 'depdateandtimecanbeselected' &&
	flexValidityText(englishText(properties.validity.text)) && freeChoiceOfTrains(properties.rides)

const FLEXIBILITY_RULES: Readonly<Record<Flexibility, {
	matches: (properties: FareProperties, leg: OebbExactLegEvidence) => boolean
	terms: () => SellerFareTerms
}>> = {
	'NON-FLEX': { matches: nonFlexPropertiesMatch, terms: nonFlexTerms },
	FLEX: { matches: flexPropertiesMatch, terms: flexTerms },
}

export const fareTerms = (
	product: Record<string, unknown>,
	flexibility: Flexibility,
	leg: OebbExactLegEvidence,
): SellerFareTerms | null => {
	const cancellation = property(product.properties, 'CANCELABILITY')
	const validity = property(product.properties, 'VALIDITY')
	const rides = property(product.properties, 'RIDES')
	if (!cancellation || !validity || !rides) {
		return null
	}
	const rule = FLEXIBILITY_RULES[flexibility]
	return rule.matches({ cancellation, validity, rides }, leg) ? rule.terms() : null
}
