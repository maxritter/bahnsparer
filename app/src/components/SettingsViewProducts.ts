import { TRANSFER_MINUTES } from './SearchOptions.js'
import { PRODUCT_LABELS } from '../lib/labels.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, type ProductKey,
} from '../lib/types.js'
import { DOT, type Defaults } from './SettingsViewValues.js'

export type ProductPreset = 'all' | 'long' | 'regional' | 'custom'

const PRESET_PRODUCTS: Record<Exclude<ProductPreset, 'custom'>, readonly ProductKey[]> = {
	all: ALL_PRODUCTS,
	long: LONG_DISTANCE_PRODUCTS,
	regional: REGIONAL_PRODUCTS,
}

const PRESET_NAMES: Record<Exclude<ProductPreset, 'custom'>, string> = {
	all: 'alle',
	long: 'nur Fernverkehr',
	regional: 'nur Nahverkehr',
}

export const presetOf = (products: ProductKey[]): ProductPreset => {
	const same = (a: readonly ProductKey[]): boolean =>
		a.length === products.length && a.every(product => products.includes(product))
	if (same(ALL_PRODUCTS)) {
		return 'all'
	}
	if (same(LONG_DISTANCE_PRODUCTS)) {
		return 'long'
	}
	if (same(REGIONAL_PRODUCTS)) {
		return 'regional'
	}
	return 'custom'
}

/** The products a preset stands for, or null for the custom choice. */
export const presetProducts = (preset: ProductPreset): ProductKey[] | null =>
	preset === 'custom' ? null : [...PRESET_PRODUCTS[preset]]

/** One product switched on or off; an empty list keeps the product instead. */
export const toggledProducts = (products: ProductKey[], product: ProductKey): ProductKey[] => {
	const next = products.includes(product)
		? products.filter(key => key !== product)
		: ALL_PRODUCTS.filter(key => key === product || products.includes(key))
	// An empty product list would ask DB for nothing at all.
	return next.length ? next : [product]
}

const transfersLabel = (maxTransfers: number | null): string | null => {
	if (maxTransfers === 0) {
		return 'direkt'
	}
	if (maxTransfers === null) {
		return null
	}
	return `max. ${maxTransfers} ${maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}`
}

/** The Zuege & Umstiege row's value. */
export const zugartenValue = (defaults: Defaults, preset: ProductPreset): string => {
	// The value only, like the rows above it: where presets also live is the
	// sheet's business, not this row's (PR1, 2026-09 audit).
	const zugartenName = preset === 'custom'
		? ALL_PRODUCTS.filter(product => defaults.products.includes(product))
			.map(product => PRODUCT_LABELS[product]).join(', ')
		: PRESET_NAMES[preset]
	return [
		zugartenName,
		transfersLabel(defaults.maxTransfers),
		defaults.minTransferMinutes === null ? null : `mind. ${defaults.minTransferMinutes} min Umsteigezeit`,
	].filter(Boolean).join(DOT)
}

const STANDARD_TRANSFER_MINUTES: ReadonlySet<number> = new Set(TRANSFER_MINUTES)

/** A stored transfer time the select does not offer by itself. */
export const customTransferMinutes = (minutes: number | null): minutes is number =>
	minutes !== null && !STANDARD_TRANSFER_MINUTES.has(minutes)

/** An empty select value means no limit. */
export const optionalNumber = (value: string): number | null => (value === '' ? null : Number(value))
