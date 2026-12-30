import { useCallback, useEffect, useState } from 'react'
import type { OperatorTrip } from '../lib/operators.js'
import type { Connection } from '../lib/types.js'
import { legDays, validPickedDay, withoutKey, withoutLeg } from './TripFlowDays.js'
import { useFilterRevalidation, useProviderExclusion, type ChoiceRules } from './TripFlowRevalidate.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

export type { ChoiceRules } from './TripFlowRevalidate.js'

type PickedDays = Partial<Record<LegKey, string>>

const withPickedDay = (current: PickedDays, key: LegKey, isoDay: string): PickedDays => {
	const next = { ...current, [key]: isoDay }
	// A return that now falls before the outbound is no longer a choice the
	// traveller made; dropping it re-derives the cheapest legal day instead
	// of carrying an impossible pair into the summary.
	if (key === 'outbound' && next.inbound !== undefined && next.inbound < isoDay) {
		delete next.inbound
	}
	return next
}

/** The record with one leg's answer set, or cleared for null. */
const withChoice = <T>(current: Partial<Record<LegKey, T>>, key: LegKey, value: T | null): Partial<Record<LegKey, T>> =>
	value === null ? withoutKey(current, key) : { ...current, [key]: value }

/**
 * The traveller's own answers in the flow - a day, a DB train or a competing
 * operator's departure per leg - and everything derived from them.
 *
 * Only what the traveller chose here is state. Everything else is derived, so
 * a new scan cannot leave the summary pointing at a day the grid no longer
 * holds.
 */
export const useTripChoices = (legs: FlowLeg[], rules: ChoiceRules) => {
	const [pickedDay, setPickedDay] = useState<PickedDays>({})
	const [chosen, setChosen] = useState<Partial<Record<LegKey, Connection>>>({})
	/**
	 * The competing-operator departure chosen for a leg, when one was.
	 *
	 * Never set at the same time as `chosen` for the same leg - a leg is bought
	 * from one vendor or the other, and holding both would let the summary show
	 * a total nobody can pay in one checkout.
	 */
	const [chosenTrip, setChosenTrip] = useState<Partial<Record<LegKey, OperatorTrip>>>({})
	const { outboundDay, inboundDay } = legDays(legs, pickedDay)
	const dayOf = (key: LegKey): string | undefined => (key === 'inbound' ? inboundDay : outboundDay)

	/**
	 * Choosing a day drops the train chosen on the previous one.
	 *
	 * A connection belongs to its date - carrying it forward would show the
	 * summary an 08:14 departure under a day it does not run on, and book it.
	 */
	const chooseDay = useCallback((key: LegKey, isoDay: string): void => {
		setPickedDay(current => withPickedDay(current, key, isoDay))
		setChosen(current => withoutLeg(current, key))
		setChosenTrip(current => withoutLeg(current, key))
	}, [])

	/** Forgets a leg's day and trains, as when its weekday is filtered out. */
	const dropDay = (key: LegKey): void => {
		setPickedDay(previous => withoutKey(previous, key))
		setChosen(previous => withoutLeg(previous, key))
		setChosenTrip(previous => withoutLeg(previous, key))
	}

	useEffect(() => {
		const invalid = legs.filter(leg =>
			pickedDay[leg.key] !== undefined && validPickedDay(leg, pickedDay) === undefined)
		if (invalid.length === 0) {
			return
		}
		setPickedDay(current => {
			let next = current
			for (const leg of invalid) {
				next = withoutKey(next, leg.key)
			}
			return next
		})
		setChosen(current => {
			let next = current
			for (const leg of invalid) {
				next = withoutLeg(next, leg.key)
			}
			return next
		})
		setChosenTrip(current => {
			let next = current
			for (const leg of invalid) {
				next = withoutLeg(next, leg.key)
			}
			return next
		})
	}, [legs, pickedDay])

	useFilterRevalidation({ legs, rules, dayOf, outboundDay, inboundDay, setChosen })
	useProviderExclusion({ legs, rules, dayOf, outboundDay, inboundDay, chosenTrip, setChosen, setChosenTrip })

	const chooseConnection = useCallback((key: LegKey, connection: Connection | null): void => {
		setChosen(current => withChoice(current, key, connection))
		// Choosing a DB train un-chooses the competing one for this leg, or the
		// summary would carry two answers to one question.
		if (connection !== null) {
			setChosenTrip(current => withoutKey(current, key))
		}
	}, [])

	const chooseTrip = useCallback((key: LegKey, trip: OperatorTrip | null): void => {
		setChosenTrip(current => withChoice(current, key, trip))
		if (trip !== null) {
			setChosen(current => withoutKey(current, key))
		}
	}, [])

	return {
		chosen, chosenTrip, outboundDay, inboundDay, dayOf,
		chooseDay, dropDay, chooseConnection, chooseTrip,
	}
}

export type TripChoices = ReturnType<typeof useTripChoices>
