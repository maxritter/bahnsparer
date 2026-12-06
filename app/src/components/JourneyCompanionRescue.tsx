// The companion's rescue: the onward search from a change at risk, a cancelled
// final train or an adopted alternative, and the cards that offer it.

import { useCallback, useState, type ReactNode } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { LegDelays } from '../lib/journey-track.js'
import { findRescue, rescueSearchTime, type RescueOption, type RescueResult } from '../lib/rescue.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection, FareOptions, Leg } from '../lib/types.js'
import { Alternatives } from './JourneyCompanionAlternatives.js'
import type { Async } from './JourneyCompanionClock.js'
import type { FinalFacts } from './JourneyCompanionModel.js'
import { AdoptedCard, CancelNotice } from './JourneyCompanionNotes.js'
import type { Listing, Reroute } from './JourneyCompanionRoute.js'

export type RunRescue = (i: number, plan?: Leg[]) => Promise<void>

/** Where and from when the onward search from change `i` of `plan` asks. */
const rescueQuery = (i: number, plan: Leg[], delays: LegDelays[], destDelayMin: number) => {
	const inLeg = i >= 0 ? plan[i] : null
	const outLeg = plan[i + 1]
	const destLeg = plan.at(-1)
	if (!outLeg || !destLeg) {
		return null
	}
	const after = inLeg
		? rescueSearchTime(inLeg.arrival, delays[i]?.arrivalDelayMin ?? 0)
		: rescueSearchTime(outLeg.departure, 0)
	// The baseline is when riding on ACTUALLY reaches the destination - the
	// planned arrival plus the onward/dest leg's own delay - or an alternative
	// that beats the plan but not the late reality would be wrongly discarded.
	const baselineMs = new Date(destLeg.arrival).getTime() + destDelayMin * 60_000
	return {
		from: inLeg ? inLeg.to : outLeg.from,
		to: destLeg.to,
		after,
		baseline: new Date(baselineMs).toISOString(),
		excluded: { line: outLeg.line, departure: outLeg.departure },
		ids: { transfer: inLeg ? inLeg.toExtId : outLeg.fromExtId, destination: destLeg.toExtId },
	}
}

/** The rescue searches of this screen, keyed by the change they leave from. */
export const useRescues = ({ legs, delays, api, options }: {
	legs: Leg[]
	delays: LegDelays[]
	api: DbApi
	options: FareOptions
}) => {
	const [rescues, setRescues] = useState<Record<number, Async<RescueResult>>>({})
	/**
	 * The onward search from change `i` of `plan` to the destination, keyed by
	 * `i`. -1 searches from the origin: a single cancelled train has no change
	 * to leave from. The booked onward train is excluded, so the list can never
	 * offer the train the traveller cannot catch.
	 */
	const runRescue: RunRescue = useCallback(async (i: number, plan: Leg[] = legs) => {
		const query = rescueQuery(i, plan, delays, delays[legs.length - 1]?.arrivalDelayMin ?? 0)
		if (!query) {
			return
		}
		setRescues(current => ({ ...current, [i]: { kind: 'loading' } }))
		const result = await findRescue(api, {
			transferName: query.from,
			destName: query.to,
			afterISO: query.after,
			baselineArrivalISO: query.baseline,
			exclude: query.excluded,
			options,
			stationIds: query.ids,
		})
		setRescues(current => ({ ...current, [i]: { kind: 'done', value: result } }))
	}, [legs, delays, api, options])
	const reset = (): void => {
		setRescues({})
	}
	return { rescues, runRescue, reset }
}

/**
 * What to do now: the cancelled train's search, the change ahead, the adopted
 * alternative and, once a search answered, its options.
 */
export const RescueSection = ({
	legs, bookedLegs, facts, reroute, listing, currentTransfer, followed, scoreDelays, scoreOf, firstClass,
	runRescue, onTakeAlternative, separateTickets = false,
}: {
	legs: Leg[]
	bookedLegs: Leg[] | undefined
	facts: FinalFacts
	reroute: Reroute
	listing: Listing
	/** The card for the change ahead, already decided by the screen. */
	currentTransfer: ReactNode
	followed: RescueOption | null
	scoreDelays: DelayTable | null
	scoreOf: ((connection: Connection) => ConnectionScore | null) | undefined
	firstClass: boolean
	runRescue: RunRescue
	onTakeAlternative: ((transferIndex: number, connection: Connection) => void) | undefined
	/** The missed train's Sparpreis stays bound (`missedChangeTicket` reads `bound`). */
	separateTickets?: boolean
}) => {
	const { finalLeg, finalCancelled } = facts
	const { adoptedLeg } = reroute
	const listed = listing.rescue
	const bookedFinalLeg = bookedLegs?.at(-1) ?? finalLeg
	return (
		<>
			{finalCancelled && finalLeg && (
				<CancelNotice
					finalLeg={finalLeg}
					rescue={listed}
					onSearch={() => {
						void runRescue(listing.index)
					}}
				/>
			)}

			{!finalCancelled && currentTransfer}

			{adoptedLeg && listed?.kind !== 'done' && (
				<AdoptedCard
					adoptedLeg={adoptedLeg}
					rescue={listed}
					canRepick={bookedLegs !== undefined}
					onRepick={() => {
						if (bookedLegs) {
							void runRescue(reroute.rerouteIndex, bookedLegs)
						}
					}}
				/>
			)}

			{listed?.kind === 'done' && bookedFinalLeg && (
				<Alternatives
					result={listed.value}
					variant={listing.variant}
					station={listing.station}
					bookedArrival={bookedFinalLeg.arrival}
					followed={followed}
					delays={scoreDelays}
					scoreOf={scoreOf}
					firstClass={firstClass}
					separateTickets={separateTickets}
					onFollow={onTakeAlternative
						? option => onTakeAlternative(listing.index, option.connection)
						: undefined}
					onRetry={() => {
						void runRescue(listing.index, reroute.rerouted && bookedLegs ? bookedLegs : legs)
					}}
				/>
			)}
		</>
	)
}
