import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import {
	isCompleteSellerFareQuote, type SellerQuoteRequest, type SellerTravelClass,
} from './seller-quotes.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import { sellerExplicitInstant } from './seller-request.js'
import {
	createSncfSellerProvider, type SncfExactBookingResolver, type SncfNormalizedProposal,
	type SncfOfferSource, type SncfSearchEvidence, type SncfSellerProviderOptions,
	type SncfStationRecord,
} from './seller-sncf.js'
import {
	resolveSncfOperatorRequestStation, resolveSncfOperatorReturnedStation,
	sncfOperatorRouteServed,
} from './operator-sncf-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Leg, Station } from './types.js'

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

interface SncfRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: SncfStationRecord
	to: SncfStationRecord
}

export interface SncfOperatorOptions {
	/** The strict BFF source backed by the resilient native/same-origin session factory. */
	source: SncfOfferSource
	resolveExactBooking?: SncfExactBookingResolver | null
	resolveRequestStation?: SncfSellerProviderOptions['resolveRequestStation']
	resolveReturnedStation?: SncfSellerProviderOptions['resolveReturnedStation']
}

interface SncfCandidate {
	proposal: SncfNormalizedProposal
	request: SellerQuoteRequest
	departure: string
	arrival: string
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const isRoute = (route: OperatorRoute): route is SncfRoute =>
	route.providerId === SNCF_OPERATOR_ID && objectValue(route)?.from !== undefined &&
	objectValue(route)?.to !== undefined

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

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) return false
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 30 && traveller.age <= 59)) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const blocker = (options: FareOptions): OperatorBlocker | null =>
	oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'

const discoveryItinerary = (
	origin: SellerStationIdentity,
	destination: SellerStationIdentity,
	isoDay: string,
): SellerItinerary | null => {
	const departure = sellerExplicitInstant(`${isoDay}T04:00:00`)
	const arrival = sellerExplicitInstant(`${isoDay}T04:01:00`)
	if (!departure || !arrival) return null
	return { legs: [{
		mode: 'rail',
		origin,
		destination,
		departure,
		arrival,
		trainCategory: 'TRAIN',
		trainNumber: 'DISCOVERY',
	}] }
}

const discoveryRequest = (
	route: SncfRoute,
	isoDay: string,
	options: FareOptions,
): SellerQuoteRequest | null => {
	const itinerary = discoveryItinerary(route.originIdentity, route.destinationIdentity, isoDay)
	if (!itinerary) return null
	return {
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		isoDay,
		travelClass: options.firstClass ? 'first' : 'second',
		travellers: options.travellers,
		bikeCarriage: false,
		itinerary,
	}
}

const returnedEndpointMatches = (
	label: string,
	expected: SellerStationIdentity,
	resolveReturned: SncfSellerProviderOptions['resolveReturnedStation'],
): boolean => {
	try {
		const returned = resolveReturned(label)
		if (!returned) return false
		return returned.identifiers.some(identifier => expected.identifiers.includes(identifier))
	} catch {
		return false
	}
}

const candidateFrom = (
	proposal: SncfNormalizedProposal,
	route: SncfRoute,
	isoDay: string,
	travelClass: SellerTravelClass,
	options: FareOptions,
	resolveReturned: SncfSellerProviderOptions['resolveReturnedStation'],
): SncfCandidate | null => {
	if (!proposal.bookable || proposal.partyCount !== options.travellers.length || proposal.legs.length !== 1) {
		return null
	}
	const leg = proposal.legs[0]
	if (!leg || leg.departureDay !== isoDay || !leg.trainCategory.trim() || !leg.trainNumber.trim() ||
		!returnedEndpointMatches(leg.originLabel, route.originIdentity, resolveReturned) ||
		!returnedEndpointMatches(leg.destinationLabel, route.destinationIdentity, resolveReturned)) return null
	const departure = sellerExplicitInstant(`${leg.departureDay}T${leg.departureTime}:00`)
	const arrival = sellerExplicitInstant(`${leg.arrivalDay}T${leg.arrivalTime}:00`)
	if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) return null
	const request: SellerQuoteRequest = {
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		isoDay,
		travelClass,
		travellers: options.travellers,
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: route.originIdentity,
			destination: route.destinationIdentity,
			departure,
			arrival,
			trainCategory: leg.trainCategory,
			trainNumber: leg.trainNumber,
		}] },
	}
	return { proposal, request, departure, arrival }
}

