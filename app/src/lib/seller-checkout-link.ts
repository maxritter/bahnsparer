import type { SellerBookingLink, SellerQuoteRequest } from './seller-quotes.js'

const CHECKOUT_SCHEME = 'bahnsparer-seller:'
const MAX_LINK_LENGTH = 12_000
const TOKEN = /^[A-Za-z0-9._:@+ -]{1,180}$/
const HANDOFF_TOKEN = /^[A-Fa-f0-9]{64}$/
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

export interface AutomatedSellerCheckoutLeg {
	originId: string
	destinationId: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** Provider-neutral state a trusted local WebView flow must reproduce exactly. */
export interface AutomatedSellerCheckoutState {
	version: 1
	providerId: string
	originId: string
	destinationId: string
	isoDay: string
	travelClass: 'first' | 'second'
	fareId: string
	fareName: string
	legs: AutomatedSellerCheckoutLeg[]
	/** One-use lookup key for provider state that must never be serialized into the link. */
	handoffToken?: string
}

const providerId = (identifiers: readonly string[], provider: string): string | null => {
	const prefix = `${provider}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && TOKEN.test(found) ? found : null
}

const token = (value: string): string | null => {
	const trimmed = value.trim()
	return TOKEN.test(trimmed) ? trimmed : null
}

const record = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const hasOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
	Object.keys(value).every(key => allowed.includes(key))

const matches = (pattern: RegExp, value: unknown): boolean =>
	typeof value === 'string' && pattern.test(value)

const LEG_KEYS = [
	'originId', 'destinationId', 'departure', 'arrival', 'trainCategory', 'trainNumber',
] as const
const LEG_TOKEN_KEYS = ['originId', 'destinationId', 'trainCategory', 'trainNumber'] as const
const LEG_INSTANT_KEYS = ['departure', 'arrival'] as const
const STATE_KEYS = [
	'version', 'providerId', 'originId', 'destinationId', 'isoDay', 'travelClass',
	'fareId', 'fareName', 'legs', 'handoffToken',
] as const
const STATE_TOKEN_KEYS = ['providerId', 'originId', 'destinationId', 'fareId', 'fareName'] as const
const MAX_LEGS = 12

const legIsValid = (value: unknown): value is AutomatedSellerCheckoutLeg => {
	const leg = record(value)
	if (!leg || !hasOnlyKeys(leg, LEG_KEYS)) {
		return false
	}
	return LEG_TOKEN_KEYS.every(key => matches(TOKEN, leg[key])) &&
		LEG_INSTANT_KEYS.every(key => matches(ISO_INSTANT, leg[key]))
}

const travelClassIsValid = (value: unknown): boolean =>
	value === 'first' || value === 'second'

const legsAreValid = (value: unknown): boolean => {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LEGS) {
		return false
	}
	return value.every(legIsValid)
}

const handoffTokenIsValid = (value: unknown): boolean =>
	value === undefined || matches(HANDOFF_TOKEN, value)

const stateIsValid = (value: unknown): value is AutomatedSellerCheckoutState => {
	const state = record(value)
	if (!state || !hasOnlyKeys(state, STATE_KEYS)) {
		return false
	}
	if (state.version !== 1 || !STATE_TOKEN_KEYS.every(key => matches(TOKEN, state[key]))) {
		return false
	}
	return matches(/^\d{4}-\d{2}-\d{2}$/, state.isoDay) &&
		travelClassIsValid(state.travelClass) &&
		legsAreValid(state.legs) &&
		handoffTokenIsValid(state.handoffToken)
}

type SellerItineraryLeg = SellerQuoteRequest['itinerary']['legs'][number]

const stationId = (station: SellerItineraryLeg['origin'], provider: string): string | null =>
	providerId(station?.identifiers ?? [], provider)

const checkoutLeg = (leg: SellerItineraryLeg, provider: string): AutomatedSellerCheckoutLeg | null => {
	const originId = stationId(leg.origin, provider)
	const destinationId = stationId(leg.destination, provider)
	if (!originId || !destinationId || !leg.departure || !leg.arrival) {
		return null
	}
	const trainCategory = token(leg.trainCategory ?? '')
	const trainNumber = token(leg.trainNumber ?? '')
	if (!trainCategory || !trainNumber) {
		return null
	}
	return {
		originId,
		destinationId,
		departure: leg.departure,
		arrival: leg.arrival,
		trainCategory,
		trainNumber,
	}
}

const isCheckoutLeg = (leg: AutomatedSellerCheckoutLeg | null): leg is AutomatedSellerCheckoutLeg =>
	leg !== null

const checkoutLegs = (request: SellerQuoteRequest, provider: string): AutomatedSellerCheckoutLeg[] | null => {
	const legs = request.itinerary.legs
		.filter(leg => leg.mode !== 'walking')
		.map(leg => checkoutLeg(leg, provider))
	return legs.every(isCheckoutLeg) ? legs : null
}

interface CheckoutIdentity {
	providerId: string
	originId: string
	destinationId: string
	fareId: string
	fareName: string
}

const checkoutIdentity = (
	provider: string,
	request: SellerQuoteRequest,
	fareId: string,
	fareName: string,
): CheckoutIdentity | null => {
	const originId = providerId(request.origin.identifiers, provider)
	const destinationId = providerId(request.destination.identifiers, provider)
	if (!originId || !destinationId) {
		return null
	}
	const cleanProvider = token(provider)
	const cleanFareId = token(fareId)
	const cleanFareName = token(fareName)
	if (!cleanProvider || !cleanFareId || !cleanFareName) {
		return null
	}
	return {
		providerId: cleanProvider,
		originId,
		destinationId,
		fareId: cleanFareId,
		fareName: cleanFareName,
	}
}

/** Construct the exact internal handoff consumed by the installed provider WebView. */
export const createAutomatedSellerBookingLink = (
	provider: string,
	request: SellerQuoteRequest,
	fareId: string,
	fareName: string,
	handoffToken?: string,
): SellerBookingLink | null => {
	const identity = checkoutIdentity(provider, request, fareId, fareName)
	const legs = checkoutLegs(request, provider)
	if (!identity || !legs) {
		return null
	}
	const state: AutomatedSellerCheckoutState = {
		version: 1,
		providerId: identity.providerId,
		originId: identity.originId,
		destinationId: identity.destinationId,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
		fareId: identity.fareId,
		fareName: identity.fareName,
		legs,
		...(handoffToken === undefined ? {} : { handoffToken }),
	}
	if (!stateIsValid(state)) {
		return null
	}
	const href = `${CHECKOUT_SCHEME}//open?state=${encodeURIComponent(JSON.stringify(state))}`
	return href.length <= MAX_LINK_LENGTH ? { href, precision: 'fare' } : null
}

/** Parse only trusted, bounded state; remote pages never supply automation code. */
export const parseAutomatedSellerCheckoutLink = (href: string): AutomatedSellerCheckoutState | null => {
	if (href.length > MAX_LINK_LENGTH || !href.startsWith(`${CHECKOUT_SCHEME}//open?state=`)) {
		return null
	}
	const encoded = href.slice(`${CHECKOUT_SCHEME}//open?state=`.length)
	let parsed: unknown
	try {
		parsed = JSON.parse(decodeURIComponent(encoded)) as unknown
	} catch {
		return null
	}
	return stateIsValid(parsed) ? parsed : null
}
