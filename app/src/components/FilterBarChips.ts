import { formatTimeOfDay, OCCUPANCY_LABELS } from '../lib/filters.js'
import type { FareFilters } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'

/** One active filter: its chip label and the filters with exactly it cleared. */
export interface ActiveFilterEntry {
	key: keyof FareFilters
	label: string
	without: FareFilters
}

export interface ActiveFilterOptions {
	/** Tag's calendar has no delay table, so punctuality and reliability stay hidden there. */
	calendarOnly?: boolean
}

const DELAY_TABLE_KEYS: ReadonlySet<keyof FareFilters> = new Set(['minPunctualPercent', 'minScore'])

/** Minutes as the bar words them: below an hour in minutes, otherwise in hours. */
export const durationText = (minutes: number): string =>
	minutes < 60 ? `${minutes} min` : `${minutes / 60} h`

type TimeBoundKey =
	| 'departureAfterMinutes'
	| 'departureBeforeMinutes'
	| 'arrivalAfterMinutes'
	| 'arrivalBeforeMinutes'

const TIME_WINDOWS: ReadonlyArray<{ prefix: string, afterKey: TimeBoundKey, beforeKey: TimeBoundKey }> = [
	{ prefix: 'Abfahrt', afterKey: 'departureAfterMinutes', beforeKey: 'departureBeforeMinutes' },
	{ prefix: 'Ankunft', afterKey: 'arrivalAfterMinutes', beforeKey: 'arrivalBeforeMinutes' },
]

const timeWindowLabel = (prefix: string, after: number | null, before: number | null): string => {
	if (after === null) {
		return `${prefix} bis ${formatTimeOfDay(before)}`
	}
	if (before === null) {
		return `${prefix} ab ${formatTimeOfDay(after)}`
	}
	return `${prefix} ${formatTimeOfDay(after)}\u2013${formatTimeOfDay(before)}`
}

type NumberLimitKey =
	| 'maxDurationHours'
	| 'maxExtraDurationMinutes'
	| 'maxTransferWaitMinutes'
	| 'maxOccupancy'
	| 'minPunctualPercent'
	| 'minScore'

/** Each numeric limit's chip wording, in the order the chips appear. */
const NUMBER_LIMITS: ReadonlyArray<{ key: NumberLimitKey, label: (value: number) => string }> = [
	{ key: 'maxDurationHours', label: hours => `h\u00f6chstens ${hours} h` },
	{ key: 'maxExtraDurationMinutes', label: detour => `Umweg bis ${durationText(detour)}` },
	{ key: 'maxTransferWaitMinutes', label: minutes => `max. ${minutes} min Wartezeit` },
	{ key: 'maxOccupancy', label: level => `h\u00f6chstens ${OCCUPANCY_LABELS[level] ?? level} Auslastung` },
	{ key: 'minPunctualPercent', label: percent => `mind. ${percent} % p\u00fcnktlich` },
	{ key: 'minScore', label: score => `Zuverl\u00e4ssigkeit mind. ${score} %` },
]

const OVERNIGHT_LABELS: Partial<Record<FareFilters['overnight'], string>> = {
	only: 'mit Tageswechsel',
	exclude: 'ohne Tageswechsel',
}

/** A chip before it is bound to the filters it clears. */
type ChipCandidate = {
	key: keyof FareFilters
	label: string
	cleared: Partial<FareFilters>
}

const timeWindowChip = (
	filters: FareFilters,
	{ prefix, afterKey, beforeKey }: { prefix: string, afterKey: TimeBoundKey, beforeKey: TimeBoundKey },
): ChipCandidate | null => {
	const after = filters[afterKey]
	const before = filters[beforeKey]
	if (after === null && before === null) {
		return null
	}
	const cleared: Partial<FareFilters> = {}
	cleared[afterKey] = null
	cleared[beforeKey] = null
	return { key: after === null ? beforeKey : afterKey, label: timeWindowLabel(prefix, after, before), cleared }
}

const numberLimitChip = (
	filters: FareFilters,
	{ key, label }: { key: NumberLimitKey, label: (value: number) => string },
): ChipCandidate | null => {
	const value = filters[key]
	return value === null ? null : { key, label: label(value), cleared: { [key]: null } }
}

const overnightChip = (filters: FareFilters): ChipCandidate | null => {
	const label = OVERNIGHT_LABELS[filters.overnight]
	return label === undefined ? null : { key: 'overnight', label, cleared: { overnight: 'any' } }
}

const hiddenOperatorsChip = (filters: FareFilters, operators: OperatorProvider[]): ChipCandidate | null => {
	const hidden = operators.filter(provider => filters.hiddenOperators.includes(provider.id)).length
	if (hidden === 0) {
		return null
	}
	return {
		key: 'hiddenOperators',
		label: `${operators.length - hidden}/${operators.length} weitere Anbieter`,
		cleared: { hiddenOperators: [] },
	}
}

const flagChip = (
	on: boolean,
	key: 'excludeBus' | 'excludeDisrupted',
	label: string,
): ChipCandidate | null => (on ? { key, label, cleared: { [key]: false } } : null)

const isChip = (candidate: ChipCandidate | null): candidate is ChipCandidate => candidate !== null

/**
 * Every active filter as a chip, each removable on its own (2026-08 design).
 *
 * ALL of them, in the bar's own wording - a chip row that lists five of eleven
 * filters makes the hidden six read as inactive. `filterChips` in WatchCard is
 * deliberately not this function: it describes the subset a background check
 * honours, and merging the two would let a watch promise a filter the run
 * ignores.
 */
export const activeFilterEntries = (
	filters: FareFilters,
	operators: OperatorProvider[] = [],
	{ calendarOnly = false }: ActiveFilterOptions = {},
): ActiveFilterEntry[] => [
	...TIME_WINDOWS.map(window => timeWindowChip(filters, window)),
	...NUMBER_LIMITS
		.filter(limit => !calendarOnly || !DELAY_TABLE_KEYS.has(limit.key))
		.map(limit => numberLimitChip(filters, limit)),
	overnightChip(filters),
	flagChip(filters.excludeBus, 'excludeBus', 'ohne Bus und SEV'),
	flagChip(filters.excludeDisrupted, 'excludeDisrupted', 'schwere St\u00f6rungen ausgeblendet'),
	hiddenOperatorsChip(filters, operators),
]
	.filter(isChip)
	.map(({ key, label, cleared }) => ({ key, label, without: { ...filters, ...cleared } }))

/** The chip labels alone, for callers that only count or list them. */
export const activeFilterChips = (
	filters: FareFilters,
	operators: OperatorProvider[] = [],
	options?: ActiveFilterOptions,
): string[] => activeFilterEntries(filters, operators, options).map(entry => entry.label)
