// Where the companion's journey stands against the booked one: the change
// ahead, an adopted alternative, the rescue search the list shows and the
// score that rates its options.

import type { JourneyProgress, JourneyTransfer } from '../lib/journey-track.js'
import { transferAtRisk } from '../lib/journey-track.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { RescueOption, RescueResult } from '../lib/rescue.js'
import { scoreConnection, type ConnectionScore, type ScoreModel } from '../lib/score.js'
import type { Connection, Leg } from '../lib/types.js'
import type { Async } from './JourneyCompanionClock.js'

const sameLeg = (left: Leg, right: Leg): boolean =>
	left.line === right.line && left.departure === right.departure && left.from === right.from

/**
 * The change the traveller is heading for - the one card under the tile,
 * urgent or not. During a transfer it is the change in progress; riding or
 * waiting, the change at the end of the active leg.
 */
export const currentTransferIndexOf = (transfers: JourneyTransfer[], progress: JourneyProgress): number => {
	if (progress.phase === 'arrived') {
		return -1
	}
	const fromLegIndex = progress.phase === 'transfer' ? progress.activeLegIndex - 1 : progress.activeLegIndex
	return transfers.findIndex(one => one.fromLegIndex === fromLegIndex)
}

export type Reroute = {
	rerouted: boolean
	/** The last leg both routes share; -1 when the whole route was replaced. */
	rerouteIndex: number
	adoptedLeg: Leg | null
}

/**
 * After an adopted alternative (F10): where the ridden route left the
 * booked one. `rerouteIndex` is the last leg both share; -1 when the
 * whole route was replaced.
 */
export const rerouteOf = (legs: Leg[], bookedLegs: Leg[] | undefined): Reroute => {
	const rerouted = bookedLegs !== undefined
		&& (bookedLegs.length !== legs.length || bookedLegs.some((leg, index) => !sameLeg(leg, legs[index])))
	if (!rerouted) {
		return { rerouted, rerouteIndex: -1, adoptedLeg: null }
	}
	const rerouteIndex = legs.findIndex((leg, index) => !bookedLegs[index] || !sameLeg(bookedLegs[index], leg)) - 1
	return { rerouted, rerouteIndex, adoptedLeg: legs[rerouteIndex + 1] ?? null }
}

/**
 * After a missed transfer, the earliest REACHABLE onward connection. The
 * destination tile then reads over it instead of the booked train the
 * traveller can no longer catch - a booked 15:02 that departs before your
 * arrival is not your arrival time.
 */
export const reachableOptionOf = (missedRescue: Async<RescueResult> | undefined): RescueOption | null => {
	if (missedRescue?.kind !== 'done' || !missedRescue.value.complete) {
		return null
	}
	return missedRescue.value.options[0] ?? null
}

export const companionStatusOf = (phase: JourneyProgress['phase'], travelDayToday: boolean): string => {
	if (phase === 'before') {
		return travelDayToday ? 'Heute \u00b7 Bevorstehende Fahrt' : 'Bevorstehende Fahrt'
	}
	return phase === 'arrived' ? 'Fahrt beendet' : 'Heute unterwegs'
}

/** The station a rescue leaves from: the change after `index`, or the origin. */
const changeStation = (plan: Leg[], index: number): string =>
	index >= 0 ? plan[index].to : plan[0]?.from ?? ''

export type Listing = {
	rescue: Async<RescueResult> | undefined
	variant: 'earlier' | 'reachable'
	station: string
	index: number
}

/**
 * Which rescue search the alternatives list shows: the cancelled final train's,
 * the at-risk change's, or the re-pick after an adopted alternative.
 */
export const listingOf = ({ legs, bookedLegs, finalCancelled, reroute, currentTransfer, rescues }: {
	legs: Leg[]
	bookedLegs: Leg[] | undefined
	finalCancelled: boolean
	reroute: Reroute
	currentTransfer: JourneyTransfer | null
	rescues: Record<number, Async<RescueResult>>
}): Listing => {
	// A cancelled final train: the rescue leaves from the change before it, or
	// from the origin when it is the only train.
	if (finalCancelled) {
		const cancelIndex = legs.length - 2
		return { rescue: rescues[cancelIndex], variant: 'reachable', station: changeStation(legs, cancelIndex), index: cancelIndex }
	}
	const variant = reroute.rerouted || currentTransfer?.tier === 'missed' ? 'reachable' : 'earlier'
	// The re-pick after an adopted alternative searches the BOOKED change again.
	const repick = reroute.rerouted ? rescues[reroute.rerouteIndex] : undefined
	const rescue = currentTransfer && transferAtRisk(currentTransfer.tier)
		? rescues[currentTransfer.fromLegIndex]
		: repick
	if (reroute.rerouted && bookedLegs) {
		return { rescue, variant, station: changeStation(bookedLegs, reroute.rerouteIndex), index: reroute.rerouteIndex }
	}
	return {
		rescue,
		variant,
		station: currentTransfer?.station ?? '',
		index: reroute.rerouted ? reroute.rerouteIndex : currentTransfer?.fromLegIndex ?? -1,
	}
}

export const followedOptionOf = (
	listed: Async<RescueResult> | undefined,
	adoptedLeg: Leg | null,
	reachableOption: RescueOption | null,
): RescueOption | null => {
	if (listed?.kind !== 'done') {
		return null
	}
	if (!adoptedLeg) {
		return reachableOption
	}
	return listed.value.options.find(option =>
		option.line === adoptedLeg.line && option.departure === adoptedLeg.departure) ?? null
}

/**
 * The SAME score as the search list, so an alternative's figure means the
 * same thing in both places. WeakMap-cached because the 30 s poll re-renders
 * this screen and the tree model must not re-evaluate per option each time.
 */
export const cachedScorer = (table: DelayTable, model: ScoreModel): ((connection: Connection) => ConnectionScore | null) => {
	const cache = new WeakMap<Connection, ConnectionScore>()
	return (connection: Connection): ConnectionScore | null => {
		const hit = cache.get(connection)
		if (hit) {
			return hit
		}
		const value = scoreConnection(connection, table, model)
		cache.set(connection, value)
		return value
	}
}
