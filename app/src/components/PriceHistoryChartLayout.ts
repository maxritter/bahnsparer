import { formatEuro } from '../lib/filters.js'
import type { HistoryStats } from '../lib/watch-view.js'
import type { WindowLowPoint } from '../lib/watch-history.js'

/** The chart before it is measured: 340 CSS px wide, as the phone frames draw it. */
export const FALLBACK_W = 340
const MIN_H = 132
/** `--text-xs` at the default text size, for the render before measuring. */
export const FALLBACK_FONT = 12.8
export const PAD_L = 4

/** A price range, as a range id and what it covers. `null` means everything recorded. */
export interface PriceRange {
	id: string
	label: string
	ms: number | null
}

/** Ranges offered, shortest first. `null` means everything recorded. */
export const RANGES: PriceRange[] = [
	{ id: '7', label: '7 Tage', ms: 7 * 86_400_000 },
	{ id: '30', label: '30 Tage', ms: 30 * 86_400_000 },
	{ id: 'all', label: 'Alles', ms: null },
]

export const dayTick = (at: number): string => {
	const date = new Date(at)
	return `${date.getDate()}.${date.getMonth() + 1}.`
}

// The last point before `from`, in series order. A reverse loop rather than
// Array.prototype.findLast, which the iOS 15 WebView does not ship.
const lastBefore = (series: WindowLowPoint[], from: number): WindowLowPoint | undefined => {
	for (let index = series.length - 1; index >= 0; index--) {
		const point = series[index]
		if (point.at < from) {
			return point
		}
	}
	return undefined
}

/**
 * The series clipped to a range, with the price that was already in force at
 * the range's start carried forward.
 *
 * Without that carried point the line would begin wherever the first move
 * inside the window happens to sit, and a fare that has not budged in three
 * weeks would render as an empty 7-day chart rather than a flat one.
 */
export const clip = (series: WindowLowPoint[], from: number): WindowLowPoint[] => {
	const inside = series.filter(point => point.at >= from)
	const carried = lastBefore(series, from)
	if (!carried) {
		return inside
	}
	return [{ ...carried, at: from }, ...inside]
}

/** The chart's geometry in CSS pixels, and the two scales that place a point. */
export interface ChartLayout {
	viewW: number
	viewH: number
	padR: number
	padT: number
	padB: number
	em: number
	/** A label's height plus air: closer than this and two gutter labels collide. */
	labelClear: number
	/** From a line's y to the baseline that centres a figure on it. */
	baseline: number
	pillH: number
	top: number
	bottom: number
	first: number
	xOf: (at: number) => number
	yOf: (price: number) => number
}

export const chartLayout = ({ points, currentPrice, threshold, now, viewW, em }: {
	points: WindowLowPoint[]
	currentPrice: number
	threshold: number | null
	now: number
	viewW: number
	em: number
}): ChartLayout => {
	const first = points[0].at
	const span = Math.max(1, now - first)
	// The floor is the cheapest fare, not zero. A Sparpreis calendar spends its
	// whole range in the top fifth of a zero-based axis, where a 20 EUR move is
	// invisible - and that move is the entire point of watching.
	const prices = points.map(point => point.price)
	const lowest = Math.min(...prices, threshold ?? Infinity)
	const highest = Math.max(...prices, threshold ?? -Infinity)
	const pad = Math.max(2, (highest - lowest) * 0.18)
	const top = highest + pad
	const bottom = Math.max(0, lowest - pad)
	const height = Math.max(1, top - bottom)

	// Everything that holds text is measured in the label font, so a chart at
	// 200 % text keeps its labels apart and its gutter wide enough for the fare
	// pill, instead of stacking three numbers on one another (2026-09 audit).
	const gutterChars = formatEuro(currentPrice).length + 2
	// Digits in Manrope run about 0.6 em; at 0.5 the pill's euro sign was
	// clipped by the chart's right edge (store review, 2026-09-08).
	const padR = Math.ceil(em * (0.6 * gutterChars + 0.6))
	const padT = Math.round(em * 0.8)
	const padB = Math.round(em * 1.6)
	const viewH = Math.max(MIN_H, Math.round(em * 7.2))

	const plotW = viewW - PAD_L - padR
	const plotH = viewH - padT - padB
	return {
		viewW,
		viewH,
		padR,
		padT,
		padB,
		em,
		labelClear: em * 1.3,
		baseline: em * 0.35,
		pillH: Math.round(em * 1.3),
		top,
		bottom,
		first,
		xOf: (at: number): number => PAD_L + ((at - first) / span) * plotW,
		yOf: (price: number): number => padT + (1 - (price - bottom) / height) * plotH,
	}
}

