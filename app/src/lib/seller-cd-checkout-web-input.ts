import type { CdFareEvidenceContext, CdSellerStation } from './seller-cd-types.js'
import {
	localParts, type CdChecked, type CdWebInput, type CdWebInputCheck, type CdWebInputRejection, type CdWebLeg,
	type LocalParts,
} from './seller-cd-checkout-input.js'
import { cdProviderId as providerId, cdWebLegs as webLegs } from './seller-cd-checkout-legs.js'

const webSearchName = (station: CdSellerStation): string => {
	if (station.webSearchName) {
		return station.webSearchName
	}
	const id = providerId(station)
	return id?.startsWith('80') ? `${station.searchName}; Germany` : station.searchName
}

/** Request-level limits after the route ends and first departure are known, checked in order. */
const REQUEST_RULES: ReadonlyArray<readonly [CdWebInputRejection, (context: CdFareEvidenceContext) => boolean]> = [
	['leg-count', context => context.request.itinerary.legs.length !== 1],
	['class', context => context.request.travelClass !== 'second'],
	['day', context => context.request.isoDay !== context.request.itinerary.legs[0]?.departure?.slice(0, 10)],
	['price', context => !Number.isSafeInteger(context.priceHellers) || context.priceHellers <= 0],
]

interface RequestBasics {
	originId: string
	destinationId: string
	departure: LocalParts
}

const requestBasics = (context: CdFareEvidenceContext): CdChecked<RequestBasics> => {
	const originId = providerId(context.route.origin)
	const destinationId = providerId(context.route.destination)
	if (!originId || !destinationId) {
		return { rejection: 'station-id' }
	}
	const first = context.request.itinerary.legs[0]
	if (!first) {
		return { rejection: 'first-leg' }
	}
	const departure = localParts(first.departure)
	if (!departure) {
		return { rejection: 'departure' }
	}
	const rule = REQUEST_RULES.find(([, rejects]) => rejects(context))
	return rule ? { rejection: rule[0] } : { value: { originId, destinationId, departure } }
}

const rejected = (rejection: CdWebInputRejection): CdWebInputCheck => ({ input: null, rejection })

const endpointsMatch = (legs: readonly CdWebLeg[], basics: RequestBasics): boolean =>
	legs[0]?.originId === basics.originId && legs.at(-1)?.destinationId === basics.destinationId

/** The exact single-train web search input, or the first reason CD's web flow cannot reproduce it. */
export const cdWebInputCheck = (context: CdFareEvidenceContext): CdWebInputCheck => {
	const basics = requestBasics(context)
	if ('rejection' in basics) {
		return rejected(basics.rejection)
	}
	const legs = webLegs(context)
	if ('rejection' in legs) {
		return rejected(legs.rejection)
	}
	if (!endpointsMatch(legs.value, basics.value)) {
		return rejected('endpoints')
	}
	const { route } = context
	return { input: {
		originId: basics.value.originId,
		destinationId: basics.value.destinationId,
		originSearchListId: route.origin.searchListId,
		destinationSearchListId: route.destination.searchListId,
		originSearchName: webSearchName(route.origin),
		destinationSearchName: webSearchName(route.destination),
		isoDay: context.request.isoDay,
		departureDate: basics.value.departure.date,
		departureTime: basics.value.departure.time,
		priceHellers: context.priceHellers,
		legs: legs.value,
	}, rejection: null }
}

export const cdWebInput = (context: CdFareEvidenceContext): CdWebInput | null => cdWebInputCheck(context).input
