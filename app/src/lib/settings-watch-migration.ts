// Migration of stored watches and search filters written by older builds.
//
// Re-exported from settings.ts; kept apart so the settings module itself stays
// about the settings object. Like settings.ts, nothing here touches the DOM or
// Intl, because the Background Runner reads the same shapes.

import {
	DEFAULT_REPEAT_WEEKS, defaultFareOptions, MAX_REPEAT_WEEKS, noFilters,
	type FareFilters, type FareOptions, type WatchConfig, type WeekdayRule,
} from './types.js'

/** The pre-v2 option shape, kept only so stored watches can be read once. */
interface LegacyFareOptions {
	firstClass?: boolean
	bahncard?: 25 | 50 | null
	ageGroup?: 'Y' | 'E'
}

interface LegacyFilters {
	maxDurationHours?: number | null
	maxExtraDurationMinutes?: number | null
	departureAfterMinutes?: number | null
	departureBeforeMinutes?: number | null
	arrivalAfterMinutes?: number | null
	arrivalBeforeMinutes?: number | null
	maxChanges?: number | null
	excludeBus?: boolean
}

const legacyBahncard = (bahncard: LegacyFareOptions['bahncard']): 'BC25_2' | 'BC50_2' | null => {
	if (bahncard === 25) {
		return 'BC25_2'
	}
	return bahncard === 50 ? 'BC50_2' : null
}

const isLegacyOptions = (value: unknown): value is LegacyFareOptions =>
	typeof value === 'object' && value !== null && !Array.isArray((value as { travellers?: unknown }).travellers)

/**
 * Rebuilds current options from a watch saved by an older build.
 *
 * `maxChanges` moves from the local filters to `maxTransfers`, which is a
 * deliberate upgrade rather than a rename: the server-side cap surfaces cheaper
 * direct fares that were never in the response a local filter could see.
 */
export const migrateFareOptions = (raw: unknown, legacyFilters?: unknown): FareOptions => {
	const base = defaultFareOptions()
	if (!isLegacyOptions(raw)) {
		return base
	}

	const bahncard = legacyBahncard(raw.bahncard)
	const filters = (legacyFilters ?? {}) as LegacyFilters

	return {
		...base,
		firstClass: raw.firstClass === true,
		travellers: [{ type: raw.ageGroup === 'Y' ? 'JUGENDLICHER' : 'ERWACHSENER', bahncard }],
		maxTransfers: typeof filters.maxChanges === 'number' ? filters.maxChanges : null,
	}
}

export const migrateFilters = (raw: unknown): FareFilters => {
	const base = noFilters()
	if (typeof raw !== 'object' || raw === null) {
		return base
	}
	const legacy = raw as LegacyFilters & FareFilters
	return {
		maxDurationHours: legacy.maxDurationHours ?? null,
		maxExtraDurationMinutes: legacy.maxExtraDurationMinutes ?? null,
		departureAfterMinutes: legacy.departureAfterMinutes ?? null,
		departureBeforeMinutes: legacy.departureBeforeMinutes ?? null,
		arrivalAfterMinutes: legacy.arrivalAfterMinutes ?? null,
		arrivalBeforeMinutes: legacy.arrivalBeforeMinutes ?? null,
		excludeBus: legacy.excludeBus === true,
		// Field by field, like everything else here: a stored filter written
		// before providers existed has none, and an absent list means "hide
		// nobody", which is the right default for a provider added later too.
		hiddenOperators: Array.isArray(legacy.hiddenOperators)
			? legacy.hiddenOperators.filter((id): id is string => typeof id === 'string')
			: [],
		maxOccupancy: legacy.maxOccupancy ?? null,
		minPunctualPercent: legacy.minPunctualPercent ?? null,
		minScore: legacy.minScore ?? null,
		maxTransferWaitMinutes: legacy.maxTransferWaitMinutes ?? null,
		overnight: legacy.overnight === 'exclude' || legacy.overnight === 'only' ? legacy.overnight : 'any',
		excludeDisrupted: legacy.excludeDisrupted === true,
	}
}

