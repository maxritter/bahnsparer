import { useEffect, useMemo, useRef, useState } from 'react'
import type { SearchProgress } from './components/SearchForm.js'
import type { PickerSort } from './components/ConnectionPicker.js'
import {
	buildGrid, clampReturnWindow, clampWindow, DEFAULT_WEEKS, defaultRange, defaultReturnWindow, todayInBerlin,
	type SearchWindow,
} from './lib/calendar.js'
import { operatorTripMatchesFilters } from './lib/filters.js'
import { cheapestTrip, type OperatorTrip } from './lib/operators.js'
import { optionsFromSettings, type DayViewPreference } from './lib/settings.js'
import { emptyAppState } from './lib/storage.js'
import type { FareFilters, FareOptions, Station } from './lib/types.js'
import type { Direction, Leg, OperatorFareCandidates, SearchedLeg } from './App-search.js'

/** The query a completed search answered, frozen so later edits cannot relabel its results. */
export interface SearchedQuery {
	/**
	 * Counts up once per completed search, and is what remounts the flow.
	 *
	 * Route plus first grid day is NOT enough: searching Koeln -> Hamburg
	 * twice over the same dates, with a BahnCard added in between, would
	 * keep the step, the chosen days and the chosen trains from the first
	 * answer and show them under the second one's prices.
	 */
	id: number
	origin: Station
	destination: Station
	altDestination: Station | null
	options: FareOptions
	compareFirstClass: boolean
	returnTrip: boolean
	dayView: DayViewPreference
	outbound: SearchedLeg
	inbound: SearchedLeg | null
}

export type OperatorFares = Record<Leg, Record<string, OperatorTrip>>

/** Recomputes the winning provider trip per day from all retained candidates under active filters. */
export const visibleOperatorFares = (
	candidates: OperatorFareCandidates,
	filters: FareFilters,
): OperatorFares => {
	const visible = (which: Leg): Record<string, OperatorTrip> => {
		const winners: Record<string, OperatorTrip> = {}
		for (const [isoDay, trips] of Object.entries(candidates[which])) {
			const best = cheapestTrip(trips.filter(trip =>
				!filters.hiddenOperators.includes(trip.providerId) && operatorTripMatchesFilters(trip, filters)))
			if (best) {
				winners[isoDay] = best
			}
		}
		return winners
	}
	return { outbound: visible('outbound'), inbound: visible('inbound') }
}

/** Everything the Suche tab asks and what the last search answered. */
export const useSearchState = () => {
	const [origin, setOrigin] = useState<Station | null>(null)
	const [destination, setDestination] = useState<Station | null>(null)
	/**
	 * A second station the traveller would equally accept.
	 *
	 * Never scanned as its own calendar: the day's list prices it when a day is
	 * opened, one request at a time. Scanning it would double the leg count, and
	 * a 14-day round trip then lands on the measured 429 wall
	 * (bahnsparer-db-api.md).
	 */
	const [altDestination, setAltDestination] = useState<Station | null>(null)
	const [options, setOptions] = useState<FareOptions>(() => optionsFromSettings(emptyAppState().settings))
	const [filters, setFilters] = useState<FareFilters>(() => emptyAppState().settings.defaults.filters)
	/*
	 * The order the Zug list opens in, held here for the same reason the filters
	 * are: the picker is remounted for every day, so an order kept inside it was
	 * lost on the way to the next day and to the next search.
	 */
	const [sort, setSort] = useState<PickerSort>(() => emptyAppState().settings.defaults.sort)
	// Not named `window`: shadowing the global inside this component is a trap
	// waiting for the first line that reaches for a browser API.
	//
	// One window per direction, because a round trip is two questions. Sharing
	// one was the bug: naming a Reisetag priced the SAME seven days in both
	// directions, so "Hinfahrt am 20., zurueck am 27." could not be asked at all.
	const [outboundWindow, setOutboundWindow] = useState<SearchWindow>(() => defaultRange(DEFAULT_WEEKS))
	const [inboundWindow, setInboundWindow] = useState<SearchWindow>(
		() => defaultReturnWindow(defaultRange(DEFAULT_WEEKS), null),
	)
	const [returnTrip, setReturnTrip] = useState(false)
	/*
	 * Whether a NAMED travel day also prices the days around it.
	 */
	const [outbound, setOutbound] = useState<Direction>({ cells: buildGrid(DEFAULT_WEEKS), messages: [] })
	const [inbound, setInbound] = useState<Direction>({ cells: buildGrid(DEFAULT_WEEKS), messages: [] })
	const [searched, setSearched] = useState<SearchedQuery | null>(null)
	const searchCount = useRef(0)
	/**
	 * Which step of the booking flow is on screen.
	 *
	 * Owned here rather than inside TripFlow so Android's hardware Back can
	 * unwind the wizard before it leaves the app - otherwise Back on the summary
	 * closes the app from what looks like the middle of a booking.
	 */
	const [flowStep, setFlowStep] = useState(0)
	// A completed scan collapses to its query summary. The full editor stays on
	// screen while it is being changed or while a scan is still resolving.
	const [editingSearch, setEditingSearch] = useState(true)
	const [scanning, setScanning] = useState(false)
	const [progress, setProgress] = useState<SearchProgress | null>(null)
	const [horizon, setHorizon] = useState<string | null>(null)
	/**
	 * Per leg, per ISO day: every endpoint-comparable provider trip scanned so far.
	 *
	 * Retained beyond the initial cheapest trip so tightening or relaxing Tag
	 * filters can re-pick a later eligible departure locally without re-scanning.
	 */
	const [operatorFares, setOperatorFares] = useState<OperatorFareCandidates>({ outbound: {}, inbound: {} })
	const shownOperatorFares = useMemo(
		() => visibleOperatorFares(operatorFares, filters),
		[operatorFares, filters],
	)
	const abortRef = useRef<{ aborted: boolean }>({ aborted: false })
	// A scan resolves cells with the filters it STARTED with. If the user changes
	// a filter while 28 requests are in flight, the scan's final write would
	// otherwise overwrite the grid with the old filter's answers.
	const filtersRef = useRef(filters)
	filtersRef.current = filters
	const optionsRef = useRef(options)
	optionsRef.current = options
	const scanningRef = useRef(false)

	/** Today is available through the remaining-connections path. */
	const earliestDay = todayInBerlin()

	// A selection made before DB's sales window was known has to come down with
	// it, or the date fields read one thing while the next search asks another.
	useEffect(() => {
		setOutboundWindow(current => clampWindow(current, earliestDay, horizon))
		setInboundWindow(current => clampWindow(current, earliestDay, horizon))
	}, [earliestDay, horizon])

	// Whatever moved the outbound leg - the user, the clamp above, a pasted link -
	// the return can never end up before it.
	useEffect(() => {
		setInboundWindow(current => clampReturnWindow(outboundWindow, current))
	}, [outboundWindow])

	return {
		origin, setOrigin, destination, setDestination, altDestination, setAltDestination,
		options, setOptions, filters, setFilters, sort, setSort,
		outboundWindow, setOutboundWindow, inboundWindow, setInboundWindow, returnTrip, setReturnTrip,
		outbound, setOutbound, inbound, setInbound, searched, setSearched, searchCount,
		flowStep, setFlowStep, editingSearch, setEditingSearch, scanning, setScanning,
		progress, setProgress, horizon, setHorizon, operatorFares, setOperatorFares, shownOperatorFares,
		abortRef, filtersRef, optionsRef, scanningRef, earliestDay,
	}
}

export type SearchState = ReturnType<typeof useSearchState>
