import { CHRISTMAS_CAMPAIGN } from './christmas-campaign.js'

export type ChristmasProgress = {
	donatedCents: number
	goalCents: number | null
	checkedAt: number
}

export const CHRISTMAS_PROGRESS_URL = `https://api.betterplace.org/de/api_v4/fundraising_events/${CHRISTMAS_CAMPAIGN.id}.json`
export const CHRISTMAS_PROGRESS_INTERVAL = 5 * 60_000
const CACHE_KEY = `bahnsparer.christmas-progress.${CHRISTMAS_CAMPAIGN.id}`

const cents = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export const parseChristmasProgress = (value: unknown, now: number): ChristmasProgress | null => {
	if (!value || typeof value !== 'object' || !Number.isFinite(now)) {
		return null
	}
	const data = value as Record<string, unknown>
	if (data.id !== CHRISTMAS_CAMPAIGN.id || !cents(data.donated_amount_in_cents)) {
		return null
	}
	const goal = data.requested_amount_in_cents
	if (goal !== null && !cents(goal)) {
		return null
	}
	return {
		donatedCents: data.donated_amount_in_cents,
		goalCents: goal === 0 ? null : goal,
		checkedAt: now
	}
}

export const readChristmasProgress = (): ChristmasProgress | null => {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
		if (!stored || typeof stored !== 'object') {
			return null
		}
		const data = stored as Record<string, unknown>
		if (typeof data.checkedAt !== 'number' || data.checkedAt > Date.now()) {
			return null
		}
		return parseChristmasProgress({
			id: CHRISTMAS_CAMPAIGN.id,
			donated_amount_in_cents: data.donatedCents,
			requested_amount_in_cents: data.goalCents
		}, data.checkedAt)
	} catch {
		return null
	}
}

export const fetchChristmasProgress = async (signal?: AbortSignal): Promise<ChristmasProgress> => {
	const response = await fetch(CHRISTMAS_PROGRESS_URL, {
		credentials: 'omit', referrerPolicy: 'no-referrer', signal
	})
	if (!response.ok) {
		throw new Error('Could not load campaign progress')
	}
	const progress = parseChristmasProgress(await response.json(), Date.now())
	if (!progress) {
		throw new Error('Invalid campaign progress')
	}
	try { localStorage.setItem(CACHE_KEY, JSON.stringify(progress)) } catch { /* The current total remains usable without storage. */ }
	return progress
}
