import { useMemo } from 'react'
import { captureJourney } from './lib/journey-capture.js'
import {
	claimNotificationFor, dueForCapture, mergeJourneyObservations,
	type ClaimNotification, type TrackedJourney,
} from './lib/journeys.js'
import { showClaimNotifications } from './lib/notifications.js'
import { loadJourneysFromRunner, loadWatchesFromRunner, saveJourneys } from './lib/storage.js'
import { toWatchConfig } from './lib/types.js'
import type { AppStore } from './App-core.js'
import { transport } from './App-platform.js'
import { arrivedOnTimeNow } from './App-status.js'

interface CaptureContext {
	store: AppStore
	runICloudSync: () => Promise<void>
	queueReview: () => void
}

/**
 * Reloads the runner's own copy into the UI.
 *
 * CapacitorKV is not readable from the WebView, so everything a watch learns
 * - the fares found, the observations behind the price line, when it last ran
 * - only reaches the screen through this round trip. Without it Preise
 * shows whatever it held at launch, however many background runs have
 * happened since.
 */
const reloadFromRunner = async ({ store, runICloudSync }: CaptureContext): Promise<void> => {
	const fromRunner = await loadWatchesFromRunner()
	if (!fromRunner) {
		return
	}
	const byId = new Map(fromRunner.map(watch => [watch.id, watch]))
	// Config still wins over the runner's copy of it: the UI owns that half,
	// and a limit typed a second ago must not be replaced by the one the
	// runner was last told about.
	const nextWatches = store.watchesRef.current.map(watch => {
		const learned = byId.get(watch.id)
		return learned ? { ...watch, ...learned, ...toWatchConfig(watch) } : watch
	})
	store.watchesRef.current = nextWatches
	store.setWatches(nextWatches)
	// Both the runner and the foreground app can observe a journey. Merge the
	// facts rather than preferring whichever asynchronous reload finishes last.
	const capturedJourneys = await loadJourneysFromRunner()
	if (capturedJourneys) {
		const next = mergeJourneyObservations(store.journeysRef.current, capturedJourneys)
		store.journeysRef.current = next
		store.setJourneys(next)
		void saveJourneys(next).then(() => runICloudSync())
	}
}

interface CaptureRound {
	captured: Map<string, TrackedJourney>
	notifications: ClaimNotification[]
	arrivedOnTime: boolean
}

const captureOne = async (round: CaptureRound, journey: TrackedJourney, now: number): Promise<void> => {
	try {
		const next = await captureJourney(transport, journey, now)
		round.captured.set(journey.id, next)
		if (arrivedOnTimeNow(journey, next)) {
			round.arrivedOnTime = true
		}
		const notification = claimNotificationFor(journey, next)
		if (notification) {
			round.notifications.push(notification)
		}
	} catch (error) {
		console.warn('[journeys] could not capture', error)
	}
}

/**
 * Capture any journey in progress from the app itself.
 *
 * The SECOND capture path, and not redundant. The runner is the primary one -
 * it wakes roughly every 15 minutes on Android - but on iOS BGTaskScheduler
 * runs a handful of times a day and may not fire inside a four-hour trip at
 * all. A traveller who opens the app on the train, or shortly after getting
 * off, closes that gap themselves.
 *
 * It cannot close it retroactively: DB serves realtime for the current day
 * only (measured 2026-08-13), so an arrival missed on the day stays missed.
 * That is what `nicht-erfasst` says on the card.
 */
const captureInProgress = async ({ store, runICloudSync, queueReview }: CaptureContext): Promise<void> => {
	const now = Date.now()
	const due = dueForCapture(store.journeysRef.current, now)
	if (due.length === 0) {
		return
	}
	const round: CaptureRound = { captured: new Map(), notifications: [], arrivedOnTime: false }
	for (const journey of due) {
		await captureOne(round, journey, now)
	}
	if (round.captured.size === 0) {
		return
	}
	const next = mergeJourneyObservations(store.journeysRef.current, [...round.captured.values()])
	store.journeysRef.current = next
	store.setJourneys(next)
	await saveJourneys(next)
	try {
		await showClaimNotifications(round.notifications, store.stateRef.current.settings.language)
	} catch (error) {
		console.warn('[journeys] could not show claim notification', error)
	}
	void runICloudSync()
	// After everything else is saved, and only without a claim to deal with.
	if (round.arrivedOnTime && round.notifications.length === 0) {
		queueReview()
	}
}

/** What the runner learned in the background, brought into the UI. Stable for the app's lifetime. */
export const useRunnerCapture = (store: AppStore, runICloudSync: () => Promise<void>, queueReview: () => void) =>
	useMemo(() => {
		const context: CaptureContext = { store, runICloudSync, queueReview }
		return {
			reloadFromRunner: () => reloadFromRunner(context),
			captureInProgress: () => captureInProgress(context),
		}
	}, [store, runICloudSync, queueReview])