/**
 * M ... H ... V ...: a horizontal run at the price that held, then a vertical
 * jump at the instant it changed. The last run reaches "now", because the
 * current fare is on sale until something says otherwise.
 */
export const stepPath = (points: WindowLowPoint[], layout: ChartLayout, now: number): string => {
	const { xOf, yOf } = layout
	let path = `M ${xOf(layout.first).toFixed(1)} ${yOf(points[0].price).toFixed(1)}`
	for (let i = 1; i < points.length; i++) {
		path += ` H ${xOf(points[i].at).toFixed(1)} V ${yOf(points[i].price).toFixed(1)}`
	}
	return `${path} H ${xOf(now).toFixed(1)}`
}

/** Whether the limit falls inside the plotted price range and is drawn at all. */
export const thresholdShown = (threshold: number | null, layout: ChartLayout): threshold is number =>
	threshold !== null && threshold >= layout.bottom && threshold <= layout.top

/**
 * A gutter label's baseline, pushed clear of the current-fare pill when the
 * two would otherwise sit on top of each other.
 *
 * Only the text moves. The line it belongs to keeps its real position, so
 * the chart still reads the value it plots.
 */
export const labelY = (layout: ChartLayout, y: number, pillY: number): number => {
	const gap = y - pillY
	if (Math.abs(gap) >= layout.labelClear) {
		return y
	}
	return gap >= 0 ? pillY + layout.labelClear : pillY - layout.labelClear
}

/**
 * Whether the right gutter is free at this height for an axis tick.
 *
 * Taken against where the two figures actually DRAW - the fare pill at its
 * own height, "Limit" at the nudged baseline `labelY` gives it - rather than
 * against the threshold's true value, or a nudged label would be dodged at
 * the position it was moved away from.
 */
export const gutterFree = (layout: ChartLayout, y: number, currentPrice: number, threshold: number | null): boolean => {
	const pillY = layout.yOf(currentPrice)
	const taken = [pillY]
	if (thresholdShown(threshold, layout)) {
		taken.push(labelY(layout, layout.yOf(threshold), pillY))
	}
	return taken.every(other => Math.abs(y - other) >= layout.labelClear)
}

/** The index of the point drawn nearest to a horizontal position. */
export const nearestIndex = (points: WindowLowPoint[], xOf: (at: number) => number, x: number): number => {
	let best = 0
	let bestGap = Infinity
	for (let i = 0; i < points.length; i++) {
		const gap = Math.abs(xOf(points[i].at) - x)
		if (gap < bestGap) {
			bestGap = gap
			best = i
		}
	}
	return best
}

const dayCount = (days: number): string => `${days} ${days === 1 ? 'Tag' : 'Tage'}`

/** How far back the line reaches, for the head line. */
export const spanLabel = (stats: HistoryStats | null): string => {
	if (!stats || stats.spanDays < 1) {
		return 'seit heute'
	}
	return dayCount(stats.spanDays)
}

/**
 * A range chip's label. keepa states how much history actually exists rather
 * than implying a year of it. Ours says the same in points, because a watch
 * created yesterday has a day of line and nothing more.
 */
export const rangeLabel = (range: PriceRange, measurements: number): string => {
	if (range.id !== 'all') {
		return range.label
	}
	return `Alles (${measurements} ${measurements === 1 ? 'Messung' : 'Messungen'})`
}