/** True once a watch already carries the current option shape. */
const isCurrentOptions = (value: unknown): boolean =>
	typeof value === 'object' && value !== null && Array.isArray((value as { travellers?: unknown }).travellers)

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Watched dates, or undefined for a rolling watch.
 *
 * Hardened rather than trusted: this value reaches the Background Runner, where
 * a `.filter` on something that turned out not to be an array throws inside the
 * event handler and takes the whole run down with no visible error. A backup
 * file is untrusted input, and so is anything written by a future build.
 */
const migrateDates = (raw: unknown): string[] | undefined => {
	if (!Array.isArray(raw)) {
		return undefined
	}
	const days = raw.filter((day): day is string => typeof day === 'string' && ISO_DAY.test(day))
	return days.length > 0 ? days : undefined
}

/**
 * A price limit, or null for a watch that reports every new low instead.
 *
 * A watch stored before the limit became optional always carries a number, and
 * it keeps it: dropping it here would silently turn a limit the traveller chose
 * into a different kind of alert on the next app start.
 */
const migratePriceLimit = (raw: unknown): number | null =>
	(typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null)

const isWeekday = (day: unknown): day is number =>
	typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6

const repeatWeeks = (weeks: unknown): number => {
	const rounded = typeof weeks === 'number' && Number.isFinite(weeks) ? Math.round(weeks) : DEFAULT_REPEAT_WEEKS
	return Math.max(1, Math.min(MAX_REPEAT_WEEKS, rounded))
}

/**
 * A recurring rule, hardened the same way `dates` is.
 *
 * This value reaches the Background Runner, where a rule whose `weekdays` turned
 * out not to be an array throws inside the event handler and takes the whole run
 * down with no visible error.
 */
const migrateRepeat = (raw: unknown): WeekdayRule | undefined => {
	if (typeof raw !== 'object' || raw === null) {
		return undefined
	}
	const rule = raw as Partial<WeekdayRule>
	if (!Array.isArray(rule.weekdays)) {
		return undefined
	}
	const weekdays = rule.weekdays.filter(isWeekday)
	if (weekdays.length === 0) {
		return undefined
	}
	return { weekdays, weeks: repeatWeeks(rule.weeks) }
}

const migrateWatchOptions = (raw: WatchConfig): FareOptions => {
	if (!isCurrentOptions(raw.options)) {
		return migrateFareOptions(raw.options, raw.filters)
	}
	// An option object written before via-stops existed has no `via` key, and
	// fareRequestBody reads its length unconditionally.
	return {
		...defaultFareOptions(),
		...raw.options,
		travellers: raw.options.travellers.map(traveller => ({
			...traveller,
			deutschlandTicket: traveller.deutschlandTicket === true,
		})),
	}
}

export const migrateWatchConfig = (raw: WatchConfig): WatchConfig => {
	// Spread first, then drop what the app no longer has an opinion about.
	// `alertOnDrop` and `alertOnRise` were switches asking the traveller to
	// model the detection algorithm; what a watch reports now follows from what
	// it is (see `alertsOn` in watch-check.ts). Left in place they would read
	// back as live configuration that nothing honours.
	//
	// `history` goes the same way. It was a 60-point rollup of window lows,
	// replaced by the per-day observations in watch-history.ts. A stored array is
	// dropped rather than converted, and that is acceptable: it is an observation
	// cache the background run refills within a couple of cycles, not something
	// the traveller authored. Two sources for one line on screen would be worse
	// than a short gap.
	const keptRecord = { ...raw } as Record<string, unknown>
	delete keptRecord.alertOnDrop
	delete keptRecord.alertOnRise
	delete keptRecord.history
	const kept = keptRecord as unknown as WatchConfig
	return {
		...kept,
		options: migrateWatchOptions(raw),
		filters: migrateFilters(raw.filters),
		threshold: migratePriceLimit(raw.threshold),
		dates: migrateDates(raw.dates),
		repeat: migrateRepeat(raw.repeat),
	}
}
