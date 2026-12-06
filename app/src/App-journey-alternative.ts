import { useCallback, useEffect, useRef } from 'react'
import type { DbApi } from './lib/db-api.js'
import { wallClock } from './lib/journey-plan-change.js'
import { stationFor } from './lib/journey-resolve-search.js'
import type { TrackedJourney } from './lib/journeys.js'
import type { Station } from './lib/types.js'
import type { SearchRun } from './App-search-runner.js'
import type { SearchState } from './App-search-state.js'
import type { AppUi } from './App-ui.js'

interface PendingSearch {
	origin: Station
	destination: Station
	day: string
}

const ALTERNATIVE_ERROR = 'Die Zugliste f\u00fcr diese Fahrt konnte nicht geladen werden. Suche die Strecke unter Suche.'

/**
 * "Alternative pruefen" on a journey card whose plan DB changed (2026-12
 * design, decision 4): the connection list for the same route and travel day,
 * where every train can still be chosen with price and reliability.
 *
 * The search reads its day from rendered form state, so the run starts in an
 * effect once that state has arrived rather than in the tap itself.
 */
export const useAlternativeSearch = ({ search, ui, lookupApi, startSearch }: {
	search: SearchState
	ui: AppUi
	lookupApi: DbApi
	startSearch: (run?: SearchRun) => Promise<void>
}): (journey: TrackedJourney) => void => {
	const pending = useRef<PendingSearch | null>(null)
	const { outboundWindow, returnTrip } = search
	useEffect(() => {
		const want = pending.current
		if (!want || returnTrip || outboundWindow.kind !== 'day' || outboundWindow.day !== want.day) {
			return
		}
		pending.current = null
		void startSearch({ origin: want.origin, destination: want.destination })
	}, [startSearch, outboundWindow, returnTrip])

	const { setTab, setJourneyImportError } = ui
	return useCallback((journey: TrackedJourney) => {
		const first = journey.legs[0]
		const last = journey.legs.at(-1) ?? first
		setJourneyImportError(null)
		void Promise.all([
			stationFor(lookupApi, first.from, first.fromExtId),
			stationFor(lookupApi, last.to, last.toExtId),
		]).then(([origin, destination]) => {
			if (!origin || !destination) {
				setJourneyImportError(ALTERNATIVE_ERROR)
				return
			}
			const day = wallClock(first.departure).slice(0, 10)
			pending.current = { origin, destination, day }
			search.setOrigin(origin)
			search.setDestination(destination)
			search.setAltDestination(null)
			search.setReturnTrip(false)
			search.setOutboundWindow({ kind: 'day', day })
			setTab('search')
		}).catch(() => setJourneyImportError(ALTERNATIVE_ERROR))
	}, [lookupApi, search, setTab, setJourneyImportError])
}
