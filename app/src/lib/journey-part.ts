// The long-distance part of a connection that regional trains, an S-Bahn or a
// bus surround: Mindelheim -> Muenchen by RE, Muenchen -> Berlin by ICE, then
// the S-Bahn to the door.
//
// Most journeys travellers actually choose look like this, and the questions
// worth asking about them - a seat on the ICE, another operator on the ICE's
// corridor, the ICE's own punctuality - are questions about this part, not
// about Mindelheim. The part is derived from the legs alone; it costs no
// request and stays Runner-safe.

import { LONG_DISTANCE_PRODUCTS, type Connection, type Leg, type Station } from './types.js'

const LONG_DISTANCE = new Set<string>(LONG_DISTANCE_PRODUCTS)

export interface LongDistancePart {
	/** From the first to the last long-distance train, walks left out. */
	legs: Leg[]
	origin: Station
	destination: Station
	departure: string
	arrival: string
	/** The trains ridden before the part, walks left out. */
	access: Leg[]
	/** The trains ridden after the part, walks left out. */
	egress: Leg[]
}

/**
 * The coordinates DB writes into a location id: `@X=<lon * 1e6>@Y=<lat * 1e6>@`.
 * They are what an operator's route gate needs to place the station.
 */
const coordinates = (id: string): { lat: number, lon: number } | null => {
	const x = /@X=(-?\d+)@/.exec(id)
	const y = /@Y=(-?\d+)@/.exec(id)
	if (!x || !y) {
		return null
	}
	return { lat: Number(y[1]) / 1_000_000, lon: Number(x[1]) / 1_000_000 }
}

/** The stop as a station: the connection's own stop record when it has one. */
const stationAt = (connection: Connection, extId: string | null, name: string): Station => {
	const stop = extId ? connection.stopovers.find(one => one.extId === extId && one.id) : undefined
	const geo = stop ? coordinates(stop.id) : null
	return {
		id: stop?.id || extId || name,
		extId: extId ?? '',
		name: stop?.name || name,
		...geo,
	}
}

/**
 * The long-distance part, or null when there is nothing to set apart: no
 * long-distance train at all, or a connection that IS its long-distance part.
 */
export const longDistancePart = (connection: Connection): LongDistancePart | null => {
	const trains = connection.legs.filter(leg => leg.product !== 'WALK')
	const first = trains.findIndex(leg => LONG_DISTANCE.has(leg.product))
	if (first === -1) {
		return null
	}
	let last = trains.length - 1
	while (!LONG_DISTANCE.has(trains[last].product)) {
		last--
	}
	const access = trains.slice(0, first)
	const egress = trains.slice(last + 1)
	if (access.length === 0 && egress.length === 0) {
		return null
	}
	const legs = trains.slice(first, last + 1)
	const head = legs[0]
	const tail = legs.at(-1)
	if (!tail) {
		return null
	}
	return {
		legs,
		origin: stationAt(connection, head.fromExtId, head.from),
		destination: stationAt(connection, tail.toExtId, tail.to),
		departure: head.departure,
		arrival: tail.arrival,
		access,
		egress,
	}
}
