export type WatchLeg = 'outbound' | 'inbound'

export interface WatchDay {
	leg: WatchLeg
	isoDay: string
	price: number | null
	from: string
	to: string
	/** This exact day already has a watch of its own on this route. */
	watched: boolean
}

export const defaultWatchThreshold = (price: number | null): string =>
	(typeof price === 'number' && Number.isFinite(price)
		? Math.max(0.01, Math.round((price - 1) * 100) / 100).toFixed(2)
		: '')

const THRESHOLD_PATTERN = /^\d+(?:[.,]\d{1,2})?$/

export const parsedThreshold = (value: string): number | null => {
	const trimmed = value.trim()
	if (!THRESHOLD_PATTERN.test(trimmed)) {
		return null
	}
	const cents = Math.round(Number(trimmed.replace(',', '.')) * 100)
	return Number.isFinite(cents) && cents >= 1 ? cents / 100 : null
}

/** The parsed limit stored for one direction, or null while it is missing or invalid. */
export const limitFor = (limits: Record<string, string>, leg: WatchLeg): number | null =>
	parsedThreshold(limits[leg] ?? '')

export const legDirection = (leg: WatchLeg): string => (leg === 'inbound' ? 'R\u00fcckfahrt' : 'Hinfahrt')

export const dayDirection = (day: WatchDay, roundTrip: boolean): string =>
	(roundTrip ? legDirection(day.leg) : 'Diese Fahrt')

/** The state a watch button names: already watched, being added, or ready. */
export const watchActionLabel = (
	watched: boolean,
	busy: boolean,
	labels: { watched: string, busy: string, idle: string },
): string => {
	if (watched) {
		return labels.watched
	}
	return busy ? labels.busy : labels.idle
}
