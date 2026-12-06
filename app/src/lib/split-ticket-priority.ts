// Split points worth spending the budget on first: a change between regional
// and long-distance trains, and a border, where a Deutschlandticket stops or
// starts covering the journey.

import type { SplitStop } from './split-ticket-candidates.js'
import { LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, type Connection } from './types.js'

const REGIONAL = new Set<string>(REGIONAL_PRODUCTS)
const LONG_DISTANCE = new Set<string>(LONG_DISTANCE_PRODUCTS)

const isRegionalLongDistanceChange = (left: string, right: string): boolean =>
	(REGIONAL.has(left) && LONG_DISTANCE.has(right)) || (LONG_DISTANCE.has(left) && REGIONAL.has(right))

/** A change between regional and long-distance trains is a Deutschlandticket split point. */
export const markProductTransitions = (stops: SplitStop[], connection: Connection): void => {
	const trainLegs = connection.legs.filter(one => one.product !== 'WALK')
	for (let index = 0; index < trainLegs.length - 1; index++) {
		const left = trainLegs[index]
		const right = trainLegs[index + 1]
		if (!isRegionalLongDistanceChange(left.product, right.product)) {
			continue
		}
		const extId = left.toExtId ?? right.fromExtId
		const stop = extId ? stops.find(candidate => candidate.extId === extId) : undefined
		if (stop) {
			stop.deutschlandTicketPriority = true
		}
	}
}

const UIC_STATION = /^\d{7}$/

/** Neighbouring stops in different countries; a German border is a Deutschlandticket split point. */
const markBorder = (left: SplitStop, right: SplitStop): void => {
	const leftCountry = left.extId.slice(0, 2)
	const rightCountry = right.extId.slice(0, 2)
	if (leftCountry === rightCountry) {
		return
	}
	if (UIC_STATION.test(left.extId) && UIC_STATION.test(right.extId)) {
		left.internationalBoundary = true
		right.internationalBoundary = true
	}
	if (leftCountry === '80' || rightCountry === '80') {
		left.deutschlandTicketPriority = true
		right.deutschlandTicketPriority = true
	}
}

export const markBorders = (stops: SplitStop[]): void => {
	for (let index = 0; index < stops.length - 1; index++) {
		markBorder(stops[index], stops[index + 1])
	}
}
