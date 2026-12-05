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

const legIsValid = (value: unknown): value is AutomatedSellerCheckoutLeg => {
	const leg = record(value)
	return Boolean(leg && hasOnlyKeys(leg, [
		'originId', 'destinationId', 'departure', 'arrival', 'trainCategory', 'trainNumber',
	]) &&
		typeof leg.originId === 'string' && TOKEN.test(leg.originId) &&
		typeof leg.destinationId === 'string' && TOKEN.test(leg.destinationId) &&
		typeof leg.departure === 'string' && ISO_INSTANT.test(leg.departure) &&
		typeof leg.arrival === 'string' && ISO_INSTANT.test(leg.arrival) &&
		typeof leg.trainCategory === 'string' && TOKEN.test(leg.trainCategory) &&
		typeof leg.trainNumber === 'string' && TOKEN.test(leg.trainNumber))
}

const stateIsValid = (value: unknown): value is AutomatedSellerCheckoutState => {
	const state = record(value)
	if (!state || !hasOnlyKeys(state, [
		'version', 'providerId', 'originId', 'destinationId', 'isoDay', 'travelClass',
		'fareId', 'fareName', 'legs', 'handoffToken',
	])) return false
	return state.version === 1 &&
		typeof state.providerId === 'string' && TOKEN.test(state.providerId) &&
		typeof state.originId === 'string' && TOKEN.test(state.originId) &&
		typeof state.destinationId === 'string' && TOKEN.test(state.destinationId) &&
		typeof state.isoDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.isoDay) &&
		(state.travelClass === 'first' || state.travelClass === 'second') &&
		typeof state.fareId === 'string' && TOKEN.test(state.fareId) &&
		typeof state.fareName === 'string' && TOKEN.test(state.fareName) &&
		Array.isArray(state.legs) && state.legs.length > 0 && state.legs.length <= 12 &&
		state.legs.every(legIsValid) &&
		(state.handoffToken === undefined ||
			(typeof state.handoffToken === 'string' && HANDOFF_TOKEN.test(state.handoffToken)))
}

/** Construct the exact internal handoff consumed by the installed provider WebView. */
export const createAutomatedSellerBookingLink = (
	provider: string,
	request: SellerQuoteRequest,
	fareId: string,
	fareName: string,
	handoffToken?: string,
): SellerBookingLink | null => {
	const originId = providerId(request.origin.identifiers, provider)
	const destinationId = providerId(request.destination.identifiers, provider)
	const cleanProvider = token(provider)
	const cleanFareId = token(fareId)
	const cleanFareName = token(fareName)
	if (!originId || !destinationId || !cleanProvider || !cleanFareId || !cleanFareName) return null
	const legs: AutomatedSellerCheckoutLeg[] = []
	for (const leg of request.itinerary.legs) {
		if (leg.mode === 'walking') continue
		const origin = leg.origin && providerId(leg.origin.identifiers, provider)
		const destination = leg.destination && providerId(leg.destination.identifiers, provider)
		const category = leg.trainCategory && token(leg.trainCategory)
		const number = leg.trainNumber && token(leg.trainNumber)
		if (!origin || !destination || !leg.departure || !leg.arrival || !category || !number) return null
		legs.push({
			originId: origin,
			destinationId: destination,
			departure: leg.departure,
			arrival: leg.arrival,
			trainCategory: category,
			trainNumber: number,
		})
	}
	const state: AutomatedSellerCheckoutState = {
		version: 1,
		providerId: cleanProvider,
		originId,
		destinationId,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
		fareId: cleanFareId,
		fareName: cleanFareName,
		legs,
		...(handoffToken === undefined ? {} : { handoffToken }),
	}
	if (!stateIsValid(state)) return null
	const href = `${CHECKOUT_SCHEME}//open?state=${encodeURIComponent(JSON.stringify(state))}`
	return href.length <= MAX_LINK_LENGTH ? { href, precision: 'fare' } : null
}

/** Parse only trusted, bounded state; remote pages never supply automation code. */
export const parseAutomatedSellerCheckoutLink = (href: string): AutomatedSellerCheckoutState | null => {
	if (href.length > MAX_LINK_LENGTH || !href.startsWith(`${CHECKOUT_SCHEME}//open?state=`)) return null
	const encoded = href.slice(`${CHECKOUT_SCHEME}//open?state=`.length)
	let parsed: unknown
	try {
		parsed = JSON.parse(decodeURIComponent(encoded)) as unknown
	} catch {
		return null
	}
	return stateIsValid(parsed) ? parsed : null
}
