import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestReview, distribution, currentVersion, nativePlatform, reviewPluginAvailable } = vi.hoisted(() => ({
	requestReview: vi.fn(async () => undefined),
	distribution: { value: 'android-play' as string },
	currentVersion: { value: '1.18.0' as string | null },
	nativePlatform: { value: false },
	reviewPluginAvailable: { value: true },
}))

vi.mock('@capacitor-community/in-app-review', () => ({
	InAppReview: { requestReview },
}))
vi.mock('../../src/lib/app-distribution.js', () => ({
	appDistribution: vi.fn(async () => distribution.value),
}))
vi.mock('../../src/lib/app-version.js', () => ({
	marketingVersion: vi.fn(async () => currentVersion.value),
}))
vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => nativePlatform.value,
		isPluginAvailable: (name: string) => name === 'InAppReview' && reviewPluginAvailable.value,
	},
}))
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: localStorage.getItem(key) })),
		set: vi.fn(async ({ key, value }: { key: string, value: string }) => {
			localStorage.setItem(key, value)
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			localStorage.removeItem(key)
		}),
	},
}))

const {
	MIN_COMPLETED_FLOWS,
	MIN_USAGE_DAYS,
	REVIEW_COOLDOWN_DAYS,
	REVIEW_KEY,
	REVIEW_STATE_VERSION,
	clearReviewState,
	markReviewOffered,
	registerCompletedReviewFlow,
	requestReviewAtPeak,
	requestReviewAfterPause,
} = await import('../../src/lib/app-review.js')

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-09-09T09:00:00.000Z').getTime()
const ONBOARDED = NOW - (MIN_USAGE_DAYS + 1) * DAY

interface StoredReviewState {
	version: number
	completedFlows: number
	promptedAt: number | null
	promptedVersion: string | null
}

const stored = (): StoredReviewState | null => {
	const raw = localStorage.getItem(REVIEW_KEY)
	return raw === null ? null : JSON.parse(raw) as StoredReviewState
}
const seed = (part: Partial<StoredReviewState> = {}): void => {
	localStorage.setItem(REVIEW_KEY, JSON.stringify({
		version: REVIEW_STATE_VERSION,
		completedFlows: 0,
		promptedAt: null,
		promptedVersion: null,
		...part,
	}))
}

beforeEach(() => {
	localStorage.clear()
	requestReview.mockClear()
	distribution.value = 'android-play'
	currentVersion.value = '1.18.0'
	nativePlatform.value = false
	reviewPluginAvailable.value = true
})

/*
 * Counting and asking are separate since 1.22.0 (11a, 2026-09-18): a completed
 * flow only counts, and the ask waits for a good moment - a tapped price drop
 * or an arrival recorded on time. Every limit below is the one the
 * summary-time invitation had.
 */
describe('counting completed flows', () => {
	it('never asks, however eligible the traveller is', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS - 1 })
		await registerCompletedReviewFlow()
		await registerCompletedReviewFlow()
		expect(stored()?.completedFlows).toBe(MIN_COMPLETED_FLOWS + 1)
		expect(stored()?.promptedAt).toBeNull()
		expect(requestReview).not.toHaveBeenCalled()
	})

	it('migrates legacy state without treating launches as successful searches', async () => {
		localStorage.setItem(REVIEW_KEY, JSON.stringify({ launches: 80, promptedAt: NOW }))
		await registerCompletedReviewFlow()
		expect(stored()).toEqual({
			version: REVIEW_STATE_VERSION,
			completedFlows: 1,
			promptedAt: NOW,
			promptedVersion: null,
		})
	})
})

