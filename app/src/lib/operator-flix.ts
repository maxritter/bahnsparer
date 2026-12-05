// Flix as an `OperatorProvider`.
//
// A thin adapter over `flix-api` and `flix-route`, which keep the measured Flix
// specifics. Everything provider-shaped lives here, so another operator is a
// sibling file plus one line in `operator-registry.ts`.

import { createFlixApi, flixShopLink, type FlixApi, type FlixParty } from './flix-api.js'
import { resolveCorridor, type FlixCorridor } from './flix-route.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export const FLIX_ID = 'flix'

interface FlixRoute extends OperatorRoute {
	readonly corridor: FlixCorridor
}

export const flixParty = (options: FareOptions): { party: FlixParty } | { blocker: OperatorBlocker } => {
	if (options.firstClass) return { blocker: 'first-class' }
	let adults = 0
	for (const traveller of options.travellers) {
		if (traveller.type !== 'ERWACHSENER') return { blocker: 'party' }
		adults++
	}
	return adults > 0 ? { party: { adults } } : { blocker: 'party' }
}

const isFlixRoute = (route: OperatorRoute): route is FlixRoute =>
	route.providerId === FLIX_ID

export const createFlixProvider = (transport: Transport, api: FlixApi = createFlixApi({ transport })): OperatorProvider => ({
	id: FLIX_ID,
	// The fallback label only. Every trip carries the brand actually running it,
	// because half of them are not FlixTrain.
	name: 'FlixTrain',
	matchesLeg: leg => /(^|\b)flx(?:train)?\b/i.test(leg.line) || /flix/i.test(leg.operator ?? ''),

	serves (origin: Station, destination: Station): OperatorRoute | null {
		const corridor = resolveCorridor(origin, destination)
		if (!corridor) return null
		const route: FlixRoute = { providerId: FLIX_ID, corridor }
		return route
	},

	blocks (options: FareOptions): OperatorBlocker | null {
		const party = flixParty(options)
		if ('blocker' in party) {
			// `partial-fare` is a property of the DB side, not of this provider,
			// so it never reaches here.
			return party.blocker === 'first-class' ? 'first-class' : 'party'
		}
		return null
	},

	blockReason (_options, blocker) {
		return blocker === 'first-class'
			? 'Flix liefert hier keinen vollst\u00e4ndig vergleichbaren Preis f\u00fcr die 1. Klasse.'
			: 'Die nachgewiesene Preisabfrage unterst\u00fctzt derzeit nur Erwachsene.'
	},

	async day (route, isoDay, options): Promise<OperatorTrip[]> {
		if (!isFlixRoute(route)) return []
		const party = flixParty(options)
		if ('blocker' in party) return []
		const day = await api.trainDay(route.corridor.from.id, route.corridor.to.id, isoDay, party.party)
		return day.trips.map(trip => ({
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
		}))
	},

	bookingLink (route, isoDay, options, trip) {
		if (!isFlixRoute(route)) return { href: '', precision: 'route-day' }
		const party = flixParty(options)
		const adults = 'party' in party ? party.party.adults : 1
		return {
			href: flixShopLink(
				route.corridor.from.id, route.corridor.to.id, isoDay, { adults },
				trip && trip.departureStopId && trip.arrivalStopId
					? { from: trip.departureStopId, to: trip.arrivalStopId }
					: undefined,
			),
			precision: 'route-day',
		}
	},
})
