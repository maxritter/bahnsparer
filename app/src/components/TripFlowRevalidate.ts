import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { cheapestUnderFilters, operatorTripMatchesFilters } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, Connection, FareFilters, FareInterval } from '../lib/types.js'
import { isInspectableFlix, pickerConnectionPass } from './ConnectionPickerFlix.js'
import { cellOn } from './TripFlowDays.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

/** What a leg's choices are judged against: the active filters and class. */
export interface ChoiceRules {
	filters: FareFilters
	firstClass: boolean
	visibleIntervals: (intervals: FareInterval[]) => FareInterval[]
	punctualOf: (connection: Connection) => number | null
}

/** The day's best connection under the filters, if it has one. */
const bestConnection = (day: CalendarCell | undefined, rules: ChoiceRules): Connection | undefined =>
	cheapestUnderFilters(
		rules.visibleIntervals(day?.intervals ?? []), rules.filters, rules.firstClass,
	)?.connection ?? undefined

const replaceWithBest = (
	next: Partial<Record<LegKey, Connection>>,
	key: LegKey,
	day: CalendarCell | undefined,
	rules: ChoiceRules,
): void => {
	const best = bestConnection(day, rules)
	if (best) {
		next[key] = best
	} else {
		delete next[key]
	}
}

/*
 * D-Ticket rows are loaded by ConnectionPicker beside the calendar
 * response, so the parent cell deliberately does not contain them.
 * Include the chosen covered row while revalidating result-level
 * filters; otherwise any harmless rerender replaces that explicit
 * choice with the ordinary calendar fare before the overview opens.
 * The picker still validates against its complete combined day list
 * while mounted, and this copy keeps absolute and relative filters
 * enforceable after it unmounts.
 */
/*
 * A first-class row is loaded by ConnectionPicker from its own
 * request and is not in the calendar cell either, for the same
 * reason as the D-Ticket row below it. Without it here, choosing the
 * day's cheapest first-class connection inside a second-class search
 * survived exactly until the next rerender - it is not in the
 * second-class intervals, so it read as "no longer on offer" and was
 * silently replaced by the second-class recommendation.
 */
/*
 * And a connection to the SECOND station the traveller named, for
 * the third time the same reason: it comes from the picker's own
 * request against a different route, so it is in no interval of this
 * leg's cell. Without it here, choosing it survived until the next
 * rerender and was replaced by the named station's recommendation -
 * silently rebooking the traveller to the other town.
 */
/*
 * And a day read from the fare cache, for the fourth time: its cell
 * is a day summary without connection payloads (history.ts stores
 * summaries only), so the picker loads the trains itself and none
 * of them is in `intervals`. Without it here, any rebuild of
 * `legs` - the watch reload on every app resume, a new price alert -
 * read the chosen train as gone and Buchen fell back to "Keine
 * einzelne Verbindung" (Pixel 7a, 2026-09-18).
 */
const loadedSeparately = (picked: Connection, intervals: FareInterval[]): boolean => {
	if (!intervals.some(interval => interval.connections.length > 0)) {
		return true
	}
	return picked.deutschlandTicketCovered === true ||
		picked.firstClass === true ||
		picked.matchedFlix !== undefined || isInspectableFlix(picked) ||
		picked.endpoints !== undefined
}

const candidatesFor = (picked: Connection, intervals: FareInterval[]): FareInterval[] => (
	loadedSeparately(picked, intervals)
		? [...intervals, {
			from: picked.departure,
			to: picked.arrival,
			price: picked.price,
			isBest: false,
			partial: picked.hasPartialPrice,
			connections: [picked],
		}]
		: intervals
)

const stillAllowed = (picked: Connection, day: CalendarCell | undefined, rules: ChoiceRules): boolean => {
	const allowed = pickerConnectionPass(
		// The class the FARE was quoted for, so an occupancy filter reads
		// the same figure the row it is filtering was labelled with.
		rules.visibleIntervals(candidatesFor(picked, day?.intervals ?? [])), rules.filters,
		picked.firstClass === true || rules.firstClass, rules.punctualOf,
	)
	return allowed.includes(picked)
}

/**
 * Drops a chosen train the filters no longer allow.
 *
 * The picker does this for the leg on screen, but a choice made two steps ago
 * belongs to an unmounted picker - and the filter bar stays reachable the
 * whole time. Without this, tightening a filter on the summary leaves the
 * booking link pointing at a train the traveller's own filters exclude.
 */
export const useFilterRevalidation = ({ legs, rules, dayOf, outboundDay, inboundDay, setChosen }: {
	legs: FlowLeg[]
	rules: ChoiceRules
	dayOf: (key: LegKey) => string | undefined
	outboundDay: string | undefined
	inboundDay: string | undefined
	setChosen: Dispatch<SetStateAction<Partial<Record<LegKey, Connection>>>>
}): void => {
	const { filters, firstClass, visibleIntervals, punctualOf } = rules
	useEffect(() => {
		const current = { filters, firstClass, visibleIntervals, punctualOf }
		setChosen(chosenNow => {
			let changed = false
			const next = { ...chosenNow }
			for (const leg of legs) {
				const picked = next[leg.key]
				const day = cellOn(leg, dayOf(leg.key))
				if (!picked || stillAllowed(picked, day, current)) {
					continue
				}
				changed = true
				// Replaced rather than merely dropped: the picker re-derives a default
				// for the leg on screen, but a leg two steps back has no picker mounted
				// and the summary would fall back to a whole-day link for a day the
				// traveller had already chosen a train on.
				replaceWithBest(next, leg.key, day, current)
			}
			return changed ? next : chosenNow
		})
	}, [legs, filters, firstClass, punctualOf, outboundDay, inboundDay, visibleIntervals])
}

/**
 * A provider excluded after its train was chosen must also leave the summary.
 *
 * The provider picker for an earlier step is unmounted, so it cannot clear its
 * own selection. Replace it with the best DB connection for the same day when
 * one exists; otherwise leave the leg unchosen rather than booking a provider
 * the traveller explicitly excluded.
 */
export const useProviderExclusion = ({
	legs, rules, dayOf, outboundDay, inboundDay, chosenTrip, setChosen, setChosenTrip,
}: {
	legs: FlowLeg[]
	rules: ChoiceRules
	dayOf: (key: LegKey) => string | undefined
	outboundDay: string | undefined
	inboundDay: string | undefined
	chosenTrip: Partial<Record<LegKey, OperatorTrip>>
	setChosen: Dispatch<SetStateAction<Partial<Record<LegKey, Connection>>>>
	setChosenTrip: Dispatch<SetStateAction<Partial<Record<LegKey, OperatorTrip>>>>
}): void => {
	const { filters, firstClass, visibleIntervals, punctualOf } = rules
	useEffect(() => {
		const excluded = legs.filter(leg => {
			const trip = chosenTrip[leg.key]
			return trip !== undefined && (
				filters.hiddenOperators.includes(trip.providerId) || !operatorTripMatchesFilters(trip, filters)
			)
		})
		if (excluded.length === 0) {
			return
		}
		const current = { filters, firstClass, visibleIntervals, punctualOf }
		setChosenTrip(trips => {
			const next = { ...trips }
			for (const leg of excluded) {
				delete next[leg.key]
			}
			return next
		})
		setChosen(chosenNow => {
			const next = { ...chosenNow }
			for (const leg of excluded) {
				replaceWithBest(next, leg.key, cellOn(leg, dayOf(leg.key)), current)
			}
			return next
		})
	}, [chosenTrip, filters, legs, firstClass, outboundDay, inboundDay, visibleIntervals])
}
