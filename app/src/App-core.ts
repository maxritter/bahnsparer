import { useMemo, useRef, useState } from 'react'
import type { TrackedJourney } from './lib/journeys.js'
import { emptyAppState, type AppState } from './lib/storage.js'
import type { Watch } from './lib/types.js'

/** The three persisted collections, each with the ref asynchronous work reads from. */
export const useAppCore = () => {
	const [state, setState] = useState<AppState>(emptyAppState)
	const [watches, setWatches] = useState<Watch[]>([])
	/**
	 * Journeys being recorded, separate from the watches on purpose.
	 *
	 * A watch is a question about a price on a day nobody has committed to; a
	 * tracked journey is a trip that was booked and the question about it is what
	 * actually happened. Sharing one list would put a travelled journey into the
	 * runner's price-scan budget.
	 */
	const [journeys, setJourneys] = useState<TrackedJourney[]>([])
	const stateRef = useRef(state)
	const watchesRef = useRef(watches)
	const journeysRef = useRef(journeys)
	stateRef.current = state
	watchesRef.current = watches
	journeysRef.current = journeys
	// Refs and setters keep their identity for the component's lifetime, so this
	// bundle does too and can be handed to stable callbacks.
	const store = useMemo(() => ({
		stateRef, watchesRef, journeysRef, setState, setWatches, setJourneys,
	}), [])
	return { state, watches, journeys, store }
}

export type AppStore = ReturnType<typeof useAppCore>['store']
