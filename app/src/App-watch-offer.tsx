import type { ReactNode } from 'react'
import type { FlowLeg } from './components/TripFlow.js'
import { NamedDayWatch, ThresholdWatch, type WatchDay } from './components/WatchCta.js'
import type { Leg } from './App-search.js'
import type { SearchComparison } from './App-search-comparison.js'
import { thresholdRoutesOf } from './App-search-legs.js'
import type { SearchedQuery } from './App-search-state.js'

export interface WatchOfferProps {
	searched: SearchedQuery | null
	canWatch: boolean
	namedDays: WatchDay[]
	flowLegs: FlowLeg[]
	results: SearchComparison
	filterNote: string | null
	native: boolean
	onWatchDays: (days: Array<{ leg: Leg, isoDay: string, threshold?: number }>) => void
	onUnwatchDay: (day: { leg: Leg, isoDay: string }) => void
	onWatchThreshold: (which: Leg, threshold: number) => void
}

/**
 * The search's watch offer: named days in one tap, or a price limit.
 *
 * The threshold form belongs to the flexible search and to nothing else.
 * Gated on the SEARCH, not on whether a day card happens to be showing: a
 * fixed-date search would otherwise store all seven context days as a rolling
 * watch - six extra days of requests on every background run, for a person
 * who asked about one date.
 *
 * A function rather than a component: the flow tests the result for
 * truthiness to decide whether the summary has follow-ups at all.
 */
export const watchOfferFor = (props: WatchOfferProps): ReactNode => {
	const { searched, canWatch, namedDays, filterNote, native } = props
	if (canWatch && namedDays.length > 0) {
		return (
			<NamedDayWatch
				days={namedDays}
				filterNote={filterNote}
				native={native}
				onWatch={(day, threshold) => props.onWatchDays([{
					leg: day.leg,
					isoDay: day.isoDay,
					threshold,
				}])}
				onUnwatch={props.onUnwatchDay}
			/>
		)
	}
	/** This search came from named travel days rather than from a range. */
	const namedSearch = searched?.outbound.day !== undefined
	if (!canWatch || namedSearch || !searched) {
		return null
	}
	return (
		<ThresholdWatch
			filterNote={filterNote}
			native={native}
			routes={thresholdRoutesOf(searched, props.flowLegs, props.results)}
			onWatch={props.onWatchThreshold}
		/>
	)
}
