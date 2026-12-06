import type {
	OebbExactFareContext, OebbExactLegEvidence, OebbFareWithoutBooking, OebbReservationOnlyEvidence,
} from './seller-oebb.js'
import { exactReturnedLegs, type ExactConnection } from './seller-oebb-legs.js'
import { fareTerms, optionalSeatPrice, productFareName } from './seller-oebb-products.js'
import { exactOfferSection, parsedReservationOnly } from './seller-oebb-sections.js'
import {
	FARE_ID, closeMoney, emptyArray, english, finiteNumber, isPresent, objectArray, objectValue, positive,
	stringValue, type Flexibility,
} from './seller-oebb-values.js'

/** Everything a fare must agree with besides its own payload. */
interface FareScope {
	connection: ExactConnection
	context: OebbExactFareContext
	passengerId: number
	price: number
}

interface FareInput {
	connectionId: string
	leg: OebbExactLegEvidence
	passengerId: number
	price: number
	reservationOnly: OebbReservationOnlyEvidence
}

interface FareBasics {
	flexibility: Flexibility
	fareId: string
	amount: number
}

const isFlexibility = (value: string | null): value is Flexibility => value === 'NON-FLEX' || value === 'FLEX'

const fareBasics = (raw: Record<string, unknown>, price: number): FareBasics | null => {
	const flexibility = stringValue(raw.flexibility) ?? english(raw.flexibility)
	const fareId = stringValue(raw.id)
	const amount = finiteNumber(raw.price)
	if (!isFlexibility(flexibility) || !fareId || !FARE_ID.test(fareId)) {
		return null
	}
	if (!positive(amount) || !closeMoney(amount, price)) {
		return null
	}
	return raw.registrationRequired === false && emptyArray(raw.relevantReductions)
		? { flexibility, fareId, amount }
		: null
}

const parsedFare = (value: unknown, input: FareInput): OebbFareWithoutBooking | null => {
	const raw = objectValue(value)
	const basics = raw ? fareBasics(raw, input.price) : null
	const products = objectArray(raw?.products)
	const product = products.length === 1 ? products[0] : null
	const optionalSeatPriceEur = raw ? optionalSeatPrice(raw, input.passengerId) : null
	if (!basics || !product || optionalSeatPriceEur === null) {
		return null
	}
	const fareName = productFareName(product, { amount: basics.amount, passengerId: input.passengerId })
	const terms = fareTerms(product, basics.flexibility, input.leg)
	if (!fareName || !terms) {
		return null
	}
	return {
		connectionId: input.connectionId,
		fareId: basics.fareId,
		fareName,
		flexibility: basics.flexibility,
		total: { amount: basics.amount, currency: 'EUR' },
		legs: [input.leg],
		terms,
		optionalSeatPriceEur,
		reservationOnly: input.reservationOnly,
	}
}

export const parseOfferFares = (value: unknown, scope: FareScope): OebbFareWithoutBooking[] | null => {
	const { context } = scope
	const offer = exactOfferSection(value, context, sections => exactReturnedLegs(sections, context))
	const reservationOnly = offer ? parsedReservationOnly(offer.section.reservationOnly, offer.returnedLeg) : null
	if (!offer || !reservationOnly) {
		return null
	}
	const classes = objectArray(offer.section.travelClasses)
		.filter(item => item?.class === '2' && item.isSelected === true)
	const offers = classes.length === 1 ? classes[0]?.offers : undefined
	if (!Array.isArray(offers)) {
		return null
	}
	const input: FareInput = {
		connectionId: scope.connection.id,
		leg: offer.returnedLeg,
		passengerId: scope.passengerId,
		price: scope.price,
		reservationOnly,
	}
	return offers.map(fare => parsedFare(fare, input)).filter(isPresent)
}
