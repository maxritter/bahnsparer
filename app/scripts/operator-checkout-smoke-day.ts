// Travel days for the operator checkout smoke samples.

/**
 * The first `weekday` (0 = Sunday) at least `ahead` days after `today`, as
 * YYYY-MM-DD. Fixed sample days go stale once they pass, and a provider then
 * has nothing left to sell. A day three weeks out is usually on sale; pin
 * `--day` when a holiday or a sales horizon leaves a provider without seats.
 */
export const upcomingSampleDay = (weekday: number, ahead = 21, today = new Date()): string => {
	const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + ahead))
	day.setUTCDate(day.getUTCDate() + ((weekday - day.getUTCDay() + 7) % 7))
	return day.toISOString().slice(0, 10)
}

/** A pinned `--day`: a real calendar day written YYYY-MM-DD, or an error naming the flag. */
export const pinnedSampleDay = (value: string): string => {
	const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
	if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
		throw new Error(`Invalid --day ${JSON.stringify(value)}; expected YYYY-MM-DD`)
	}
	return value
}
