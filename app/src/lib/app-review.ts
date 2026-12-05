/*
 * Invites experienced travellers to rate Bahnsparer in the store that installed
 * it. The platform owns the dialog; this module owns only the quiet, local
 * eligibility rules and never learns whether somebody rated the app.
 */
import { InAppReview } from '@capacitor-community/in-app-review'
import { appDistribution } from './app-distribution.js'
import { readRaw, removeRaw, writeRaw } from './storage.js'
import { marketingVersion } from './app-version.js'

export const REVIEW_KEY = 'bahnsparer.review'
export const REVIEW_STATE_VERSION = 2
/** Days after onboarding before a completed flow may ask. */
export const MIN_USAGE_DAYS = 7
/** Complete end-to-end searches before the app may ask. */
export const MIN_COMPLETED_FLOWS = 2
/** A new version alone is not a reason to ask again. */
export const REVIEW_COOLDOWN_DAYS = 120

export const APP_STORE_URL = 'https://apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029'
/** Opens the App Store review form directly - reliable, unlike the rate-limited dialog. */
export const APP_STORE_REVIEW_URL = `${APP_STORE_URL}?action=write-review`
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=de.bahnsparer.app'

const DAY_MS = 24 * 60 * 60 * 1000

interface ReviewState {
	version: typeof REVIEW_STATE_VERSION
	completedFlows: number
	/** When the last system attempt or manual store-link handoff was made. */
	promptedAt: number | null
	/** Marketing version at that attempt; null for migrated legacy state. */
	promptedVersion: string | null
}

const freshState = (): ReviewState => ({
	version: REVIEW_STATE_VERSION,
	completedFlows: 0,
	promptedAt: null,
	promptedVersion: null,
})

const nonNegativeInteger = (value: unknown): number =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0

const timestamp = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

/** Migrate the launch-count state without pretending launches were successful flows. */
const parseState = (raw: string | null): ReviewState => {
	if (raw === null) return freshState()
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>
		if (typeof parsed !== 'object' || parsed === null) return freshState()
		if (parsed.version === REVIEW_STATE_VERSION) return {
			version: REVIEW_STATE_VERSION,
			completedFlows: nonNegativeInteger(parsed.completedFlows),
			promptedAt: timestamp(parsed.promptedAt),
			promptedVersion: typeof parsed.promptedVersion === 'string' && parsed.promptedVersion.length > 0
				? parsed.promptedVersion : null,
		}
		return {
			...freshState(),
			promptedAt: timestamp(parsed.promptedAt),
		}
	} catch {
		return freshState()
	}
}

const saveState = (state: ReviewState): Promise<void> => writeRaw(REVIEW_KEY, JSON.stringify(state))

/**
 * Count one completed search flow. The caller deduplicates a rendered search
 * id; this function persists the cross-session count.
 *
 * Counting and asking are separate since 1.22.0 (11a, 2026-09-18): the summary
 * is where experience accumulates, but it is also the busiest moment of the
 * app - the traveller is about to leave for the provider - and no place for a
 * store dialog. The ask belongs to `requestReviewAtPeak`.
 */
export const registerCompletedReviewFlow = async (): Promise<void> => {
	try {
		const state = parseState(await readRaw(REVIEW_KEY))
		await saveState({ ...state, completedFlows: state.completedFlows + 1 })
	} catch {
		// A lost count only delays the invitation.
	}
}

/**
 * Request the native prompt at a good moment, when eligible.
 *
 * Called where something just went well and nothing is mid-flow: a tapped
 * price alert that reported a drop, or an arrival recorded on time. Never
 * after a delay, a cancellation, a price rise or an error. Every limit is the
 * one the summary-time invitation had: onboarding age, completed flows, store
 * install, once per version and the cooldown.
 */
const attemptReviewAtPeak = async (
	onboardedAt: number | null,
	now: number = Date.now(),
): Promise<'requested' | 'skipped'> => {
	try {
		const state = parseState(await readRaw(REVIEW_KEY))
		if (onboardedAt === null || now - onboardedAt < MIN_USAGE_DAYS * DAY_MS) return 'skipped'
		if (state.completedFlows < MIN_COMPLETED_FLOWS) return 'skipped'

		const [channel, currentVersion] = await Promise.all([appDistribution(), marketingVersion()])
		if (channel !== 'android-play' && channel !== 'ios-appstore') return 'skipped'
		if (currentVersion === null || state.promptedVersion === currentVersion) return 'skipped'
		if (state.promptedAt !== null) {
			const age = now - state.promptedAt
			if (age < 0 || age < REVIEW_COOLDOWN_DAYS * DAY_MS) return 'skipped'
		}

		// Stamp before the platform call: both stores may suppress the prompt and
		// intentionally reveal neither display nor rating state.
		await saveState({ ...state, promptedAt: now, promptedVersion: currentVersion })
		try {
			await InAppReview.requestReview()
		} catch {
			// A store failure must not become a prompt loop or disturb the moment.
		}
		return 'requested'
	} catch {
		return 'skipped'
	}
}

let reviewInFlight: Promise<'requested' | 'skipped'> | null = null

/** Coinciding completion events share one attempt and one cooldown stamp. */
export const requestReviewAtPeak = (
	onboardedAt: number | null,
	now: number = Date.now(),
): Promise<'requested' | 'skipped'> => {
	if (reviewInFlight !== null) return reviewInFlight
	reviewInFlight = attemptReviewAtPeak(onboardedAt, now).finally(() => { reviewInFlight = null })
	return reviewInFlight
}

/** A used Profil entry shares the same cooldown as the automatic invitation. */
export const markReviewOffered = async (now: number = Date.now()): Promise<void> => {
	try {
		const state = parseState(await readRaw(REVIEW_KEY))
		await saveState({
			...state,
			promptedAt: now,
			promptedVersion: await marketingVersion(),
		})
	} catch {
		// Best effort; the direct store link itself already did its job.
	}
}

/** "Alle lokalen Daten loeschen" resets the counters like a fresh install. */
export const clearReviewState = (): Promise<void> => removeRaw(REVIEW_KEY)

/** A completed task gets a pause, never a review-button-driven SDK call. */
export const requestReviewAfterPause = (
	onboardedAt: number | null,
	stillRelevant: () => boolean = () => true,
): (() => void) => {
	const events = ['pointerdown', 'keydown', 'visibilitychange', 'focusin'] as const
	const cancel = (): void => {
		clearTimeout(timer)
		for (const event of events) document.removeEventListener(event, cancel)
	}
	const timer = setTimeout(() => {
		cancel()
		if (document.visibilityState === 'hidden' || !stillRelevant()) return
		if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return
		if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return
		void requestReviewAtPeak(onboardedAt)
	}, 2500)
	for (const event of events) document.addEventListener(event, cancel, { once: true })
	return cancel
}
