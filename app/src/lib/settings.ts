// User settings, and the migration that carries an older install forward.
//
// Everything here is a plain value object so the whole store can be written as
// one JSON blob and read back synchronously enough for a first paint. Nothing
// in this module touches the DOM or Intl, because the Background Runner reads
// the same shapes.

import { migrateSearchSort, type SearchSort } from './filters.js'
import { migrateVouchers, type DbVoucher } from './voucher.js'
import {
	ALL_PRODUCTS, DEFAULT_REPEAT_WEEKS, defaultFareOptions, MAX_REPEAT_WEEKS, noFilters,
	type FareFilters, type FareOptions, type ProductKey, type Traveller, type WatchConfig, type WeekdayRule,
} from './types.js'
import type { AppLocale } from './i18n-core.js'

export const SETTINGS_VERSION = 11

export type DayViewPreference = 'calendar' | 'list'

/**
 * Only decisions a traveller can actually have an opinion about.
 *
 * The request budget, the cache lifetime and the days-per-background-run used to
 * live here as selects. They were the app's own plumbing wearing a settings
 * screen: nobody can answer "how many days per background run" without first
 * learning how DB's rate limiting works, and the honest answer never varied.
 * They are constants now (CACHE_MINUTES in history.ts, DEFAULT_DAYS_PER_RUN in
 * watch-check.ts) and the screen only asks what a person can decide.
 */
export interface Settings {
	version: number
	/** German remains the default; English is an explicit traveller choice. */
	language: AppLocale
	/** The day view a new flexible search opens in; session changes stay local. */
	dayView: DayViewPreference
	/** Search defaults a new search starts from. */
	defaults: {
		firstClass: boolean
		/** Add the cheapest first-class connection when a second-class day opens. */
		compareFirstClass: boolean
		travellers: Traveller[]
		/** Whether new searches require a connection that carries one bicycle. */
		bikeCarriage: boolean
		products: ProductKey[]
		maxTransfers: number | null
		minTransferMinutes: number | null
		/**
		 * Filters a new search starts with.
		 *
		 * New installations limit extra travel time to one hour relative to the
		 * fastest otherwise matching connection of the day. The active chip can
		 * remove that limit. Existing saved choices stay unchanged; night trips,
		 * buses and replacement services remain included.
		 */
		filters: FareFilters
		/**
		 * The order a connection list opens in.
		 *
		 * Kept here rather than only in the session, because the traveller who
		 * asked for it wanted it to stop coming back: "Wenn man nicht die
		 * empfohlene Sortierung will, muss man manuell jedes mal wieder umstellen"
		 * (Play review, 1.15.0).
		 */
		sort: SearchSort
		/**
		 * Personal DB vouchers ("10 EUR ab 29,99 EUR"), largest first. They
		 * lower the price the app shows for a DB booking; the code itself is
		 * typed at bahn.de. Not part of a search: DB is asked the same question
		 * with or without them.
		 */
		vouchers: DbVoucher[]
	}
	/** @deprecated Migrated into defaults.travellers in settings version 6. */
	ownsDeutschlandTicket: boolean
	/** Official ticket shops skipped for the selected-connection price check. */
	hiddenTicketSellers: string[]
	/** Official seat shops skipped for the separate-reservation price check. */
	hiddenReservationProviders: string[]
}

export const defaultSettings = (): Settings => ({
	version: SETTINGS_VERSION,
	language: 'de',
	dayView: 'calendar',
	defaults: {
		firstClass: false,
		compareFirstClass: true,
		travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		products: [...ALL_PRODUCTS],
		maxTransfers: null,
		minTransferMinutes: null,
		filters: { ...noFilters(), maxExtraDurationMinutes: 60 },
		sort: 'recommended',
		vouchers: [],
	},
	ownsDeutschlandTicket: false,
	hiddenTicketSellers: [],
	hiddenReservationProviders: [],
})

/** Search options seeded from the user's defaults. */
export const optionsFromSettings = (settings: Settings): FareOptions => ({
	...defaultFareOptions(),
	firstClass: settings.defaults.firstClass,
	travellers: settings.defaults.travellers.map(traveller => ({ ...traveller })),
	bikeCarriage: settings.defaults.bikeCarriage,
	products: [...settings.defaults.products],
	maxTransfers: settings.defaults.maxTransfers,
	minTransferMinutes: settings.defaults.minTransferMinutes,
})

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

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
	if (!isLegacyOptions(raw)) return base

	const bahncard = raw.bahncard === 25 ? 'BC25_2' : raw.bahncard === 50 ? 'BC50_2' : null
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
	if (typeof raw !== 'object' || raw === null) return base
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

const providerIds = (raw: unknown): string[] => Array.isArray(raw)
	? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))]
	: []

/**
 * Watched dates, or undefined for a rolling watch.
 *
 * Hardened rather than trusted: this value reaches the Background Runner, where
 * a `.filter` on something that turned out not to be an array throws inside the
 * event handler and takes the whole run down with no visible error. A backup
 * file is untrusted input, and so is anything written by a future build.
 */
