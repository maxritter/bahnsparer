import { activeFilterChips } from './FilterBar.js'
import { bahnCardSummary } from './SearchForm.js'
import { SORT_GROUPS, type SortChoice } from './ConnectionPicker.js'
import { travellerSummary } from '../lib/labels.js'
import { voucherLabel } from '../lib/voucher.js'
import type { AppDistribution } from '../lib/app-distribution.js'
import { defaultSettings, type Settings } from '../lib/settings.js'
import type { ThemePreference } from '../lib/theme.js'
import type { FareFilters } from '../lib/types.js'

export type Defaults = Settings['defaults']

export const DOT = ' \u00b7 '

/** "vor 12 min", "vor 3 h", "vor 2 Tagen" - when the last background check ran. */
const agoLabel = (at: number, now: number): string => {
	const minutes = Math.round((now - at) / 60_000)
	if (minutes < 1) {
		return 'gerade eben'
	}
	if (minutes < 60) {
		return `vor ${minutes} min`
	}
	if (minutes < 48 * 60) {
		return `vor ${Math.round(minutes / 60)} h`
	}
	return `vor ${Math.round(minutes / 1440)} Tagen`
}

export const lastCheckLabel = (lastCheckedAt: number | null, now: number): string =>
	lastCheckedAt === null ? 'noch nicht gepr\u00fcft' : `zuletzt ${agoLabel(lastCheckedAt, now)}`

/** A provider id switched on or off in a list of what is HIDDEN. */
export const hiddenAfter = (hidden: string[], providerId: string, enabled: boolean): string[] =>
	enabled
		? hidden.filter(id => id !== providerId)
		: [...new Set([...hidden, providerId])]

const ticketsLabel = (travellerCount: number, ticketsOn: number): string | null => {
	if (ticketsOn === 0) {
		return null
	}
	return travellerCount === 1 ? 'D-Ticket' : `${ticketsOn} mit D-Ticket`
}

/** The Reisende & Klasse row's value. */
export const reisendeValue = (defaults: Defaults): string => {
	const { travellers } = defaults
	const ticketsOn = travellers.filter(traveller => traveller.deutschlandTicket === true).length
	return [
		travellerSummary(travellers.map(traveller => traveller.type)),
		bahnCardSummary(travellers),
		ticketsLabel(travellers.length, ticketsOn),
		defaults.bikeCarriage ? 'Fahrrad' : null,
		defaults.firstClass ? '1. Klasse' : '2. Klasse',
		!defaults.firstClass && defaults.compareFirstClass ? '1. Klasse im Vergleich' : null,
	].filter(Boolean).join(DOT)
}

/** The Standardfilter row's value. */
export const filterValue = (filters: FareFilters): string => {
	// Hidden operators are the Anbieter sheet's business: they neither count
	// here nor decide whether the filters are still the factory default.
	const factoryFilters = defaultSettings().defaults.filters
	const factoryDefault = (Object.keys(factoryFilters) as Array<keyof FareFilters>)
		.every(key => key === 'hiddenOperators' || factoryFilters[key] === filters[key])
	const filterChips = activeFilterChips(filters)
	if (filterChips.length === 0) {
		return 'keine'
	}
	return `${filterChips.join(DOT)}${factoryDefault ? ' (Werkseinstellung)' : ''}`
}

const PRIMARY_SORTS: ReadonlySet<string> = new Set(['recommended', 'price', 'duration', 'score'])

/** The sort sheet's choices: the four first, the rest behind "Weitere". */
export const sortChoices = (): { all: SortChoice[], primary: SortChoice[], more: SortChoice[] } => {
	const all = SORT_GROUPS.flatMap(group => group.sorts)
	const primary = all.filter(choice => PRIMARY_SORTS.has(choice.value))
	const more = all.filter(choice => !primary.includes(choice))
	return { all, primary, more }
}

export const voucherValue = (defaults: Defaults): string =>
	defaults.vouchers.length === 0 ? 'keine' : defaults.vouchers.map(voucherLabel).join(DOT)

/** A euro amount as typed, with a comma or a point; null when it is not one. */
export const parseEuro = (raw: string): number | null => {
	const value = Number(raw.replace(',', '.'))
	return raw.trim() !== '' && Number.isFinite(value) ? Number(value.toFixed(2)) : null
}

/** The anbieter row's value: whether anything is switched off. */
export const anbieterValue = (active: number, all: number): string =>
	active === all ? 'alle aktiv' : `${active} von ${all} aktiv`

const THEME_NAMES: Record<ThemePreference, string> = { system: 'System', dark: 'Dunkel', light: 'Hell' }

export const themeValue = (preference: ThemePreference): string => THEME_NAMES[preference]

/** A store install, where a rating can be written. */
export const storeInstall = (distribution: AppDistribution): distribution is 'ios-appstore' | 'android-play' =>
	distribution === 'ios-appstore' || distribution === 'android-play'
