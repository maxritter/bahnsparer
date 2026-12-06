import { describe, expect, it } from 'vitest'
import {
	defaultSettings, migrateFareOptions, migrateFilters, migrateSettings, migrateWatchConfig, optionsFromSettings,
	type Settings,
} from '../../src/lib/settings.js'
import {
	defaultFareOptions, emptyWatchState, noFilters, toWatchConfig,
	type FareOptions, type Traveller, type WatchConfig,
} from '../../src/lib/types.js'

/** The object's own fields by name, so a test can look for keys its type no longer declares. */
const fieldsOf = (value: object): Record<string, unknown> => ({ ...value })

/**
 * A watch record as storage hands it to `migrateWatchConfig`: written by an
 * older build, or junk from a backup file. The migration is typed
 * `(raw: WatchConfig)`, but its whole job is to repair records that do not
 * match that type (`decodeWatchConfigs` in storage.ts casts the parsed JSON
 * the same way), so these tests deliberately pass shapes the type rules out.
 * This is the one place that assertion is made; every legacy input below goes
 * through it instead of being cast where it is used.
 */
const storedWatch = (stored: object): WatchConfig => stored as WatchConfig

// A watch saved by the shipped build, verbatim in the old shape. If migration
// loses any of it the user's saved route silently changes price, which is the
// worst failure this app can have short of not notifying at all.
const legacyWatch = storedWatch({
	id: 'w1',
	origin: { id: 'A=1@O=Muenchen Hbf@', extId: '8000261', name: 'Muenchen Hbf' },
	destination: { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' },
	options: { firstClass: true, bahncard: 50, ageGroup: 'Y' },
	filters: {
		maxDurationHours: 6,
		departureAfterMinutes: 480,
		arrivalBeforeMinutes: null,
		maxChanges: 1,
		excludeBus: true,
	},
	threshold: 40,
	days: 28,
	createdAt: 1_700_000_000_000,
})

describe('migrating an older watch', () => {
	it('turns the single BahnCard and age group into a traveller', () => {
		const options = migrateFareOptions(legacyWatch.options, legacyWatch.filters)
		expect(options.travellers).toEqual([{ type: 'JUGENDLICHER', bahncard: 'BC50_2' }])
		expect(options.firstClass).toBe(true)
	})

	it('promotes the local change limit to the server-side cap', () => {
		// Not a rename: maxUmstiege makes DB return cheaper direct fares that the
		// unconstrained response never contained, so a local filter could not
		// have found them.
		expect(migrateFareOptions(legacyWatch.options, legacyWatch.filters).maxTransfers).toBe(1)
	})

	it('keeps the filters that are still local and drops the one that moved', () => {
		const filters = migrateFilters(legacyWatch.filters)
		expect(filters.maxDurationHours).toBe(6)
		expect(filters.departureAfterMinutes).toBe(480)
		expect(filters.excludeBus).toBe(true)
		expect(filters.maxOccupancy).toBeNull()
		expect('maxChanges' in filters).toBe(false)
	})

	it('leaves an already-current watch alone apart from filling new fields', () => {
		const current: WatchConfig = {
			...legacyWatch,
			options: { ...defaultFareOptions(), firstClass: true },
			filters: noFilters(),
		}
		const migrated = migrateWatchConfig(current)
		expect(migrated.options.firstClass).toBe(true)
		expect(migrated.options.travellers).toEqual(defaultFareOptions().travellers)
	})

	it('gives an option object written before via-stops an empty via list', () => {
		// fareRequestBody reads options.via.length unconditionally, so a missing
		// key would throw on the very first background check after an update.
		const { via: _via, ...withoutVia } = defaultFareOptions()
		const migrated = migrateWatchConfig(storedWatch({ ...legacyWatch, options: withoutVia }))
		expect(migrated.options.via).toEqual([])
	})

	it('survives junk without throwing', () => {
		expect(migrateFareOptions(null).travellers).toHaveLength(1)
		expect(migrateFilters('nonsense')).toEqual(noFilters())
	})

	// This value reaches the Background Runner, where a `.filter` on something
	// that is not an array throws inside the handler and kills the whole run
	// with no visible error. A backup file is untrusted input.
	it('keeps well-formed watched dates', () => {
		const migrated = migrateWatchConfig(storedWatch({ ...legacyWatch, dates: ['2026-09-04', '2026-09-11'] }))
		expect(migrated.dates).toEqual(['2026-09-04', '2026-09-11'])
	})

	it('drops dates that are not ISO days, and anything that is not a list', () => {
		expect(migrateWatchConfig(storedWatch({ ...legacyWatch, dates: ['2026-09-04', 'morgen', 42, null] })).dates)
			.toEqual(['2026-09-04'])
		expect(migrateWatchConfig(storedWatch({ ...legacyWatch, dates: '2026-09-04' })).dates).toBeUndefined()
		expect(migrateWatchConfig(storedWatch({ ...legacyWatch, dates: [] })).dates).toBeUndefined()
		expect(migrateWatchConfig(legacyWatch).dates).toBeUndefined()
	})

	/**
	 * The two alert switches are gone: what a watch reports now follows from what
	 * it is. Left in storage they would read back as live configuration that
	 * nothing honours, which is exactly the trap `migrateSettings` avoids for
	 * removed settings.
	 */
	it('drops the alert switches a previous build stored', () => {
		const migrated = fieldsOf(migrateWatchConfig(
			storedWatch({ ...legacyWatch, alertOnDrop: true, alertOnRise: true }),
		))
		expect(migrated.alertOnDrop).toBeUndefined()
		expect(migrated.alertOnRise).toBeUndefined()
		// And everything the traveller did author survives the same pass.
		expect(migrated.threshold).toBe(legacyWatch.threshold)
	})

	// The limit became optional. A watch that HAS one keeps it: turning a number
	// the traveller chose into a different kind of alert on the next app start
	// would change what they get notified about without asking.
	it('keeps a price limit that was already set', () => {
		expect(migrateWatchConfig(legacyWatch).threshold).toBe(40)
	})

	// And anything that is not a usable number becomes "no limit" rather than
	// reaching formatAlertBody, which calls .toFixed(2) on it inside the
	// Background Runner where nothing catches the throw.
	it('reads an unusable price limit as no limit', () => {
		for (const bad of [undefined, null, 0, -5, NaN, Infinity, '30']) {
			expect(migrateWatchConfig(storedWatch({ ...legacyWatch, threshold: bad })).threshold).toBeNull()
		}
	})

	it('keeps a well-formed recurring rule', () => {
		const rule = { weekdays: [0, 3], weeks: 8 }
		expect(migrateWatchConfig(storedWatch({ ...legacyWatch, repeat: rule })).repeat).toEqual(rule)
	})

	// Same reason the dates are hardened: this value reaches the Background
	// Runner, where a `.filter` on something that is not an array throws inside
	// the event handler and takes the whole run down with no visible error.
	it('drops a rule whose weekdays are not a usable list', () => {
		for (const bad of [{ weekdays: 'Mo', weeks: 8 }, { weekdays: [], weeks: 8 }, { weeks: 8 }, 'Mo', null, 7]) {
			expect(migrateWatchConfig(storedWatch({ ...legacyWatch, repeat: bad })).repeat).toBeUndefined()
		}
		expect(migrateWatchConfig(legacyWatch).repeat).toBeUndefined()
	})

	it('drops weekday numbers outside the week', () => {
		expect(migrateWatchConfig(storedWatch({ ...legacyWatch, repeat: { weekdays: [0, 7, -1, 2.5, '3'], weeks: 4 } })).repeat)
			.toEqual({ weekdays: [0], weeks: 4 })
	})

	// Past twelve weeks DB has not opened the timetable period, so the expansion
	// would spend a request per run on days nobody can book.
	it('clamps the horizon to what DB actually sells', () => {
		const weeksOf = (weeks: unknown) =>
			migrateWatchConfig(storedWatch({ ...legacyWatch, repeat: { weekdays: [0], weeks } })).repeat?.weeks
		expect(weeksOf(52)).toBe(12)
		expect(weeksOf(0)).toBe(1)
		expect(weeksOf(-3)).toBe(1)
		expect(weeksOf('acht')).toBe(8)
		expect(weeksOf(undefined)).toBe(8)
	})
})

// The two halves have one owner each: the UI owns the config, the runner owns
// the scan state, and the sync only ever pushes the first into the second. A
// state field that slips into the config is pushed back as though the UI had
// authored it - and the hand-written list of fields to drop stopped being
// complete the day `notifiedRises` was added, which is what this guards.
describe('splitting a watch back into its UI-owned half', () => {
	const scanned = {
		...legacyWatch,
		...emptyWatchState(),
		knownPrices: { '2026-09-04': 39.99 },
		notifiedPrices: { '2026-09-04': 39.99 },
		notifiedRises: { '2026-09-04': 79.99 },
		cursor: 3,
		lastCheckedAt: 1_700_000_000_000,
		observations: { '2026-09-04': [{ at: 1, price: 39.99, connection: null }] },
	}

	it('keeps nothing the runner owns', () => {
		const config = fieldsOf(toWatchConfig(scanned))
		for (const key of Object.keys(emptyWatchState())) {
			expect(config[key], `${key} must not survive into the stored config`).toBeUndefined()
		}
	})

	it('keeps everything the traveller authored', () => {
		const config = toWatchConfig({ ...scanned, repeat: { weekdays: [0, 3], weeks: 8 } })
		expect(config.id).toBe('w1')
		expect(config.threshold).toBe(40)
		expect(config.days).toBe(28)
		expect(config.repeat).toEqual({ weekdays: [0, 3], weeks: 8 })
		expect(config.origin.name).toBe('Muenchen Hbf')
	})
})

describe('migrateSettings', () => {
	it('starts flexible searches in the calendar without adding a search default', () => {
		expect(defaultSettings().dayView).toBe('calendar')
		expect(defaultSettings().defaults).not.toHaveProperty('dayView')
	})

	it.each(['calendar', 'list'])('retains the saved %s day view', dayView => {
		expect(migrateSettings({ ...defaultSettings(), dayView }).dayView).toBe(dayView)
	})

	it.each([undefined, null, '', 'grid', 1, false, {}, ['list']])('repairs an invalid day view (%j) to calendar', dayView => {
		expect(migrateSettings({ dayView }).dayView).toBe('calendar')
	})

	it('keeps German as the default and preserves a valid English choice', () => {
		expect(defaultSettings().language).toBe('de')
		expect(migrateSettings({ language: 'en' }).language).toBe('en')
		expect(migrateSettings({ language: 'fr' }).language).toBe('de')
	})

	it('fills in fields a stored settings blob predates', () => {
		const settings = migrateSettings({ ownsDeutschlandTicket: true })
		expect(settings.ownsDeutschlandTicket).toBe(false)
		expect(settings.defaults.travellers).toHaveLength(1)
		expect(settings.defaults.travellers[0].deutschlandTicket).toBe(true)
		expect(settings.defaults.bikeCarriage).toBe(false)
		expect(settings.defaults.compareFirstClass).toBe(true)
		expect(settings.hiddenTicketSellers).toEqual([])
		expect(settings.hiddenReservationProviders).toEqual([])
	})

	it('starts a search with the stored traveller defaults', () => {
		const settings = migrateSettings({
			defaults: { bikeCarriage: true, compareFirstClass: false },
		})
		expect(optionsFromSettings(settings).bikeCarriage).toBe(true)
		expect(settings.defaults.compareFirstClass).toBe(false)
	})

	it('keeps Deutschlandtickets per traveller and migrates the old party-wide switch', () => {
		const mixed = migrateSettings({
			defaults: { travellers: [
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true },
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false },
			] },
		})
		expect(optionsFromSettings(mixed).travellers.map(one => one.deutschlandTicket)).toEqual([true, false])

		const legacy = migrateSettings({
			version: 5,
			ownsDeutschlandTicket: true,
			defaults: { travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KIND', bahncard: null },
			] },
		})
		expect(legacy.defaults.travellers.map(one => one.deutschlandTicket)).toEqual([true, true])
	})

	// The setting is gone (2026-08-24): every search opens on one week, and the
	// range is extended to at most two directly in the date fields. A stored
	// preference from an older build must neither apply nor ride along.
	it('drops a stored weeks preference entirely', () => {
		const migrated = migrateSettings({ version: 7, defaults: { weeks: 2 } })
		expect('weeks' in migrated.defaults).toBe(false)
	})

	// The fare ladder loads on demand behind "Alle Tarife". The prefetch flag was
	// never settable in any shipped build, so no traveller ever chose it, and a
	// stored value must not resurrect a request-per-connection cost.
	it('drops the fare-ladder prefetch flag', () => {
		const migrated = migrateSettings({ version: 8, autoFareLadder: true })
		expect('autoFareLadder' in migrated).toBe(false)
	})

	// A knob that left the app must not survive in storage, or the next build to
	// reuse the name inherits a value the user set for something else entirely.
	it('drops settings the app no longer has', () => {
		const settings = migrateSettings({
			daysPerRun: 12,
			cacheMinutes: 720,
			showIntervalStrip: false,
			ownsDeutschlandTicket: true,
		})
		expect(Object.keys(settings).sort())
			.toEqual([
				'dayView', 'defaults', 'hiddenReservationProviders',
				'hiddenTicketSellers', 'language', 'ownsDeutschlandTicket', 'version',
			])
		expect(settings.ownsDeutschlandTicket).toBe(false)
	})

	it('keeps provider opt-outs while dropping malformed ids', () => {
		const settings = migrateSettings({
			hiddenTicketSellers: ['pkp', 42, '', 'sncf'],
			hiddenReservationProviders: ['cd', null, 'oebb-reservation'],
		})
		expect(settings.hiddenTicketSellers).toEqual(['pkp', 'sncf'])
		expect(settings.hiddenReservationProviders).toEqual(['cd', 'oebb-reservation'])
	})
})

