import { useMemo } from 'react'
import type { FlowLeg } from './components/TripFlow.js'
import type { WatchDay } from './components/WatchCta.js'
import type { CalendarCell, Station, Watch } from './lib/types.js'
import type { Leg } from './App-search.js'
import type { SearchComparison } from './App-search-comparison.js'
import type { OperatorFares, SearchedQuery, SearchState } from './App-search-state.js'
import { datedWatch } from './App-status.js'

/** A leg's two ends, the right way round for its direction. */
export const legEnds = (query: SearchedQuery, which: Leg): { origin: Station, destination: Station } =>
	which === 'inbound'
		? { origin: query.destination, destination: query.origin }
		: { origin: query.origin, destination: query.destination }

/**
 * The named travel day of a leg, once any active provider has a price.
 *
 * Read off `searched` rather than the live control, so changing the dates
 * after a search does not swap the offer under a grid that still belongs to
 * the previous one.
 */
const namedDaysOf = (
	searched: SearchedQuery | null, cells: Record<Leg, CalendarCell[]>, fares: OperatorFares,
): Array<{ leg: Leg, cell: CalendarCell }> => {
	const found: Array<{ leg: Leg, cell: CalendarCell }> = []
	const pick = (which: Leg, day: string | undefined): void => {
		if (!day) {
			return
		}
		const cell = cells[which].find(item => item.isoDay === day)
		const price = fares[which][day]?.price ?? cell?.price
		if (cell && typeof price === 'number') {
			found.push({ leg: which, cell })
		}
	}
	pick('outbound', searched?.outbound.day)
	if (searched?.inbound) {
		pick('inbound', searched.inbound.day)
	}
	return found
}

/**
 * Days that already have a watch of their OWN, per direction.
 *
 * Only single-day watches count. A range watch also covers the day, but it
 * answers a different question - a threshold across a rotating slice, rather
 * than "tell me whenever THIS day gets cheaper" - so it must not block the
 * day watch the user came here for.
 */
const watchedIsoDaysOf = (watches: Watch[], searched: SearchedQuery | null): Record<Leg, Set<string>> => {
	const byLeg: Record<Leg, Set<string>> = { outbound: new Set(), inbound: new Set() }
	if (!searched) {
		return byLeg
	}
	for (const which of ['outbound', 'inbound'] as const) {
		const { origin, destination } = legEnds(searched, which)
		for (const watch of watches) {
			if (watch.origin.id === origin.id && watch.destination.id === destination.id && watch.dates?.length === 1) {
				byLeg[which].add(watch.dates[0])
			}
		}
	}
	return byLeg
}

/**
 * The second station enters each leg as the SAME pair with it swapped in
 * for the one the search named - outbound arrives there, the return
 * starts there, because a round trip is one pair reversed. That is why
 * one field in the form covers both directions.
 */
const alternativeOf = (query: SearchedQuery, which: Leg): Pick<FlowLeg, 'alternative'> => {
	const alt = query.altDestination
	if (!alt) {
		return {}
	}
	return which === 'inbound'
		? { alternative: { origin: alt, destination: query.origin } }
		: { alternative: { origin: query.origin, destination: alt } }
}

interface FlowLegInput {
	query: SearchedQuery
	cells: SearchComparison['comparisonCells']
	fares: SearchComparison['comparisonFares']
	ranges: SearchComparison['comparison']['ranges']
	weekdays: SearchComparison['comparison']['weekdays']
	messages: Record<Leg, string[]>
	watchedIsoDays: Record<Leg, Set<string>>
}

const flowLegOf = (input: FlowLegInput, which: Leg): FlowLeg => {
	const namedDay = input.query[which]?.day
	return {
		key: which,
		...legEnds(input.query, which),
		...alternativeOf(input.query, which),
		cells: input.cells[which],
		range: input.ranges[which],
		weekdays: input.weekdays[which],
		messages: input.messages[which],
		...(namedDay ? { namedDay } : {}),
		watchedDays: input.watchedIsoDays[which],
		operatorFares: input.fares[which],
	}
}

/** The price-limit routes the flexible search offers, one per searched leg. */
export const thresholdRoutesOf = (query: SearchedQuery, flowLegs: FlowLeg[], results: SearchComparison) =>
	flowLegs.map(leg => {
		const span = results.comparison.ranges[leg.key]
		return {
			leg: leg.key,
			from: leg.origin.name,
			to: leg.destination.name,
			stats: leg.key === 'inbound' ? results.inboundStats : results.outboundStats,
			window: { from: span?.from ?? '', to: span?.until ?? '' },
			// The same rule `addWatch` applies when it stores the watch.
			dated: datedWatch(span, results.comparison.weekdays[leg.key].length, query[leg.key]?.span.until),
		}
	})

/** The searched legs as the flow and the watch offers show them. */
export const useSearchLegs = (search: SearchState, results: SearchComparison, watches: Watch[]) => {
	const { searched, outbound, inbound, shownOperatorFares } = search
	const { comparisonCells, comparisonFares } = results
	const { ranges, weekdays } = results.comparison
	const namedDays = useMemo(
		() => namedDaysOf(searched, { outbound: outbound.cells, inbound: inbound.cells }, shownOperatorFares),
		[searched, outbound.cells, inbound.cells, shownOperatorFares],
	)
	const watchedIsoDays = useMemo(() => watchedIsoDaysOf(watches, searched), [watches, searched])
	/**
	 * The named days worth offering a watch for.
	 *
	 * This card is the only place a round trip's two named days can be watched in
	 * ONE tap. The connection list carries the same offer per day, so it withholds
	 * it for a named day - two identical buttons a screen apart is not twice the
	 * affordance, it is a question about whether they differ.
	 */
	const offerNamedDays = useMemo((): WatchDay[] => {
		if (!searched) {
			return []
		}
		return namedDays.map(({ leg, cell }) => ({
			leg,
			isoDay: cell.isoDay,
			price: shownOperatorFares[leg][cell.isoDay]?.price ?? cell.price ?? null,
			from: legEnds(searched, leg).origin.name,
			to: legEnds(searched, leg).destination.name,
			watched: watchedIsoDays[leg].has(cell.isoDay),
		}))
	}, [namedDays, watchedIsoDays, searched, shownOperatorFares])
	/**
	 * The legs the flow walks through, in travel order.
	 *
	 * Built from `searched` rather than from the live controls, so changing a date
	 * after a search cannot re-label a grid that still belongs to the previous
	 * one.
	 */
	const flowLegs = useMemo((): FlowLeg[] => {
		if (!searched) {
			return []
		}
		const input: FlowLegInput = {
			query: searched,
			cells: comparisonCells,
			fares: comparisonFares,
			ranges,
			weekdays,
			messages: { outbound: outbound.messages, inbound: inbound.messages },
			watchedIsoDays,
		}
		const legs: Leg[] = searched.inbound ? ['outbound', 'inbound'] : ['outbound']
		return legs.map(which => flowLegOf(input, which))
	}, [searched, outbound.messages, inbound.messages, watchedIsoDays, comparisonCells, comparisonFares, ranges, weekdays])
	return { offerNamedDays, flowLegs }
}