const migrateDates = (raw: unknown): string[] | undefined => {
	if (!Array.isArray(raw)) return undefined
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

/**
 * A recurring rule, hardened the same way `dates` is.
 *
 * This value reaches the Background Runner, where a rule whose `weekdays` turned
 * out not to be an array throws inside the event handler and takes the whole run
 * down with no visible error.
 */
const migrateRepeat = (raw: unknown): WeekdayRule | undefined => {
	if (typeof raw !== 'object' || raw === null) return undefined
	const rule = raw as Partial<WeekdayRule>
	if (!Array.isArray(rule.weekdays)) return undefined
	const weekdays = rule.weekdays.filter(
		(day): day is number => typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6,
	)
	if (weekdays.length === 0) return undefined
	const weeks = typeof rule.weeks === 'number' && Number.isFinite(rule.weeks) ? Math.round(rule.weeks) : DEFAULT_REPEAT_WEEKS
	return { weekdays, weeks: Math.max(1, Math.min(MAX_REPEAT_WEEKS, weeks)) }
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
		options: isCurrentOptions(raw.options)
			// An option object written before via-stops existed has no `via` key, and
			// fareRequestBody reads its length unconditionally.
			? {
				...defaultFareOptions(),
				...raw.options,
				travellers: raw.options.travellers.map(traveller => ({
					...traveller,
					deutschlandTicket: traveller.deutschlandTicket === true,
				})),
			}
			: migrateFareOptions(raw.options, raw.filters),
		filters: migrateFilters(raw.filters),
		threshold: migratePriceLimit(raw.threshold),
		dates: migrateDates(raw.dates),
		repeat: migrateRepeat(raw.repeat),
	}
}

/**
 * Reads settings written by any previous build.
 *
 * Fields are copied one by one rather than spread, so a knob removed from the
 * app (`cacheMinutes`, `daysPerRun`, `showIntervalStrip`) does not survive in
 * storage as a stray key that later reads like live configuration.
 */
export const migrateSettings = (raw: unknown): Settings => {
	const base = defaultSettings()
	if (typeof raw !== 'object' || raw === null) return base
	const stored = raw as Partial<Settings>
	const legacyDeutschlandTicket = stored.ownsDeutschlandTicket === true
	/*
	 * The weeks preference is gone (2026-08-24): every search opens on one
	 * week, and the range is extended to at most two directly in the date
	 * fields. Stripped here so a stored value does not ride along forever.
	 */
	const storedDefaults: Partial<Settings['defaults']> = { ...(stored.defaults ?? {}) }
	delete (storedDefaults as { weeks?: unknown }).weeks
	/*
	 * The shipped default stopped hiding night trains in settings version 10.
	 * An install written before that carries `overnight: 'exclude'` because that
	 * WAS the default, so it is cleared once - otherwise every existing device
	 * keeps hiding the connections this change exists to show, and the traveller
	 * who reported them missing would still not see them. A later "ohne
	 * Nachtzug" chosen in the filter sheet or in Profil is written at version 10
	 * and stays.
	 */
	const storedVersion = typeof stored.version === 'number' ? stored.version : 0
	// Older installs without stored filters were unrestricted. Keep that choice;
	// only a new settings object receives the factory's extra-duration limit.
	const storedFilters = stored.defaults?.filters
		? migrateFilters(stored.defaults.filters)
		: noFilters()
	const filters: FareFilters = storedVersion < 10 && storedFilters.overnight === 'exclude'
		? { ...storedFilters, overnight: 'any' }
		: storedFilters
	const storedTravellers = stored.defaults?.travellers
	const travellers = Array.isArray(storedTravellers) && storedTravellers.length > 0
		? storedTravellers.map(traveller => ({
			...traveller,
			deutschlandTicket: traveller.deutschlandTicket === true ||
				(legacyDeutschlandTicket && traveller.deutschlandTicket === undefined),
		}))
		: base.defaults.travellers.map(traveller => ({
			...traveller,
			deutschlandTicket: legacyDeutschlandTicket,
		}))
	return {
		version: SETTINGS_VERSION,
		language: stored.language === 'en' ? 'en' : 'de',
		dayView: stored.dayView === 'list' ? 'list' : 'calendar',
		defaults: {
			...base.defaults,
			...storedDefaults,
			travellers,
			filters,
			maxTransfers: typeof storedDefaults.maxTransfers === 'number' &&
				Number.isInteger(storedDefaults.maxTransfers) && storedDefaults.maxTransfers >= 0
				? storedDefaults.maxTransfers : null,
			minTransferMinutes: typeof storedDefaults.minTransferMinutes === 'number' &&
				Number.isInteger(storedDefaults.minTransferMinutes) && storedDefaults.minTransferMinutes >= 0
				? storedDefaults.minTransferMinutes : null,
			sort: migrateSearchSort(stored.defaults?.sort),
			vouchers: migrateVouchers(stored.defaults?.vouchers),
		},
		ownsDeutschlandTicket: false,
		hiddenTicketSellers: providerIds(stored.hiddenTicketSellers),
		hiddenReservationProviders: providerIds(stored.hiddenReservationProviders),
	}
}