describe('filters a new search starts with', () => {
	it('starts new searches with a visible one-hour detour cap and keeps night trips included', () => {
		expect(defaultSettings().defaults.filters).toEqual({ ...noFilters(), maxExtraDurationMinutes: 60 })
		expect(defaultSettings().defaults.filters.overnight).toBe('any')
	})

	it('preserves a deliberately unlimited detour on an existing install', () => {
		const previous = { version: 10, defaults: { filters: noFilters() } }
		expect(migrateSettings(previous).defaults.filters.maxExtraDurationMinutes).toBeNull()
		expect(noFilters().maxExtraDurationMinutes).toBeNull()
	})

	it('keeps an install written before filters existed unrestricted', () => {
		const older = { version: 3, defaults: { firstClass: true, weeks: 4 } }
		expect(migrateSettings(older).defaults.filters).toEqual(noFilters())
	})

	it('distinguishes absent settings from an older stored settings object', () => {
		expect(migrateSettings(null).defaults.filters.maxExtraDurationMinutes).toBe(60)
		expect(migrateSettings({ version: 3 }).defaults.filters).toEqual(noFilters())
	})

	/*
	 * mydealz, 2026-09-07: "Warum wird mir die billige Nachtfahrt von Berlin nach
	 * Frankfurt zum Beispiel am 10.09. nicht angezeigt in dieser App, obwohl sie
	 * bei der Deutschen Bahn gefunden werden kann?" - the shipped default hid it,
	 * so every device that had ever run the app had to be released from it too.
	 */
	it('releases an install from the night filter it never chose', () => {
		const shipped = { version: 9, defaults: { filters: { ...noFilters(), overnight: 'exclude' } } }
		expect(migrateSettings(shipped).defaults.filters.overnight).toBe('any')
	})

	it('keeps "ohne Nachtzug" once it was chosen after that default was dropped', () => {
		const chosen = { version: 10, defaults: { filters: { ...noFilters(), overnight: 'exclude' } } }
		expect(migrateSettings(chosen).defaults.filters.overnight).toBe('exclude')
	})

	it('keeps a choice the user actually made', () => {
		const chosen = {
			version: 4,
			defaults: { filters: { ...noFilters(), overnight: 'only', maxOccupancy: 2 } },
		}
		const migrated = migrateSettings(chosen)
		expect(migrated.defaults.filters.overnight).toBe('only')
		expect(migrated.defaults.filters.maxOccupancy).toBe(2)
	})

	it('fills in a filter added since that install was written', () => {
		const chosen = { version: 4, defaults: { filters: { overnight: 'only' } } }
		// minPunctualPercent did not exist then; matchesFilters reads it anyway.
		expect(migrateSettings(chosen).defaults.filters.minPunctualPercent).toBeNull()
		expect(migrateSettings(chosen).defaults.filters.maxExtraDurationMinutes).toBeNull()
	})
})

