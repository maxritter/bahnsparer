import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatClock, formatDurationShort, formatEuro, OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { historyStats } from '../lib/watch-view.js'
import type { WindowLowPoint } from '../lib/watch-history.js'

/**
 * The price line of one watch, and the fare behind every point of it.
 *
 * A STEP chart, never a smoothed line, because the underlying data is
 * literally "this fare was on sale from A until B". Interpolating between two
 * observations would draw prices DB never offered, on a screen whose whole
 * claim is that these are the fares the background run actually found.
 *
 * The 16-point sparkline this replaced could not answer the only question a
 * price line raises - "what was that, and can I still book it?" - because a
 * window low is a number with no journey behind it. Every point here carries
 * its travel day and its train, and answers on a tap, a hover or a key.
 */

/** The chart before it is measured: 340 CSS px wide, as the phone frames draw it. */
const FALLBACK_W = 340
const MIN_H = 132
/** `--text-xs` at the default text size, for the render before measuring. */
const FALLBACK_FONT = 12.8
const PAD_L = 4

/** Ranges offered, shortest first. `null` means everything recorded. */
const RANGES: Array<{ id: string, label: string, ms: number | null }> = [
	{ id: '7', label: '7 Tage', ms: 7 * 86400_000 },
	{ id: '30', label: '30 Tage', ms: 30 * 86400_000 },
	{ id: 'all', label: 'Alles', ms: null },
]

const dayTick = (at: number): string => {
	const date = new Date(at)
	return `${date.getDate()}.${date.getMonth() + 1}.`
}

/**
 * The series clipped to a range, with the price that was already in force at
 * the range's start carried forward.
 *
 * Without that carried point the line would begin wherever the first move
 * inside the window happens to sit, and a fare that has not budged in three
 * weeks would render as an empty 7-day chart rather than a flat one.
 */
const clip = (series: WindowLowPoint[], from: number): WindowLowPoint[] => {
	const inside = series.filter(point => point.at >= from)
	const before = series.filter(point => point.at < from)
	if (before.length === 0) return inside
	return [{ ...before[before.length - 1], at: from }, ...inside]
}

/**
 * The chart in CSS pixels: how wide it is, and the label size the stylesheet
 * gives it.
 *
 * With only a viewBox the SVG scaled its text with its width - 9 user units
 * were under 7 px on a 320 px phone - and never followed the text-size
 * setting. Measuring both lets one user unit be one CSS pixel: labels are the
 * size `--text-xs` says, and the gutter grows with them.
 *
 * A text-size change alone resizes neither the SVG nor anything that
 * re-renders it (measured: the chart kept a 132 px box under 200 % text), but
 * it does relayout the page - so the body is observed too. The read is two
 * cheap calls and a no-op when nothing changed.
 */
const useChartMetrics = (svg: RefObject<SVGSVGElement | null>): { width: number, fontPx: number } => {
	const [metrics, setMetrics] = useState({ width: FALLBACK_W, fontPx: FALLBACK_FONT })
	const measure = useCallback((): void => {
		const element = svg.current
		if (!element) return
		const width = Math.round(element.getBoundingClientRect().width) || FALLBACK_W
		const fontPx = parseFloat(getComputedStyle(element).fontSize) || FALLBACK_FONT
		setMetrics(previous => (previous.width === width && previous.fontPx === fontPx ? previous : { width, fontPx }))
	}, [svg])
	useLayoutEffect(() => { measure() })
	useLayoutEffect(() => {
		const element = svg.current
		if (!element || typeof ResizeObserver === 'undefined') return undefined
		const observer = new ResizeObserver(measure)
		observer.observe(element)
		observer.observe(document.body)
		return () => observer.disconnect()
	}, [svg, measure])
	return metrics
}

/** "12.8. 14:05 Uhr": when a fare was measured. */
const MeasuredAt = ({ at }: { at: number }) => {
	const date = new Date(at)
	return (
		<>
			{dayTick(at)} {date.getHours().toString().padStart(2, '0')}:
			{date.getMinutes().toString().padStart(2, '0')} Uhr
		</>
	)
}

