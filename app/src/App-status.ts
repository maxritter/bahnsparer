import type { ICloudSyncStatus, SyncPlatform } from './components/SyncSettings.js'
import type { ICloudDeletionResult, ICloudSyncResult, ICloudSyncState } from './lib/icloud-sync-service.js'
import { arrivalDelayMinutes, type TrackedJourney } from './lib/journeys.js'
import { addDays, todayInBerlin } from './lib/calendar.js'
import { hasActiveFilters, type FareFilters, type Watch } from './lib/types.js'

/** `1 neue Reise`, `3 neue Reisen`: a count with the matching German noun. */
export const countLabel = (count: number, one: string, many: string): string =>
	`${count} ${count === 1 ? one : many}`

/** The one-line result of an account import, or null when nothing is worth saying. */
export const dbImportMessage = (added: number, total: number, failed: number): string | null => {
	if (added > 0) {
		return `${countLabel(added, 'neue Reise', 'neue Reisen')} \u00fcbernommen.`
	}
	return total > 0 && failed === 0 ? 'Reisen sind aktuell.' : null
}

export const syncPlatformFor = (native: boolean, capacitorPlatform: string): SyncPlatform => {
	if (!native) {
		return 'web'
	}
	return capacitorPlatform === 'ios' ? 'ios' : 'android'
}

/** A failed iCloud round: `unavailable` when iCloud is off, `error` otherwise. */
const failurePhase = (status: ICloudSyncResult['status']): ICloudSyncStatus['phase'] =>
	status === 'unavailable' ? 'unavailable' : 'error'

const deletionMessage = (status: ICloudDeletionResult['status']): string => {
	if (status === 'ready') {
		return 'Bahnsparer-Daten wurden auf diesem Ger\u00e4t und in iCloud gel\u00f6scht.'
	}
	if (status === 'accountChanged') {
		return 'Wechsle zum zuvor verwendeten iCloud-Account, um die Daten dort zu l\u00f6schen.'
	}
	return 'Auf diesem Ger\u00e4t gel\u00f6scht. Die L\u00f6schung in iCloud wird sp\u00e4ter erneut versucht.'
}

/** What the settings row shows after a requested iCloud deletion ran. */
export const iCloudDeletionStatus = (deletion: ICloudDeletionResult): ICloudSyncStatus => ({
	enabled: deletion.state.enabled,
	phase: deletion.status === 'ready' ? 'idle' : failurePhase(deletion.status),
	lastSyncedAt: deletion.state.lastSyncedAt,
	message: deletionMessage(deletion.status),
})

/** What the settings row shows after a sync round that did not end `ready`. */
export const iCloudUnsyncedStatus = (result: ICloudSyncResult): ICloudSyncStatus => {
	if (result.status === 'accountChanged') {
		return {
			enabled: false,
			phase: 'unavailable',
			lastSyncedAt: null,
			message: 'Dein iCloud-Account hat sich ge\u00e4ndert. Aktiviere den Abgleich f\u00fcr dieses Konto erneut.',
		}
	}
	return {
		enabled: result.state.enabled,
		phase: failurePhase(result.status),
		lastSyncedAt: result.state.lastSyncedAt,
		message: null,
	}
}

/** What the settings row shows after a completed sync round. */
export const iCloudSyncedStatus = (result: ICloudSyncResult): ICloudSyncStatus => ({
	enabled: true,
	phase: 'idle',
	lastSyncedAt: result.state.lastSyncedAt,
	message: result.received > 0
		? `${countLabel(result.received, '\u00c4nderung', '\u00c4nderungen')} aus iCloud \u00fcbernommen.`
		: null,
})

/**
 * The runner's copy replaces local storage only when local storage has nothing
 * to offer and the runner does.
 */
export const recoverFromRunner = <T>(storedStatus: string, fromRunner: T[] | null): fromRunner is T[] =>
	(storedStatus === 'empty' || storedStatus === 'unreadable') && fromRunner !== null && fromRunner.length > 0

/**
 * An arrival recorded just now, and on time (11a): `Outcome`'s rule, so a
 * cancelled or late journey never counts as a good moment.
 */
export const arrivedOnTimeNow = (before: TrackedJourney, after: TrackedJourney): boolean => {
	if (arrivalDelayMinutes(before) !== null) {
		return false
	}
	const delay = arrivalDelayMinutes(after)
	const lastLeg = after.legs.at(-1)
	const onTime = delay !== null && delay < 1
	return onTime && lastLeg !== undefined && !lastLeg.cancelled
}

/** Whether this device ever left anything in iCloud that a reset must delete. */
export const hasICloudFootprint = (stored: ICloudSyncState): boolean =>
	stored.accountId !== null || stored.enabled || stored.deletePending ||
	Object.keys(stored.metadata.entries).length > 0

/** Any filter, hidden operators included, that narrows what a day shows. */
export const filtersNarrowResults = (filters: FareFilters): boolean =>
	hasActiveFilters(filters) || filters.hiddenOperators.length > 0

/**
 * The 2026-08 design says at creation time that filters ride along. Said
 * honestly: `watchableFilters` cannot carry the two score filters into the
 * runner, so a search using them gets the qualified sentence.
 */
export const watchFilterNoteFor = (filters: FareFilters): string | null => {
	if (!filtersNarrowResults(filters)) {
		return null
	}
	return filters.minPunctualPercent === null && filters.minScore === null
		? 'Aktive Filter gelten auch im Hintergrund.'
		: 'Aktive Filter gelten auch im Hintergrund \u2013 au\u00dfer P\u00fcnktlichkeit und Zuverl\u00e4ssigkeit.'
}

/** The Tag step's direction label while a round trip scans. */
export const directionLabel = (inbound: boolean): string => inbound ? 'R\u00fcckfahrt' : 'Hinfahrt'

/** What the Preise tab says once new watches are stored. */
export const watchAddedStatus = (count: number, checkedToday: boolean): string => {
	if (count === 1) {
		return checkedToday ? 'Strecke wird beobachtet und wurde sofort gepr\u00fcft.' : 'Strecke wird beobachtet.'
	}
	return checkedToday
		? 'Beide Richtungen werden beobachtet; heute wurde sofort gepr\u00fcft.'
		: 'Beide Richtungen werden beobachtet.'
}

/**
 * Whether a watch must store its dates rather than roll: it starts after
 * tomorrow, skips weekdays or ends before the searched span does.
 */
export const datedWatch = (
	span: { from: string, until: string } | undefined,
	weekdayCount: number,
	searchedUntil: string | undefined,
): boolean => {
	if (span === undefined) {
		return false
	}
	const startsLater = span.from > addDays(todayInBerlin(), 1)
	return startsLater || weekdayCount !== 7 || span.until !== searchedUntil
}

/** Nothing on screen competes with a review prompt: off Suche, no error, no tour or campaign. */
export const screenAllowsReview = ({ tab, error, tour, campaignOpen }: {
	tab: string
	error: string | null
	tour: boolean
	campaignOpen: boolean
}): boolean => tab !== 'search' && !error && !(tour || campaignOpen)

/** A one-day watch on exactly this route and travel day. */
export const watchesOnlyDay = (watch: Watch, from: string, to: string, isoDay: string): boolean => {
	const sameRoute = watch.origin.id === from && watch.destination.id === to
	return sameRoute && watch.dates?.length === 1 && watch.dates[0] === isoDay
}
