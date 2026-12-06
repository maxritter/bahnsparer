// Date and clock capture groups read from DB's regional ticket condition texts
// (`regional-ticket-recommendations-time.ts`). Every reader returns null for a
// missing or impossible value instead of guessing one.

export interface Clock {
	hours: number
	minutes: number
}

export const validDay = (day: string): boolean => {
	const date = new Date(`${day}T12:00:00Z`)
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}

const validClock = (hours: string, minutes: string): boolean => Number(hours) < 24 && Number(minutes) < 60

/** A valid "DD.MM.YYYY" from the three capture groups starting at `index`, as an ISO day. */
export const dayAt = (match: RegExpExecArray, index: number): string | null => {
	const dd = match[index]
	const mm = match[index + 1]
	const yyyy = match[index + 2]
	if (dd === undefined || mm === undefined || yyyy === undefined) {
		return null
	}
	const day = `${yyyy}-${mm}-${dd}`
	return validDay(day) ? day : null
}

/** A valid "HH:MM" from the two capture groups starting at `index`. */
export const clockAt = (match: RegExpExecArray, index: number): Clock | null => {
	const hours = match[index]
	const minutes = match[index + 1]
	if (hours === undefined || minutes === undefined || !validClock(hours, minutes)) {
		return null
	}
	return { hours: Number(hours), minutes: Number(minutes) }
}
