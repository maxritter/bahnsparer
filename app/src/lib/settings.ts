// User settings, and the migration that carries an older install forward.
//
// Everything here is a plain value object so the whole store can be written as
// one JSON blob and read back synchronously enough for a first paint. Nothing
// in this module touches the DOM or Intl, because the Background Runner reads
// the same shapes.

import { migrateSearchSort, type SearchSort } from './filters.js'
import { isDiscountCard } from './labels.js'
import { migrateVouchers, type DbVoucher } from './voucher.js'
import {
	ALL_PRODUCTS, defaultFareOptions, noFilters,
	type FareFilters, type FareOptions, type ProductKey, type Traveller,
} from './types.js'
import type { AppLocale } from './i18n-core.js'
import { migrateFilters } from './settings-watch-migration.js'

export { migrateFareOptions, migrateFilters, migrateWatchConfig } from './settings-watch-migration.js'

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
// Migration (watch and filter migration lives in settings-watch-migration.ts)
// ---------------------------------------------------------------------------

const providerIds = (raw: unknown): string[] => Array.isArray(raw)
	? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))]
	: []

/**
 * A stored settings object as an older build may have written it. The
 * Deutschland-Ticket flag is read here as the legacy field it is; the current
 * shape keeps it only as a deprecated, always-false member.
 */
type StoredSettings = Omit<Partial<Settings>, 'ownsDeutschlandTicket'> & { ownsDeutschlandTicket?: unknown }

const nonNegativeIntegerOrNull = (value: unknown): number | null =>
	(typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null)

/*
 * The shipped default stopped hiding night trains in settings version 10.
 * An install written before that carries `overnight: 'exclude'` because that
 * WAS the default, so it is cleared once - otherwise every existing device
 * keeps hiding the connections this change exists to show, and the traveller
 * who reported them missing would still not see them. A later "ohne
 * Nachtzug" chosen in the filter sheet or in Profil is written at version 10
 * and stays.
 */
const migrateDefaultFilters = (stored: StoredSettings): FareFilters => {
	const storedVersion = typeof stored.version === 'number' ? stored.version : 0
	// Older installs without stored filters were unrestricted. Keep that choice;
	// only a new settings object receives the factory's extra-duration limit.
	const storedFilters = stored.defaults?.filters
		? migrateFilters(stored.defaults.filters)
		: noFilters()
	if (storedVersion < 10 && storedFilters.overnight === 'exclude') {
		return { ...storedFilters, overnight: 'any' }
	}
	return storedFilters
}

const migrateDefaultTravellers = (
	storedTravellers: Traveller[] | undefined,
	fallback: Traveller[],
	legacyDeutschlandTicket: boolean,
): Traveller[] => {
	if (!Array.isArray(storedTravellers) || storedTravellers.length === 0) {
		return fallback.map(traveller => ({
			...traveller,
			deutschlandTicket: legacyDeutschlandTicket,
		}))
	}
	return storedTravellers.map(traveller => ({
		...traveller,
		bahncard: isDiscountCard(traveller.bahncard) ? traveller.bahncard : null,
		deutschlandTicket: traveller.deutschlandTicket === true ||
			(legacyDeutschlandTicket && traveller.deutschlandTicket === undefined),
	}))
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
	if (typeof raw !== 'object' || raw === null) {
		return base
	}
	const stored = raw as StoredSettings
	const legacyDeutschlandTicket = stored.ownsDeutschlandTicket === true
	/*
	 * The weeks preference is gone (2026-08-24): every search opens on one
	 * week, and the range is extended to at most two directly in the date
	 * fields. Stripped here so a stored value does not ride along forever.
	 */
	const storedDefaults: Partial<Settings['defaults']> = { ...stored.defaults }
	delete (storedDefaults as { weeks?: unknown }).weeks
	const filters = migrateDefaultFilters(stored)
	const travellers = migrateDefaultTravellers(stored.defaults?.travellers, base.defaults.travellers, legacyDeutschlandTicket)
	return {
		version: SETTINGS_VERSION,
		language: stored.language === 'en' ? 'en' : 'de',
		dayView: stored.dayView === 'list' ? 'list' : 'calendar',
		defaults: {
			...base.defaults,
			...storedDefaults,
			travellers,
			filters,
			maxTransfers: nonNegativeIntegerOrNull(storedDefaults.maxTransfers),
			minTransferMinutes: nonNegativeIntegerOrNull(storedDefaults.minTransferMinutes),
			sort: migrateSearchSort(stored.defaults?.sort),
			vouchers: migrateVouchers(stored.defaults?.vouchers),
		},
		ownsDeutschlandTicket: false,
		hiddenTicketSellers: providerIds(stored.hiddenTicketSellers),
		hiddenReservationProviders: providerIds(stored.hiddenReservationProviders),
	}
}