describe('the automatic review invitation at a good moment', () => {
	it('asks once the second flow is counted, then not again in the same version', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS - 1 })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('skipped')
		await registerCompletedReviewFlow()
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('requested')
		expect(requestReview).toHaveBeenCalledTimes(1)
		expect(stored()).toMatchObject({
			completedFlows: MIN_COMPLETED_FLOWS,
			promptedAt: NOW,
			promptedVersion: '1.18.0',
		})

		expect(await requestReviewAtPeak(ONBOARDED, NOW + REVIEW_COOLDOWN_DAYS * DAY + 1))
			.toBe('skipped')
		expect(requestReview).toHaveBeenCalledTimes(1)
	})

	it('asks on the App Store channel too', async () => {
		distribution.value = 'ios-appstore'
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('requested')
	})

	it.each(['ios-testflight', 'android-apk', 'unknown'])(
		'never asks outside a store install: %s', async channel => {
			distribution.value = channel
			seed({ completedFlows: MIN_COMPLETED_FLOWS })
			expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('skipped')
			expect(requestReview).not.toHaveBeenCalled()
		},
	)

	it('waits for onboarding age and enough complete flows, and counts nothing itself', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		expect(await requestReviewAtPeak(null, NOW)).toBe('skipped')
		expect(await requestReviewAtPeak(NOW - (MIN_USAGE_DAYS - 1) * DAY, NOW)).toBe('skipped')
		seed({ completedFlows: MIN_COMPLETED_FLOWS - 1 })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('skipped')
		expect(stored()?.completedFlows).toBe(MIN_COMPLETED_FLOWS - 1)
		expect(requestReview).not.toHaveBeenCalled()
	})

	it('requires both a new version and the 120-day cooldown', async () => {
		seed({
			completedFlows: MIN_COMPLETED_FLOWS,
			promptedAt: NOW - (REVIEW_COOLDOWN_DAYS - 1) * DAY,
			promptedVersion: '1.17.0',
		})
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('skipped')
		currentVersion.value = '1.19.0'
		expect(await requestReviewAtPeak(ONBOARDED, NOW + REVIEW_COOLDOWN_DAYS * DAY)).toBe('requested')
	})

	it('spends the attempt even when the native store call fails', async () => {
		requestReview.mockRejectedValueOnce(new Error('unavailable'))
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('requested')
		expect(stored()?.promptedAt).toBe(NOW)
	})

	it('skips cleanly when the native InAppReview plugin is not linked (direct APK)', async () => {
		nativePlatform.value = true
		reviewPluginAvailable.value = false
		distribution.value = 'android-play'
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('skipped')
		expect(requestReview).not.toHaveBeenCalled()
		expect(stored()?.promptedAt).toBeNull()
	})

	it('calls the native InAppReview plugin on Play builds where it is linked', async () => {
		nativePlatform.value = true
		reviewPluginAvailable.value = true
		distribution.value = 'android-play'
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		expect(await requestReviewAtPeak(ONBOARDED, NOW)).toBe('requested')
		expect(requestReview).toHaveBeenCalledTimes(1)
	})
})

describe('the manual review entry', () => {
	it('shares the automatic cooldown and remembers the current version', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		await markReviewOffered(NOW)
		expect(stored()).toMatchObject({ promptedAt: NOW, promptedVersion: '1.18.0' })
		expect(await requestReviewAtPeak(ONBOARDED, NOW + REVIEW_COOLDOWN_DAYS * DAY + 1))
			.toBe('skipped')
	})
})

describe('deleting all local data', () => {
	it('clears the counters so a fresh start behaves like a fresh install', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS, promptedAt: NOW })
		await clearReviewState()
		expect(stored()).toBeNull()
	})
})

describe('concurrent review opportunities', () => {
	it('spends a single native attempt when two completion events coincide', async () => {
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		await Promise.all([requestReviewAtPeak(ONBOARDED, NOW), requestReviewAtPeak(ONBOARDED, NOW)])
		expect(requestReview).toHaveBeenCalledTimes(1)
	})
})


describe('a pause after completing a task', () => {
	it('asks only after resting, with the same eligibility', async () => {
		vi.useFakeTimers()
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		const cancel = requestReviewAfterPause(Date.now() - 8 * DAY)
		await vi.advanceTimersByTimeAsync(2499)
		expect(requestReview).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(requestReview).toHaveBeenCalledOnce()
		cancel()
		vi.useRealTimers()
	})
	it.each(['pointerdown', 'keydown', 'visibilitychange', 'focusin'])(
		'cancels when the person continues or leaves: %s', async event => {
			vi.useFakeTimers()
			seed({ completedFlows: MIN_COMPLETED_FLOWS })
			const cancel = requestReviewAfterPause(Date.now() - 8 * DAY)
			document.dispatchEvent(new Event(event))
			await vi.advanceTimersByTimeAsync(3000)
			expect(requestReview).not.toHaveBeenCalled()
			cancel()
			vi.useRealTimers()
		},
	)
	it('does not ask inside a modal or after the context has changed', async () => {
		vi.useFakeTimers()
		seed({ completedFlows: MIN_COMPLETED_FLOWS })
		const modal = document.createElement('div')
		modal.setAttribute('role', 'dialog')
		document.body.append(modal)
		requestReviewAfterPause(Date.now() - 8 * DAY)
		await vi.advanceTimersByTimeAsync(3000)
		modal.remove()
		requestReviewAfterPause(Date.now() - 8 * DAY, () => false)
		await vi.advanceTimersByTimeAsync(3000)
		expect(requestReview).not.toHaveBeenCalled()
		vi.useRealTimers()
	})
})
