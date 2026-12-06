import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	MAV_SELLER_ID, type MavExactBookingContext, type MavExactBookingLink,
	type MavExactBookingResolver,
} from './seller-mav.js'
import { checkoutHandoff } from './seller-mav-checkout-handoff.js'
import { normalizedTrain, type MavCheckoutLegProof } from './seller-mav-checkout-route.js'
import {
	MAV_BOOTSTRAP_BODY, MAV_LOGIN_BODY, MAV_OFFERS_BODY, MAV_RESERVATION_BODY, pageScript,
} from './seller-mav-checkout-scripts.js'
import {
	createHandoffClaims, createOneUseHandoffStore, storeAutomatedHandoffLink,
	type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'

const MAV_WEB_ORIGIN = 'https://jegy.mav.hu'
const MAV_ENTRY_URL = `${MAV_WEB_ORIGIN}/`

type MavPage = 'entry' | 'reservation' | 'offers' | 'login'

/** Every page the prepared checkout may visit, with its exact query. */
const MAV_PAGES: ReadonlyArray<{ page: MavPage, path: string, query: Readonly<Record<string, string>> }> = [
	{ page: 'entry', path: '/', query: {} },
	{
		page: 'reservation',
		path: '/jegy/szeretne-helyetfoglalni',
		query: { step: '2', placeReservationNeeded: 'false' },
	},
	{ page: 'offers', path: '/jegy/ajanlatok', query: { step: '5' } },
	{
		page: 'login',
		path: '/bejelentkezes',
		query: { ticketPurchaseInProgress: 'true', redirect: '/jegy/ajanlatok?step=5' },
	},
]

const PAGE_BODIES: Readonly<Record<MavPage, string>> = {
	entry: MAV_BOOTSTRAP_BODY,
	reservation: MAV_RESERVATION_BODY,
	offers: MAV_OFFERS_BODY,
	login: MAV_LOGIN_BODY,
}

/** Sanitized proof retained only until the user opens this exact fare. */
export interface MavCheckoutHandoff {
	sessionId: string
	originId: string
	destinationId: string
	isoDay: string
	firstDeparture: string
	lastArrival: string
	travelReturnDate: string
	fareId: string
	fareName: string
	checkoutHuf: number
	nativeEur: number
	legs: readonly MavCheckoutLegProof[]
}

export type MavCheckoutHandoffStore = OneUseHandoffStore<MavCheckoutHandoff>

export type MavCheckoutHandoffStoreOptions = OneUseHandoffStoreOptions

type SellerStation = NonNullable<MavExactBookingContext['request']['itinerary']['legs'][number]['origin']>
type SellerLeg = MavExactBookingContext['request']['itinerary']['legs'][number]

/** Bounded one-use memory: opaque M\u00c1V route data never enters a URL or durable storage. */
export const createMavCheckoutHandoffStore = (
	options: MavCheckoutHandoffStoreOptions = {},
): MavCheckoutHandoffStore =>
	createOneUseHandoffStore<MavCheckoutHandoff>(options, 'Invalid MAV checkout store bounds')

const withMavId = (identity: SellerStation, code: string): SellerStation => ({
	...identity,
	identifiers: [
		...identity.identifiers.filter(identifier => !identifier.startsWith(`${MAV_SELLER_ID}:`)),
		`${MAV_SELLER_ID}:${code}`,
	],
})

const withMavLegIds = (leg: SellerLeg, proof: MavCheckoutLegProof | undefined): SellerLeg => {
	if (!proof || !leg.origin || !leg.destination) {
		return leg
	}
	return {
		...leg,
		origin: withMavId(leg.origin, proof.originId),
		destination: withMavId(leg.destination, proof.destinationId),
	}
}

/** Convert a verified M\u00c1V quote into a one-use internal automated checkout. */
export const createMavAutomatedBookingResolver = (
	store: MavCheckoutHandoffStore,
): MavExactBookingResolver => async (context): Promise<MavExactBookingLink | null> => {
	const handoff = checkoutHandoff(context)
	if (!handoff) {
		return null
	}
	const request = {
		...context.request,
		origin: withMavId(context.request.origin, handoff.originId),
		destination: withMavId(context.request.destination, handoff.destinationId),
		itinerary: {
			legs: context.request.itinerary.legs.map((leg, index) => withMavLegIds(leg, handoff.legs[index])),
		},
	}
	return storeAutomatedHandoffLink(store, handoff, {
		sellerId: MAV_SELLER_ID,
		request,
		fareId: handoff.fareId,
		fareName: handoff.fareName,
	})
}

const parsedUrl = (rawUrl: string): URL | null => {
	try {
		return new URL(rawUrl)
	} catch {
		return null
	}
}

/** The root page has no query at all; other pages carry exactly their expected parameters. */
const queryMatches = (url: URL, query: Readonly<Record<string, string>>): boolean => {
	const expected = Object.entries(query)
	if (expected.length === 0) {
		return url.search === ''
	}
	return url.searchParams.size === expected.length &&
		expected.every(([key, value]) => url.searchParams.get(key) === value)
}

const exactMavPage = (rawUrl: string): MavPage | null => {
	const url = parsedUrl(rawUrl)
	if (url?.protocol !== 'https:' || url.origin !== MAV_WEB_ORIGIN || url.hash) {
		return null
	}
	return MAV_PAGES.find(candidate => candidate.path === url.pathname && queryMatches(url, candidate.query))
		?.page ?? null
}

const stateIdentityMatches = (handoff: MavCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.providerId === MAV_SELLER_ID && state.handoffToken !== undefined &&
	state.originId === handoff.originId && state.destinationId === handoff.destinationId

const stateFareMatches = (handoff: MavCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.isoDay === handoff.isoDay && state.travelClass === 'second' &&
	state.fareId === handoff.fareId && state.fareName === handoff.fareName

const legMatchesProof = (
	leg: AutomatedSellerCheckoutState['legs'][number],
	expected: MavCheckoutLegProof | undefined,
): boolean => {
	if (!expected) {
		return false
	}
	const placeAndTimeMatch = leg.originId === expected.originId &&
		leg.destinationId === expected.destinationId &&
		leg.departure === expected.departure && leg.arrival === expected.arrival
	return placeAndTimeMatch && normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory) &&
		leg.trainNumber === expected.trainNumber
}

const stateLegsMatch = (handoff: MavCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.legs.length === handoff.legs.length &&
	state.legs.every((leg, index) => legMatchesProof(leg, handoff.legs[index]))

const handoffMatchesState = (
	handoff: MavCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean =>
	stateIdentityMatches(handoff, state) && stateFareMatches(handoff, state) && stateLegsMatch(handoff, state)

/** Trusted local M\u00c1V flow. It reveals only a prepared official checkout after every proof agrees. */
export const createMavSellerCheckoutFlow = (store: MavCheckoutHandoffStore): SellerCheckoutFlow => {
	const claims = createHandoffClaims(store, handoffMatchesState)
	return {
		providerId: MAV_SELLER_ID,
		title: 'M\u00c1V',
		persistWebViewData: true,
		entryUrl: () => MAV_ENTRY_URL,
		allowsUrl: url => exactMavPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactMavPage(url)
			const handoff = claims.claim(state)
			const token = state.handoffToken
			if (!page || !handoff || !token) {
				return sellerCheckoutErrorScript(MAV_SELLER_ID, 'MAV-Buchungsdaten sind abgelaufen')
			}
			return pageScript(handoff, token, PAGE_BODIES[page])
		},
		isReadyUrl: url => exactMavPage(url) === 'login',
		finish: state => {
			claims.release(state)
		},
	}
}