/**
 * Profil is where a traveller decides once; the search is where it has to
 * show up every time. A default that does not reach the next search, or does
 * not survive being stored, is the shape of bug a user reported for the
 * Deutschlandticket on 2026-08-27 - so every default is walked here, and the
 * list of cases is checked against the actual fields so a new default cannot
 * be added without a row.
 */
describe('every search default reaches a new search', () => {
	const party: Traveller[] = [
		{ type: 'SENIOR', bahncard: 'BC50_1', deutschlandTicket: true },
		{ type: 'KIND', bahncard: null, deutschlandTicket: false },
	]
	const cases: Array<[string, Partial<Settings['defaults']>, (options: FareOptions) => unknown, unknown]> = [
		['first class', { firstClass: true }, options => options.firstClass, true],
		['the travel party, tickets and cards included', { travellers: party }, options => options.travellers, party],
		['a bicycle', { bikeCarriage: true }, options => options.bikeCarriage, true],
		['the train selection', { products: ['ICE', 'EC_IC'] }, options => options.products, ['ICE', 'EC_IC']],
		['the transfer limit', { maxTransfers: 1 }, options => options.maxTransfers, 1],
		['the transfer buffer', { minTransferMinutes: 15 }, options => options.minTransferMinutes, 15],
	]

	it.each(cases)('%s', (_name, defaults, read, expected) => {
		const settings = { ...defaultSettings(), defaults: { ...defaultSettings().defaults, ...defaults } }
		expect(read(optionsFromSettings(settings))).toEqual(expected)
	})

	it('hands the search its own copy of the party', () => {
		const settings = { ...defaultSettings(), defaults: { ...defaultSettings().defaults, travellers: party } }
		const options = optionsFromSettings(settings)
		options.travellers[0].deutschlandTicket = false
		expect(settings.defaults.travellers[0].deutschlandTicket).toBe(true)
	})

	it('leaves the per-search options at their defaults, and the filters out of them', () => {
		const settings = {
			...defaultSettings(),
			defaults: {
				...defaultSettings().defaults,
				compareFirstClass: false,
				filters: { ...noFilters(), maxDurationHours: 3, overnight: 'only' as const },
			},
		}
		const options = optionsFromSettings(settings)
		expect(options).toEqual({
			...defaultFareOptions(),
			travellers: settings.defaults.travellers,
			products: settings.defaults.products,
		})
		expect(Object.keys(options).sort()).toEqual(Object.keys(defaultFareOptions()).sort())
	})

	it('has a row for every default that is a search option', () => {
		const covered = new Set(cases.flatMap(([, defaults]) => Object.keys(defaults)))
		// compareFirstClass is read live by the day view, filters seed the instant
		// filter state, sort seeds the list's order and vouchers only change what
		// the traveller pays at bahn.de - none of the four is part of the request,
		// and all are proven elsewhere.
		const requestSide = Object.keys(defaultSettings().defaults)
			.filter(key => key !== 'compareFirstClass' && key !== 'filters' && key !== 'sort' && key !== 'vouchers')
		expect([...covered].sort()).toEqual(requestSide.sort())
	})
})

