import type { OebbExactFareContext, OebbFareWithoutBooking } from './seller-oebb.js'
import { rawFare, safeText, type RawFareEvidence } from './seller-oebb-checkout-raw.js'
import type { OebbCheckoutHandoff, OebbCheckoutLeg, OebbWebInput } from './seller-oebb-checkout-store.js'
import { fareTermsKnown } from './seller-oebb-evidence.js'
import { OEBB_SELLER_ID, sameTrain, validStation } from './seller-oebb-values.js'

type LegSchedule = Pick<OebbCheckoutLeg, 'departure' | 'arrival' | 'trainCategory' | 'trainNumber'>

/** The shop's local API time for an instant, or null when the instant is not a real date. */
export const localApiInstant = (instant: string): string | null => {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(instant)
	return match && Number.isFinite(Date.parse(instant)) ? `${match[1]}.000` : null
}

const contextStationsValid = (context: OebbExactFareContext): boolean =>
	[context.origin, context.destination, context.leg.origin, context.leg.destination].every(validStation) &&
	context.origin.eva === context.leg.origin.eva &&
	context.destination.eva === context.leg.destination.eva

export const webInput = (context: OebbExactFareContext): OebbWebInput | null => {
	const departure = localApiInstant(context.leg.departure)
	const arrival = localApiInstant(context.leg.arrival)
	if (!contextStationsValid(context) || !departure || !arrival) {
		return null
	}
	if (departure.slice(0, 10) !== context.request.isoDay || !safeText(context.leg.trainCategory) ||
		!safeText(context.leg.trainNumber)) {
		return null
	}
	return {
		origin: { ...context.origin },
		destination: { ...context.destination },
		isoDay: context.request.isoDay,
		departure,
		arrival,
		trainCategory: context.leg.trainCategory,
		trainNumber: context.leg.trainNumber,
	}
}

export const providerId = (identifiers: readonly string[]): string | null => {
	const prefix = `${OEBB_SELLER_ID}:`
	const value = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return value && /^\d{1,9}$/.test(value) ? value : null
}

export const handoffFrom = (
	context: OebbExactFareContext,
	fare: RawFareEvidence,
): OebbCheckoutHandoff | null => {
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const [leg] = fare.legs
	if (!originId || !destinationId) {
		return null
	}
	return {
		kind: 'ticket',
		originId,
		destinationId,
		isoDay: context.request.isoDay,
		origin: { ...context.origin },
		destination: { ...context.destination },
		leg: { ...leg },
		fareId: fare.fareId,
		fareName: fare.fareName,
		flexibility: fare.flexibility,
		amountEur: fare.total.amount,
		optionalSeatPriceEur: fare.optionalSeatPriceEur,
	}
}

const sameSchedule = (leg: LegSchedule, expected: LegSchedule): boolean =>
	leg.departure === expected.departure && leg.arrival === expected.arrival && sameTrain(leg, expected)

/** A directly resolved fare that matches this context exactly, ready for a handoff. */
const exactFareProof = (
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
): RawFareEvidence | null => {
	const parsed = rawFare(fare)
	const expected = webInput(context)
	if (!parsed || !expected || !fareTermsKnown(fare.flexibility, fare.terms)) {
		return null
	}
	const [leg] = parsed.legs
	const sameEnds = leg.originEva === context.origin.eva && leg.destinationEva === context.destination.eva
	return sameEnds && sameSchedule(leg, expected) ? parsed : null
}

/** The ticket handoff for a directly resolved fare, or null when it is not exact. */
export const exactFareHandoff = (
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
): OebbCheckoutHandoff | null => {
	const proof = exactFareProof(context, fare)
	return proof ? handoffFrom(context, proof) : null
}
