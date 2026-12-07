// Flix as an `OperatorProvider`.
//
// A thin adapter over `flix-api` and `flix-route`, which keep the measured Flix
// specifics. Everything provider-shaped lives here, so another operator is a
// sibling file plus one line in `operator-registry.ts`.

import { createFlixApi, flixShopLink, type FlixApi, type FlixParty, type FlixTrip } from './flix-api.js'
import { resolveCorridor, type FlixCorridor } from './flix-route.js'
import { isFlixLeg } from './flix-db-fares.js'
import { FLIX_ID } from './flix-train-match.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export { FLIX_ID }

interface FlixRoute extends OperatorRoute {
	readonly corridor: FlixCorridor
}

const FIRST_CLASS: OperatorBlocker = 'first-class'
const ROUTE_DAY = 'route-day'

export const flixParty = (options: FareOptions): { party: FlixParty } | { blocker: OperatorBlocker } => {
	if (options.firstClass) {
		return { blocker: FIRST_CLASS }
	}
	let adults = 0
	for (const traveller of options.travellers) {
		if (traveller.type !== 'ERWACHSENER') {
			return { blocker: 'party' }
		}
		adults++
	}
	return adults > 0 ? { party: { adults } } : { blocker: 'party' }
}

const isFlixRoute = (route: OperatorRoute): route is FlixRoute =>
	route.providerId === FLIX_ID

const serves = (origin: Station, destination: Station): OperatorRoute | null => {
	const corridor = resolveCorridor(origin, destination)
	if (!corridor) {
		return null
	}
	const route: FlixRoute = { providerId: FLIX_ID, corridor }
	return route
}

const blocks = (options: FareOptions): OperatorBlocker | null => {
	const party = flixParty(options)
	if ('blocker' in party) {
		// `partial-fare` is a property of the DB side, not of this provider,
		// so it never reaches here.
		return party.blocker === FIRST_CLASS ? FIRST_CLASS : 'party'
	}
	return null
}

const blockReason = (_options: FareOptions, blocker: OperatorBlocker): string =>
	blocker === FIRST_CLASS
		? 'Flix liefert hier keinen vollst\u00e4ndig vergleichbaren Preis f\u00fcr die 1. Klasse.'
		: 'Die nachgewiesene Preisabfrage unterst\u00fctzt derzeit nur Erwachsene.'

const operatorTrip = (trip: FlixTrip): OperatorTrip => ({
	id: trip.id,
	providerId: FLIX_ID,
	operator: trip.operators.length > 0 ? trip.operators.join(' + ') : 'FlixTrain',
	departure: trip.departure,
	arrival: trip.arrival,
	durationMs: trip.durationMs,
	price: trip.price,
	changes: trip.changes,
	departureStation: trip.departureStation,
	arrivalStation: trip.arrivalStation,
	departureStopId: trip.departureStopId,
	arrivalStopId: trip.arrivalStopId,
	...(trip.flixTrain && { flixTrain: trip.flixTrain }),
})

const tripStops = (trip: OperatorTrip | undefined): { from: string, to: string } | undefined =>
	trip?.departureStopId && trip.arrivalStopId
		? { from: trip.departureStopId, to: trip.arrivalStopId }
		: undefined

const bookingLink = (
	route: OperatorRoute,
	isoDay: string,
	options: FareOptions,
	trip?: OperatorTrip,
): OperatorBookingLink => {
	if (!isFlixRoute(route)) {
		return { href: '', precision: ROUTE_DAY }
	}
	const party = flixParty(options)
	const adults = 'party' in party ? party.party.adults : 1
	return {
		href: flixShopLink({ from: route.corridor.from.id, to: route.corridor.to.id }, isoDay, { adults }, tripStops(trip)),
		precision: ROUTE_DAY,
	}
}

export const createFlixProvider = (transport: Transport, api: FlixApi = createFlixApi({ transport })): OperatorProvider => ({
	id: FLIX_ID,
	// The fallback label only. Every trip carries the brand actually running it,
	// because half of them are not FlixTrain.
	name: 'FlixTrain',
	matchesLeg: isFlixLeg,
	serves,
	blocks,
	blockReason,

	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		if (!isFlixRoute(route)) {
			return []
		}
		const party = flixParty(options)
		if ('blocker' in party) {
			return []
		}
		const day = await api.trainDay(route.corridor.from.id, route.corridor.to.id, isoDay, party.party)
		return day.trips.map(operatorTrip)
	},

	bookingLink,
})
