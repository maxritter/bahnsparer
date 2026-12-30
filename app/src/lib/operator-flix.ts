// Flix as an `OperatorProvider`.
//
// A thin adapter over `flix-api` and `flix-route`, which keep the measured Flix
// specifics. Everything provider-shaped lives here, so another operator is a
// sibling file plus one line in `operator-registry.ts`.

import {
	createFlixApi, flixShopLink, type FlixApi, type FlixCapacity, type FlixParty, type FlixTrip,
} from './flix-api.js'
import { resolveCorridor, type FlixCorridor } from './flix-route.js'
import { isFlixLeg } from './flix-db-fares.js'
import { FLIX_ID } from './flix-train-match.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export { FLIX_ID }

/** Flix trip metadata attached at zero extra requests from `v4/search`. */
export interface FlixOperatorTrip extends OperatorTrip {
	availableSeats?: number
	availableBikeSlots?: number
	capacity?: FlixCapacity
	bikesAllowed?: boolean
	amenities?: string[]
	seatIncluded?: boolean
}

interface FlixRoute extends OperatorRoute {
	readonly corridor: FlixCorridor
}

const FIRST_CLASS: OperatorBlocker = 'first-class'
const ROUTE_DAY = 'route-day'

/**
 * Verified FlixTrain age bands (2026-12-30, flixtrain.de + flixtrain.de/agb):
 * - `ERWACHSENER` -> `adult`
 * - `KIND` (6-14) and `KLEINKIND` (0-5) -> `children` ("0 bis 14 Jahre" /
 *   "Kinder unter 15 Jahren"), ONLY when accompanied by at least one adult
 *   (AGB 3.2.1-3.2.2 restrict unaccompanied minors and under-6 travellers).
 * - `JUGENDLICHER` (15-26 crosses 18+ supervision rules), `SENIOR` (separate
 *   unverified `senior` API product key), and `HUND` (carrier-size dependent
 *   per AGB 14.2-14.3) stay fail-closed.
 */
export const flixParty = (options: FareOptions): { party: FlixParty } | { blocker: OperatorBlocker } => {
	if (options.firstClass) {
		return { blocker: FIRST_CLASS }
	}
	if (options.bikeCarriage) {
		return { blocker: 'party' }
	}
	let adults = 0
	let children = 0
	for (const traveller of options.travellers) {
		if (traveller.type === 'ERWACHSENER') {
			adults++
			continue
		}
		if (traveller.type === 'KIND' || traveller.type === 'KLEINKIND') {
			children++
			continue
		}
		return { blocker: 'party' }
	}
	if (adults === 0) {
		return { blocker: 'party' }
	}
	return { party: children > 0 ? { adults, children } : { adults } }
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

const blockReason = (options: FareOptions, blocker: OperatorBlocker): string => {
	if (blocker === FIRST_CLASS) {
		return 'Flix liefert hier keinen vollst\u00e4ndig vergleichbaren Preis f\u00fcr die 1. Klasse.'
	}
	if (options.bikeCarriage) {
		return 'FlixTrain liefert in dieser Abfrage keinen vollst\u00e4ndigen Fahrradpreis.'
	}
	return 'Die nachgewiesene Preisabfrage unterst\u00fctzt derzeit nur Erwachsene sowie begleitete Kinder bis 14 Jahre.'
}

const operatorTrip = (trip: FlixTrip): FlixOperatorTrip => ({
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
	...(trip.availableSeats !== undefined && { availableSeats: trip.availableSeats }),
	...(trip.availableBikeSlots !== undefined && { availableBikeSlots: trip.availableBikeSlots }),
	...(trip.capacity !== undefined && { capacity: trip.capacity }),
	...(trip.bikesAllowed !== undefined && { bikesAllowed: trip.bikesAllowed }),
	...(trip.amenities !== undefined && { amenities: trip.amenities }),
	...(trip.seatIncluded && { seatIncluded: true }),
	...(trip.flixTrain && { flixTrain: trip.flixTrain }),
	products: trip.includesRegionalPartner ? ['IR', 'REGIONAL'] : ['IR'],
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
	const resolved = flixParty(options)
	const party: FlixParty = 'party' in resolved ? resolved.party : { adults: 1 }
	return {
		href: flixShopLink({ from: route.corridor.from.id, to: route.corridor.to.id }, isoDay, party, tripStops(trip)),
		precision: ROUTE_DAY,
	}
}

export const createFlixProvider = (transport: Transport, api: FlixApi = createFlixApi({ transport })): OperatorProvider => ({
	id: FLIX_ID,
	// The fallback label only. Every trip carries the brand actually running it,
	// because half of them are not FlixTrain.
	name: 'FlixTrain',
	// DB classifies FlixTrain (FLX) as `produktGattung: IR` (measured 2026-12-06).
	products: ['IR'],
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
