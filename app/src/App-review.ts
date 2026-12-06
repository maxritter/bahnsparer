import { useCallback, useEffect, useRef } from 'react'
import type { Tab } from './components/NavBar.js'
import { registerCompletedReviewFlow, requestReviewAfterPause } from './lib/app-review.js'
import { journeyStatus } from './lib/journeys.js'
import type { AppStore } from './App-core.js'
import { screenAllowsReview } from './App-status.js'

interface ReviewScreen {
	tab: Tab
	error: string | null
	tour: boolean
	campaignOpen: boolean
}

/** When the app may ask for a store rating, and the searches that count toward it. */
export const useReviewRequests = (store: AppStore, screen: ReviewScreen) => {
	const countedReviewSearches = useRef<Set<number>>(new Set())
	const recordReviewMilestone = useCallback((id: number): void => {
		if (countedReviewSearches.current.has(id)) {
			return
		}
		countedReviewSearches.current.add(id)
		// Counts only: the summary is the busiest moment of the app, so the ask
		// waits for a good one (11a, 2026-09-18; `requestReviewAtPeak`).
		void registerCompletedReviewFlow()
	}, [])
	const pendingReview = useRef<(() => void) | null>(null)
	const reviewContext = useRef(screen)
	reviewContext.current = screen
	const queueReview = useCallback(() => {
		pendingReview.current?.()
		pendingReview.current = requestReviewAfterPause(store.stateRef.current.onboardedAt, () =>
			screenAllowsReview(reviewContext.current) &&
			!store.journeysRef.current.some(journey => journeyStatus(journey, Date.now()) === 'laeuft'))
	}, [store])
	useEffect(() => () => pendingReview.current?.(), [])
	return { recordReviewMilestone, queueReview }
}
