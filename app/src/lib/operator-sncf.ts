import type { SellerStationIdentity } from './seller-match.js'
import {
	isCompleteSellerFareQuote, type SellerFareQuote, type SellerTravelClass,
} from './seller-quotes.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import {
	createSncfSellerProvider, type SncfExactBookingResolver, type SncfNormalizedProposal,
	type SncfOfferSource, type SncfSearchEvidence, type SncfSellerProviderOptions,
	type SncfStationRecord,
} from './seller-sncf.js'
import {
	candidateFrom, discoveryRequest,
	type SncfCandidate, type SncfDay, type SncfRoute,
} from './operator-sncf-candidates.js'
import { sncfBlocker as blocker, isSncfOperatedLeg } from './operator-sncf-eligibility.js'
import {
	resolveSncfOperatorRequestStation, resolveSncfOperatorReturnedStation,
	sncfOperatorRouteServed,
} from './operator-sncf-stations.js'
import type {
	OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station } from './types.js'

export const SNCF_OPERATOR_ID = 'sncf'

const SCAN_HANDOFF_TOKEN = '0'.repeat(64)
const SCAN_BOOKING: SncfExactBookingResolver = async context => {
	const link = createAutomatedSellerBookingLink(
		SNCF_OPERATOR_ID,
		context.request,
		context.fareId,
		context.linkFareName,
		SCAN_HANDOFF_TOKEN,
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

export interface SncfOperatorOptions {
	/** The strict BFF source backed by the resilient native/same-origin session factory. */
	source: SncfOfferSource
	resolveExactBooking?: SncfExactBookingResolver | null
	resolveRequestStation?: SncfSellerProviderOptions['resolveRequestStation']
	resolveReturnedStation?: SncfSellerProviderOptions['resolveReturnedStation']
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const isRoute = (route: OperatorRoute): route is SncfRoute => {
	const value = objectValue(route)
	return route.providerId === SNCF_OPERATOR_ID && value?.from !== undefined && value.to !== undefined
}

const stationIdentity = (station: Station): SellerStationIdentity => {
	const extId = (station.extId || station.id).replace(/@p=.*$/, '').trim()
	const base: SellerStationIdentity = {
		identifiers: [
			`eva:${extId}`,
			`db:${extId}`,
		],
		displayName: station.name,
	}
	const resolved = resolveSncfOperatorRequestStation(base)
	return resolved ? {
		...base,
		identifiers: [...base.identifiers, `sncf:${resolved.id}`],
	} : base
}

const replaySource = (
	base: SncfOfferSource,
	proposal: SncfNormalizedProposal,
	evidence: SncfSearchEvidence,
): SncfOfferSource => ({
	kind: base.kind,
	search: async () => ({ kind: 'success', proposals: [proposal], evidence }),
})

const routeOf = (
	origin: Station,
	destination: Station,
	identities: { originIdentity: SellerStationIdentity, destinationIdentity: SellerStationIdentity },
	stations: { from: SncfStationRecord, to: SncfStationRecord },
): SncfRoute => ({
	providerId: SNCF_OPERATOR_ID,
	origin,
	destination,
	...identities,
	...stations,
})

/** Everything a day search needs besides the route and the day. */
interface SncfSearchContext {
	source: SncfOfferSource
	resolveExactBooking: SncfExactBookingResolver
	resolveRequestStation: SncfSellerProviderOptions['resolveRequestStation']
	resolveReturnedStation: SncfSellerProviderOptions['resolveReturnedStation']
}

const preparedFareCheckout = (quote: SellerFareQuote): boolean =>
	quote.booking.precision === 'fare' && quote.booking.href.trim().length > 0

/** A complete euro fare with a prepared checkout, sold for one named operator. */
const presentableQuote = (quote: SellerFareQuote): boolean =>
	isCompleteSellerFareQuote(quote) && quote.total.currency === 'EUR' &&
	preparedFareCheckout(quote) && quote.operators.length === 1

const tripFrom = (route: SncfRoute, candidate: SncfCandidate, quote: SellerFareQuote): OperatorTrip => ({
	id: quote.id,
	providerId: SNCF_OPERATOR_ID,
	operator: quote.operators[0].name,
	departure: candidate.departure,
	arrival: candidate.arrival,
	durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
	price: quote.total.amount,
	changes: 0,
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: route.from.id,
	arrivalStopId: route.to.id,
	className: quote.fareName,
	booking: { href: quote.booking.href, precision: 'fare' },
	itinerary: quote.itinerary,
})

type CandidateQuotes = { kind: 'quotes', quotes: SellerFareQuote[] } | { kind: 'failure', code: string } | { kind: 'skip' }

const quoteCandidate = async (
	context: SncfSearchContext,
	candidate: SncfCandidate,
	travelClass: SellerTravelClass,
	evidence: SncfSearchEvidence,
): Promise<CandidateQuotes> => {
	const availability = candidate.proposal.availability[travelClass]
	if (availability === 'invalid') {
		return { kind: 'failure', code: 'incomplete-response' }
	}
	if (availability !== 'complete') {
		return { kind: 'skip' }
	}
	const seller = createSncfSellerProvider({
		source: replaySource(context.source, candidate.proposal, evidence),
		resolveRequestStation: context.resolveRequestStation,
		resolveReturnedStation: context.resolveReturnedStation,
		resolveExactBooking: context.resolveExactBooking,
	})
	const quoted = await seller.quotes(candidate.request)
	return quoted.kind === 'failure'
		? { kind: 'failure', code: quoted.failure.code }
		: { kind: 'quotes', quotes: quoted.quotes }
}

interface SncfSearchResult {
	candidates: SncfCandidate[]
	travelClass: SellerTravelClass
	evidence: SncfSearchEvidence
}

const searchCandidates = async (
	context: SncfSearchContext,
	route: SncfRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<SncfSearchResult | null> => {
	const request = discoveryRequest(route, isoDay, fareOptions)
	if (!request) {
		return null
	}
	const searched = await context.source.search({ request, origin: route.from, destination: route.to })
	if (searched.kind === 'failure') {
		throw new Error(`SNCF Connect -> ${searched.failure.code}`)
	}
	const day: SncfDay = {
		route,
		isoDay,
		travelClass: request.travelClass,
		fareOptions,
		resolveReturned: context.resolveReturnedStation,
	}
	const candidates = searched.proposals
		.map(proposal => candidateFrom(proposal, day))
		.filter((candidate): candidate is SncfCandidate => candidate !== null)
	return { candidates, travelClass: request.travelClass, evidence: searched.evidence }
}

/** Presentable quotes for one candidate, skipping fare ids already listed. */
const freshTrips = (
	route: SncfRoute,
	candidate: SncfCandidate,
	quotes: readonly SellerFareQuote[],
	seen: Set<string>,
): OperatorTrip[] => {
	const trips: OperatorTrip[] = []
	for (const quote of quotes) {
		if (!seen.has(quote.id) && presentableQuote(quote)) {
			seen.add(quote.id)
			trips.push(tripFrom(route, candidate, quote))
		}
	}
	return trips
}

const quotedTrips = async (
	context: SncfSearchContext,
	route: SncfRoute,
	{ candidates, travelClass, evidence }: SncfSearchResult,
): Promise<OperatorTrip[]> => {
	const trips: OperatorTrip[] = []
	const seen = new Set<string>()
	const technicalFailures: string[] = []
	for (const candidate of candidates) {
		const quoted = await quoteCandidate(context, candidate, travelClass, evidence)
		if (quoted.kind === 'failure') {
			technicalFailures.push(quoted.code)
		}
		if (quoted.kind === 'quotes') {
			trips.push(...freshTrips(route, candidate, quoted.quotes, seen))
		}
	}
	if (trips.length === 0 && candidates.length > 0 &&
		technicalFailures.length === candidates.length) {
		throw new Error(`SNCF Connect -> ${technicalFailures[0] ?? 'incomplete-response'}`)
	}
	return trips
}

const dayTrips = async (
	context: SncfSearchContext,
	route: SncfRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	const searched = await searchCandidates(context, route, isoDay, fareOptions)
	return searched ? quotedTrips(context, route, searched) : []
}

/** Scan prices carry no one-use checkout. */
const withoutBooking = (trips: OperatorTrip[]): OperatorTrip[] =>
	trips.map(trip => ({ ...trip, booking: undefined }))

const preparedBooking = (trip: OperatorTrip | undefined): OperatorBookingLink =>
	trip?.providerId === SNCF_OPERATOR_ID && trip.booking
		? trip.booking
		: { href: '', precision: 'fare' }

/** Create SNCF Connect as an opened-day journey seller with fare-bound handoff. */
export const createSncfOperator = ({
	source,
	resolveExactBooking = null,
	resolveRequestStation = resolveSncfOperatorRequestStation,
	resolveReturnedStation = resolveSncfOperatorReturnedStation,
}: SncfOperatorOptions): OperatorProvider => ({
	id: SNCF_OPERATOR_ID,
	name: 'SNCF Connect',
	role: 'journey-seller',
	surfaces: { dayList: resolveExactBooking !== null, calendar: true, background: true },
	scanPolicy: { concurrency: 1, spacingMs: 12_000 },
	matchesLeg: isSncfOperatedLeg,
	serves (origin, destination) {
		const identities = {
			originIdentity: stationIdentity(origin),
			destinationIdentity: stationIdentity(destination),
		}
		const from = resolveRequestStation(identities.originIdentity)
		const to = resolveRequestStation(identities.destinationIdentity)
		return from && to && sncfOperatorRouteServed(from, to)
			? routeOf(origin, destination, identities, { from, to })
			: null
	},
	blocks: blocker,
	blockReason () {
		return 'SNCF Connect kann hier nur eine erwachsene Person ohne Rabattkarte oder Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		if (!resolveExactBooking || !isRoute(rawRoute) || blocker(fareOptions) !== null) {
			return []
		}
		const context = { source, resolveExactBooking, resolveRequestStation, resolveReturnedStation }
		return dayTrips(context, rawRoute, isoDay, fareOptions)
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createSncfOperator({
			source,
			resolveExactBooking: SCAN_BOOKING,
			resolveRequestStation,
			resolveReturnedStation,
		})
		return withoutBooking(await scanner.day(route, isoDay, fareOptions))
	},
	bookingLink: (_route, _isoDay, _fareOptions, trip) => preparedBooking(trip),
})