const replaySource = (
	base: SncfOfferSource,
	proposal: SncfNormalizedProposal,
	evidence: SncfSearchEvidence,
): SncfOfferSource => ({
	kind: base.kind,
	search: async () => ({ kind: 'success', proposals: [proposal], evidence }),
})

const isSncfOperatedLeg = (leg: Leg): boolean => {
	const category = leg.category?.trim().toLowerCase() ?? ''
	if (category === 'ice' || category === 'rhi') return false
	const isSncfTrain = category.includes('tgv') || category.includes('ouigo')
	const operator = leg.operator?.trim().toLowerCase() ?? ''
	return isSncfTrain && (operator.includes('sncf') || operator.includes('ouigo'))
}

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
		const originIdentity = stationIdentity(origin)
		const destinationIdentity = stationIdentity(destination)
		const from = resolveRequestStation(originIdentity)
		const to = resolveRequestStation(destinationIdentity)
		if (!from || !to || !sncfOperatorRouteServed(from, to)) return null
		return {
			providerId: SNCF_OPERATOR_ID,
			origin,
			destination,
			originIdentity,
			destinationIdentity,
			from,
			to,
		}
	},
	blocks: blocker,
	blockReason () {
		return 'SNCF Connect kann hier nur eine erwachsene Person ohne Rabattkarte oder Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		if (!resolveExactBooking) return []
		if (!isRoute(rawRoute) || blocker(fareOptions) !== null) return []
		const request = discoveryRequest(rawRoute, isoDay, fareOptions)
		if (!request) return []
		const searched = await source.search({
			request,
			origin: rawRoute.from,
			destination: rawRoute.to,
		})
		if (searched.kind === 'failure') throw new Error(`SNCF Connect -> ${searched.failure.code}`)
		const travelClass = request.travelClass
		const candidates = searched.proposals
			.map(proposal => candidateFrom(
				proposal,
				rawRoute,
				isoDay,
				travelClass,
				fareOptions,
				resolveReturnedStation,
			))
			.filter((candidate): candidate is SncfCandidate => candidate !== null)
		const trips: OperatorTrip[] = []
		const seen = new Set<string>()
		const technicalFailures: string[] = []
		for (const candidate of candidates) {
			if (candidate.proposal.availability[travelClass] === 'invalid') {
				technicalFailures.push('incomplete-response')
				continue
			}
			if (candidate.proposal.availability[travelClass] !== 'complete') continue
			const seller = createSncfSellerProvider({
				source: replaySource(source, candidate.proposal, searched.evidence),
				resolveRequestStation,
				resolveReturnedStation,
				resolveExactBooking,
			})
			const quoted = await seller.quotes(candidate.request)
			if (quoted.kind === 'failure') {
				technicalFailures.push(quoted.failure.code)
				continue
			}
			for (const quote of quoted.quotes) {
				if (seen.has(quote.id) || !isCompleteSellerFareQuote(quote) ||
					quote.total.currency !== 'EUR' || quote.booking.precision !== 'fare' ||
					quote.booking.href.trim().length === 0 || quote.operators.length !== 1) continue
				seen.add(quote.id)
				trips.push({
					id: quote.id,
					providerId: SNCF_OPERATOR_ID,
					operator: quote.operators[0]!.name,
					departure: candidate.departure,
					arrival: candidate.arrival,
					durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
					price: quote.total.amount,
					changes: 0,
					departureStation: rawRoute.origin.name,
					arrivalStation: rawRoute.destination.name,
					departureStopId: rawRoute.from.id,
					arrivalStopId: rawRoute.to.id,
					className: quote.fareName,
					booking: { href: quote.booking.href, precision: 'fare' },
					itinerary: quote.itinerary,
				})
			}
		}
		if (trips.length === 0 && candidates.length > 0 &&
			technicalFailures.length === candidates.length) {
			throw new Error(`SNCF Connect -> ${technicalFailures[0] ?? 'incomplete-response'}`)
		}
		return trips
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createSncfOperator({
			source,
			resolveExactBooking: SCAN_BOOKING,
			resolveRequestStation,
			resolveReturnedStation,
		})
		return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
			...trip,
			booking: undefined,
		}))
	},
	bookingLink (_route, _isoDay, _fareOptions, trip) {
		return trip?.providerId === SNCF_OPERATOR_ID && trip.booking
			? trip.booking
			: { href: '', precision: 'fare' }
	},
})
