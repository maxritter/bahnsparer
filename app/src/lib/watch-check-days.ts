// Which days a watch covers, what it reports, and how its notifications are
// keyed. Split out of watch-check.ts, which re-exports every name here; it runs
// in the Background Runner too, so no Intl, URL or DOM.

import { addDays, upcomingDays, weekdayIndex } from './calendar.js'
import { MAX_REPEAT_WEEKS, type FareFilters, type WatchConfig, type WeekdayRule } from './types.js'
import { utf16CodeUnitAt } from './utf16-code-unit.js'

/**
 * Days a recurring rule covers, always counted from today.
 *
 * Re-expanded on every run rather than stored, which is the whole point: a rule
 * that reached eight weeks when it was created still reaches eight weeks two
 * months later, where a stored list would have run out and gone quiet.
 */
const repeatDays = ({ weekdays, weeks }: WeekdayRule, today: string): string[] => {
	const wanted = weekdays.filter(day => day >= 0 && day <= 6)
	if (wanted.length === 0) {
		return []
	}
	const span = Math.max(1, Math.min(MAX_REPEAT_WEEKS, Math.round(weeks))) * 7
	const days: string[] = []
	for (let i = 0; i <= span; i++) {
		const isoDay = addDays(today, i)
		if (wanted.includes(weekdayIndex(isoDay))) {
			days.push(isoDay)
		}
	}
	return days
}

/** Reasons that keep their own notification id beside the drop of the same day. */
const SEPARATE_ID_REASONS = new Set(['rise', 'operator', 'flix'])

/** Wraps to a signed 32-bit integer, the way the hash has always overflowed. */
const toInt32 = (value: number): number => Math.imul(value, 1)

/**
 * The notification id for one alert.
 *
 * Must be a 32-bit int, and must be stable per (watch, day, direction) so a
 * repeated alert replaces the old one instead of stacking up - while "der Preis
 * ist gefallen" and "der Preis ist gestiegen" keep separate ids, because they
 * are opposite messages about the same day and a shared id lets whichever
 * arrives second silently erase the other.
 *
 * Defined once and used by BOTH the runner and the foreground path. They used
 * to carry a copy each and had already drifted - the foreground copy omitted
 * the rise suffix - which is exactly the bug this comment describes.
 */
export const alertNotificationId = (watchId: string, isoDay: string, reason: string): number => {
	const key = SEPARATE_ID_REASONS.has(reason)
		? `${watchId}:${isoDay}:${reason}`
		: `${watchId}:${isoDay}`
	// One term per code point, and an astral character contributes only its
	// first UTF-16 unit (the former `charCodeAt(0)`): scheduled notifications
	// keep these ids, so they must never change.
	let hash = 0
	for (const char of key) {
		hash = toInt32(Math.imul(hash, 31) + utf16CodeUnitAt(char, 0))
	}
	return Math.abs(hash) % 2147483647
}

/**
 * Which watch and day a tapped notification belongs to.
 *
 * The id is a one-way hash, so it is resolved by hashing the candidates rather
 * than by decoding it. That is deliberate: the alternative is attaching a
 * payload to the notification, and the Background Runner's own
 * `CapacitorNotifications.schedule` is not documented to carry one - a guess
 * there would fail silently on one platform, which is the failure mode this
 * whole file exists to avoid.
 */
export const resolveAlertNotification = (
	id: number,
	watches: WatchConfig[],
	today: string,
): { watchId: string, isoDay: string, reason: string } | null => {
	for (const watch of watches) {
		for (const isoDay of watchedDays(watch, today)) {
			// `flix` keeps taps on notifications scheduled by older builds working.
			const reason = ['drop', 'rise', 'operator', 'flix']
				.find(candidate => alertNotificationId(watch.id, isoDay, candidate) === id)
			if (reason) {
				// The reason travels with the hit (11a, 2026-09-18): a drop is
				// good news and a rise is not, and the caller may care.
				return { watchId: watch.id, isoDay, reason }
			}
		}
	}
	return null
}

/**
 * What this watch reports, derived from what it is.
 *
 * Two checkboxes used to ask this, and neither could be answered without
 * knowing how the detection works. The shape of the watch already contains the
 * answer, and the watch list renders its description from this same function -
 * so the card can never promise something the background run does not do.
 *
 * `everyLow` - a limit is a statement about which prices are worth a message,
 * so a new low still above it is not one. Without a limit there is nothing else
 * the watch could ever say, so every new low is reported; that is the traveller
 * who named a travel day and cannot name a fair price for it.
 *
 * `rises` - a Sparpreis is a contingent, and the move that costs money is the
 * cheap one selling out rather than the fare falling. On a fixed travel day
 * that is the most actionable thing that can happen, because the day cannot be
 * swapped. On a rolling window there is always another day, so the same message
 * is noise - which is exactly why it used to be off by default and why nobody
 * could tell when to switch it on.
 */
export const alertsOn = (watch: WatchConfig): { everyLow: boolean, rises: boolean } => ({
	everyLow: watch.threshold === null,
	rises: (watch.dates?.length ?? 0) > 0 || watch.repeat !== undefined,
})

/**
 * The filters a watch may keep: the ones the background run can actually apply.
 *
 * `minPunctualPercent` and `minScore` are not among them. Both need the roughly 0.5 MB
 * delay table, which the Background Runner deliberately does not ship, and
 * `cheapestUnderFilters` has no parameter to pass a lookup through even in the
 * foreground - so a stored one matched every connection while the day view hid
 * some of them. The watch alerted on a train its own search result would not
 * have shown.
 *
 * Dropping them here rather than hiding the controls is the honest fix: they
 * work where the table is loaded, and a watch simply never claims them. Same
 * rule as `watchedDays` - a card may not promise something the run does not do.
 * Lift this once a route-scoped slice of the table can reach the runner.
 */
export const watchableFilters = (filters: FareFilters): FareFilters =>
	({ ...filters, minPunctualPercent: null, minScore: null })

/** Exact dates still ahead, in travel order, or null when the watch has none. */
const exactDays = (dates: string[] | undefined, today: string): string[] | null =>
	(dates && dates.length > 0
		? dates.filter(isoDay => isoDay >= today).sort((a, b) => a.localeCompare(b))
		: null)

/**
 * The days one watch monitors: its recurring rule if it has one, else its exact
 * dates, else the rolling window. Dates that have passed are dropped rather than
 * requested - DB prices nothing for them and the watch would burn a request per
 * run.
 *
 * The one place that answers this question. The watch list renders from it too,
 * so a card can never claim to cover days the background run does not check.
 */
export const watchedDays = (
	watch: WatchConfig & { completedDays?: string[] },
	today: string,
): string[] => {
	const completed = new Set(watch.completedDays ?? [])
	const repeated = watch.repeat ? repeatDays(watch.repeat, today) : []
	const days = repeated.length > 0
		? repeated
		: exactDays(watch.dates, today) ?? upcomingDays(watch.days, today)
	return days.filter(isoDay => !completed.has(isoDay))
}