const SelectedFare = ({ point }: { point: WindowLowPoint }) => {
	const connection = point.connection
	return (
		<div className="ph-readout" aria-live="polite">
			<span className="ph-readout-price num">{formatEuro(point.price)}&nbsp;&euro;</span>
			<span className="ph-readout-day">
				{shortDate(point.isoDay)}
			</span>
			{connection
				? (
					<span className="caption ph-readout-train">
						{formatClock(connection.departure)}&ndash;{formatClock(connection.arrival)}
						{' \u00b7 '}{formatDurationShort(connection.durationMs)}
						{' \u00b7 '}{connection.changes === 0 ? 'direkt' : `${connection.changes} Umst.`}
						{connection.lines.length > 0 && ` \u00b7 ${connection.lines.join(', ')}`}
						{typeof connection.occupancy === 'number' && connection.occupancy > 0 &&
							` \u00b7 ${OCCUPANCY_ATTRIBUTIVE[connection.occupancy]} Auslastung`}
					</span>
				)
				: (
					// DB priced the day from an interval headline with no journey
					// attached. The price is real; the train is not known, and saying so
					// beats printing a departure nobody can board.
					<span className="caption ph-readout-train">Zu diesem Preis nennt DB keine einzelne Verbindung.</span>
				)}
			<span className="caption">Gemessen <MeasuredAt at={point.at} /></span>
		</div>
	)
}

