import { arrivalDelayMinutes, journeyStatus, type TrackedJourney } from './journeys.js'
import { journeySaving } from './journey-stats.js'
import type { Watch } from './types.js'
import { watchedDays } from './watch-check.js'

/** DB's public punctuality convention: less than six minutes late. */
export const PUNCTUAL_DELAY_MINUTES = 6

export interface JourneyOverviewStats {
	totalJourneys: number
	totalTrains: number
	measuredArrivals: number
	onTimeArrivals: number
	onTimeRate: number | null
	totalDelayMinutes: number
	openJourneys: number
	/**
	 * Money saved across the journeys where it could be MEASURED, and how many
	 * that was.
	 *
	 * The two travel together and the surface must render both. A sum over three
	 * of eleven journeys presented alone reads as a claim about eleven. Same rule
	 * as `onTimeRate` beside `measuredArrivals`, and here it is UWG 5 too.
	 *
	 * This is a saving and not a price drop only because `journeySaving` requires
	 * a fare the traveller stated - see the header of `journey-stats.ts` and the
	 * note on `watchOverviewStats` below.
	 */
	savedEur: number
	savingsMeasured: number
}

/** Facts the app can derive from the journeys still stored on this device. */
export const journeyOverviewStats = (
	journeys: TrackedJourney[],
	nowMs: number,
	watches: Watch[] = [],
): JourneyOverviewStats => {
	let savedEur = 0
	let savingsMeasured = 0
	for (const journey of journeys) {
		const saving = journeySaving(journey, watches)
		if (saving === null) continue
		savedEur += saving.savedEur
		savingsMeasured += 1
	}

	const delays = journeys
		.map(arrivalDelayMinutes)
		.filter((delay): delay is number => delay !== null)
	const onTimeArrivals = delays.filter(delay => delay < PUNCTUAL_DELAY_MINUTES).length

	return {
		totalJourneys: journeys.length,
		totalTrains: journeys.reduce((sum, journey) => sum + journey.legs.length, 0),
		measuredArrivals: delays.length,
		onTimeArrivals,
		onTimeRate: delays.length > 0 ? Math.round(onTimeArrivals / delays.length * 100) : null,
		totalDelayMinutes: delays.reduce((sum, delay) => sum + delay, 0),
		openJourneys: journeys.filter(journey => {
			const status = journeyStatus(journey, nowMs)
			return status === 'gebucht' || status === 'laeuft'
		}).length,
		savedEur: Math.round(savedEur * 100) / 100,
		savingsMeasured,
	}
}

export interface WatchOverviewStats {
	totalAlerts: number
	activeAlerts: number
	pricedDays: number
	priceDrops: number
	largestDropEur: number | null
}

/**
 * Facts from observed prices only.
 *
 * A lower observed price is not a saving: the app cannot know whether either
 * fare was booked. Surfaces must call this a price drop, never money saved.
 */
export const watchOverviewStats = (watches: Watch[], today?: string): WatchOverviewStats => {
	let pricedDays = 0
	let priceDrops = 0
	let largestDropEur: number | null = null
	const active = (watch: Watch): boolean =>
		!watch.paused && (!today || watchedDays(watch, today).length > 0)

	for (const watch of watches) {
		for (const points of Object.values(watch.observations ?? {})) {
			if (points.length === 0) continue
			// The priced days belong to the active count they sit under (P2): a
			// paused or ended alert's days would inflate it.
			if (active(watch)) pricedDays++
			for (let i = 1; i < points.length; i++) {
				const drop = points[i - 1].price - points[i].price
				if (drop <= 0) continue
				priceDrops++
				const rounded = Math.round(drop * 100) / 100
				largestDropEur = largestDropEur === null
					? rounded
					: Math.max(largestDropEur, rounded)
			}
		}
	}

	return {
		totalAlerts: watches.length,
		activeAlerts: watches.filter(active).length,
		pricedDays,
		priceDrops,
		largestDropEur,
	}
}