describe('every default survives being stored', () => {
	const stored = (settings: Settings): Settings =>
		migrateSettings(JSON.parse(JSON.stringify(settings)) as unknown)

	const changed: Array<[keyof Settings['defaults'], unknown]> = [
		['firstClass', true],
		['compareFirstClass', false],
		['travellers', [
			{ type: 'JUGENDLICHER', age: 19, bahncard: 'BC25_2', deutschlandTicket: true },
			{ type: 'HUND', bahncard: null, deutschlandTicket: false },
		]],
		['bikeCarriage', true],
		['products', ['REGIONAL', 'SBAHN']],
		['maxTransfers', 1],
		['minTransferMinutes', 15],
		['filters', {
			...noFilters(),
			maxDurationHours: 5,
			maxExtraDurationMinutes: 60,
			departureAfterMinutes: 420,
			arrivalBeforeMinutes: 1200,
			excludeBus: true,
			hiddenOperators: ['flixtrain'],
			maxOccupancy: 2,
			minPunctualPercent: 70,
			minScore: 60,
			maxTransferWaitMinutes: 30,
			overnight: 'only',
			excludeDisrupted: true,
		}],
		['sort', 'punctual'],
		['vouchers', [{ amount: 20, minimum: 49.99 }, { amount: 10, minimum: 29.99 }]],
	]

	it.each(changed)('keeps %s as it was chosen', (key, value) => {
		const settings = defaultSettings()
		;(settings.defaults as Record<string, unknown>)[key] = value
		expect(stored(settings).defaults[key]).toEqual(value)
	})

	it('has a row for every default', () => {
		expect(changed.map(([key]) => key).sort()).toEqual(Object.keys(defaultSettings().defaults).sort())
	})

	it('keeps an unticked D-Ticket unticked even beside the old party-wide switch', () => {
		const settings = migrateSettings({
			ownsDeutschlandTicket: true,
			defaults: { travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }] },
		})
		expect(settings.defaults.travellers[0].deutschlandTicket).toBe(false)
		expect(optionsFromSettings(settings).travellers[0].deutschlandTicket).toBe(false)
	})

	it('keeps the decisions outside the search defaults too', () => {
		const settings: Settings = {
			...defaultSettings(),
			hiddenTicketSellers: ['pkp'],
			hiddenReservationProviders: ['cd'],
		}
		expect(stored(settings)).toMatchObject({
			hiddenTicketSellers: ['pkp'],
			hiddenReservationProviders: ['cd'],
		})
	})
})