export const PriceHistoryChart = ({ series, threshold, now = Date.now() }: {
	series: WindowLowPoint[]
	/** The watch's price limit, drawn as the line the fare has to fall under. */
	threshold: number | null
	now?: number
}) => {
	const [rangeId, setRangeId] = useState('all')
	const [selected, setSelected] = useState<number | null>(null)
	const svgRef = useRef<SVGSVGElement | null>(null)
	const { width: viewW, fontPx: em } = useChartMetrics(svgRef)

	const range = RANGES.find(item => item.id === rangeId) ?? RANGES[2]
	const points = useMemo(
		() => (range.ms === null ? series : clip(series, now - range.ms)),
		[series, range.ms, now],
	)
	const stats = useMemo(() => historyStats(points, now), [points, now])

	if (series.length === 0) {
		return (
			<p className="caption ph-empty">
				Noch kein Preis erfasst. Mit der ersten Pr&uuml;fung beginnt der Preisverlauf.
			</p>
		)
	}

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
	const current = points[points.length - 1]

	// Everything that holds text is measured in the label font, so a chart at
	// 200 % text keeps its labels apart and its gutter wide enough for the fare
	// pill, instead of stacking three numbers on one another (2026-09 audit).
	const gutterChars = formatEuro(current.price).length + 2
	// Digits in Manrope run about 0.6 em; at 0.5 the pill's euro sign was
	// clipped by the chart's right edge (store review, 2026-09-08).
	const padR = Math.ceil(em * (0.6 * gutterChars + 0.6))
	const padT = Math.round(em * 0.8)
	const padB = Math.round(em * 1.6)
	const viewH = Math.max(MIN_H, Math.round(em * 7.2))
	/** A label's height plus air: closer than this and two gutter labels collide. */
	const labelClear = em * 1.3
	/** From a line's y to the baseline that centres a figure on it. */
	const baseline = em * 0.35
	const pillH = Math.round(em * 1.3)

	const plotW = viewW - PAD_L - padR
	const plotH = viewH - padT - padB
	const xOf = (at: number): number => PAD_L + ((at - first) / span) * plotW
	const yOf = (price: number): number => padT + (1 - (price - bottom) / height) * plotH

	// M ... H ... V ...: a horizontal run at the price that held, then a vertical
	// jump at the instant it changed. The last run reaches "now", because the
	// current fare is on sale until something says otherwise.
	let path = `M ${xOf(first).toFixed(1)} ${yOf(points[0].price).toFixed(1)}`
	for (let i = 1; i < points.length; i++) {
		path += ` H ${xOf(points[i].at).toFixed(1)} V ${yOf(points[i].price).toFixed(1)}`
	}
	path += ` H ${xOf(now).toFixed(1)}`

	// Two gridlines, not three: with the limit and the current fare already in
	// the gutter, a middle tick was the fifth number on a chart that answers
	// one question (store review, 2026-09-08).
	const gridPrices = [top, bottom]
	const active = selected === null ? null : points[Math.min(selected, points.length - 1)]

	/**
	 * A gutter label's baseline, pushed clear of the current-fare pill when the
	 * two would otherwise sit on top of each other.
	 *
	 * Only the text moves. The line it belongs to keeps its real position, so
	 * the chart still reads the value it plots.
	 */
	const labelY = (y: number, pillY: number): number => {
		const gap = y - pillY
		if (Math.abs(gap) >= labelClear) return y
		return gap >= 0 ? pillY + labelClear : pillY - labelClear
	}

	/**
	 * Whether the right gutter is free at this height for an axis tick.
	 *
	 * Taken against where the two figures actually DRAW - the fare pill at its
	 * own height, "Limit" at the nudged baseline `labelY` gives it - rather than
	 * against the threshold's true value, or a nudged label would be dodged at
	 * the position it was moved away from.
	 */
	const gutterFree = (y: number): boolean => {
		const taken = [yOf(current.price)]
		if (threshold !== null && threshold >= bottom && threshold <= top) {
			taken.push(labelY(yOf(threshold), yOf(current.price)))
		}
		return taken.every(other => Math.abs(y - other) >= labelClear)
	}

	const pick = (clientX: number): void => {
		const svg = svgRef.current
		if (!svg) return
		const rect = svg.getBoundingClientRect()
		if (rect.width === 0) return
		const x = ((clientX - rect.left) / rect.width) * viewW
		let best = 0
		let bestGap = Infinity
		for (let i = 0; i < points.length; i++) {
			const gap = Math.abs(xOf(points[i].at) - x)
			if (gap < bestGap) { bestGap = gap; best = i }
		}
		setSelected(best)
	}

	const spanLabel = stats && stats.spanDays >= 1
		? `${stats.spanDays} ${stats.spanDays === 1 ? 'Tag' : 'Tage'}`
		: 'seit heute'
	const moved = Math.abs(points[0].price - current.price) >= 0.005
	// The range chips only once there is more history than the shortest range
	// shows; the reference prices only once the fare has moved at all - three
	// rows of "gleich" would say what the head line already says.
	const longHistory = now - series[0].at > (RANGES[0].ms ?? 0)

	return (
		<div className="price-history">
			{/* One line above the chart (P3): how far back it reaches, and what
			    the fare did over that stretch - the whole answer for most readers.
			    Each measurement answers on its own point below. */}
			<div className="ph-head">
				<span className="caption is-strong">Verlauf {'\u00b7'} {spanLabel}</span>
				<span className="caption num">
					{moved
						? <>{formatEuro(points[0].price)} {'\u2192'} {formatEuro(current.price)}&nbsp;&euro;</>
						: <>unver&auml;ndert {formatEuro(current.price)}&nbsp;&euro;</>}
				</span>
			</div>

			<svg
				ref={svgRef}
				className="ph-chart"
				viewBox={`0 0 ${viewW} ${viewH}`}
				role="img"
				aria-label={`Preislinie, ${points.length} Messungen, aktuell ${formatEuro(current.price)} Euro`}
			>
				{gridPrices.map(price => (
					<g key={price}>
						<line className="ph-grid" x1={PAD_L} x2={viewW - padR} y1={yOf(price)} y2={yOf(price)} />
						{/* Labels on the right, where idealo puts them: the line starts at
						    the left edge, and a left gutter would push the plot in for
						    numbers that are read last.

						    The GRIDLINE itself always draws; only its number is dropped
						    when the gutter is already taken. Three labels share that
						    gutter - this tick, the current-fare pill and "Limit" - and a
						    threshold near the bottom of the range stacked all three:
						    measured, "Limit" sat across "33 EUR" and neither could be
						    read. The tick is the one to lose, because it is a round
						    number the reader can infer from the two gridlines above it,
						    while the other two are this watch's own figures. */}
						{gutterFree(yOf(price)) && (
							<text className="ph-axis" x={viewW - padR + 6} y={yOf(price) + baseline}>
								{Math.round(price)}&nbsp;&euro;
							</text>
						)}
					</g>
				))}

				<path className="ph-line" d={path} />

				{threshold !== null && threshold >= bottom && threshold <= top && (
					<>
						<line
							className="ph-threshold"
							x1={PAD_L} x2={viewW - padR}
							y1={yOf(threshold)} y2={yOf(threshold)}
						/>
						{/* The label shares the right gutter with the current-fare pill, and a
						    limit close to today's fare put one on top of the other. Only the
						    text is nudged clear; the dashed line stays on the real value. */}
						<text className="ph-threshold-label" x={viewW - padR + 6} y={labelY(yOf(threshold), yOf(current.price)) + baseline}>
							Limit
						</text>
					</>
				)}

				{points.map((point, index) => (
					<circle
						key={`${point.at}-${index}`}
						className={`ph-dot${active === point ? ' is-active' : ''}`}
						cx={xOf(point.at)}
						cy={yOf(point.price)}
						r={active === point ? 4.5 : 3}
					/>
				))}

				{active && (
					<line className="ph-cross" x1={xOf(active.at)} x2={xOf(active.at)} y1={padT} y2={viewH - padB} />
				)}

				{/* Where the line is now (2026-08 design): the one green point,
				    because the fare in hand is the only figure that can be acted on. */}
				<circle className="ph-now-dot" cx={xOf(now)} cy={yOf(current.price)} r={4.5} />

				<text className="ph-axis" x={PAD_L} y={viewH - em * 0.4}>{dayTick(first)}</text>
				<text className="ph-axis ph-axis-end" x={viewW - padR} y={viewH - em * 0.4}>heute</text>

				{/* The current fare stays legible while an older point is being read,
				    so the comparison never needs a second glance elsewhere. */}
				<g className="ph-now">
					<rect x={viewW - padR + 2} y={yOf(current.price) - pillH / 2} width={padR - 4} height={pillH} rx={3} />
					<text x={viewW - padR + 6} y={yOf(current.price) + baseline}>{formatEuro(current.price)}&nbsp;&euro;</text>
				</g>

				{/* The nearest point to a finger or a mouse, not the 3 px dot itself. */}
				<rect
					className="ph-hit"
					x={0} y={0} width={viewW} height={viewH}
					onPointerDown={event => pick(event.clientX)}
					onPointerMove={event => { if (event.buttons > 0 || event.pointerType === 'mouse') pick(event.clientX) }}
				/>
			</svg>

			{/* Every point once more as a real button, for keyboards and screen
			    readers: the dots take no focus and the hit area has no name. */}
			<ol className="sr-only" aria-label="Messpunkte">
				{points.map((point, index) => (
					<li key={`${point.at}-${index}`}>
						<button
							type="button"
							className="sr-only"
							aria-pressed={active === point}
							onClick={() => setSelected(index)}
							onFocus={() => setSelected(index)}
						>
							{/* Hidden with its button: the layout guard measures only visible
							    text, and a 1 px button must not own a visible span. */}
							<span className="sr-only num">{formatEuro(point.price)}&nbsp;&euro;</span>, {shortDate(point.isoDay)}, gemessen <MeasuredAt at={point.at} />
						</button>
					</li>
				))}
			</ol>

			{active && <SelectedFare point={active} />}

			{longHistory && (
				<div className="ph-ranges" role="group" aria-label="Zeitraum der Preislinie">
					{RANGES.map(item => (
						<button
							key={item.id}
							type="button"
							className="chip-button"
							aria-pressed={item.id === rangeId}
							onClick={() => { setRangeId(item.id); setSelected(null) }}
						>
							{/* keepa states how much history actually exists rather than
							    implying a year of it. Ours says the same in points, because a
							    watch created yesterday has a day of line and nothing more. */}
							{item.id === 'all'
								? `Alles (${series.length} ${series.length === 1 ? 'Messung' : 'Messungen'})`
								: item.label}
						</button>
					))}
				</div>
			)}

		</div>
	)
}
