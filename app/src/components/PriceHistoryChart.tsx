import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatClock, formatDurationShort, formatEuro, OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { historyStats } from '../lib/watch-view.js'
import type { WatchConnection } from '../lib/types.js'
import type { WindowLowPoint } from '../lib/watch-history.js'
import {
	type ChartLayout,
	chartLayout,
	clip,
	dayTick,
	FALLBACK_FONT,
	FALLBACK_W,
	gutterFree,
	labelY,
	nearestIndex,
	PAD_L,
	RANGES,
	rangeLabel,
	spanLabel,
	stepPath,
	thresholdShown,
} from './PriceHistoryChartLayout.js'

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
		if (!element) {
			return
		}
		const width = Math.round(element.getBoundingClientRect().width) || FALLBACK_W
		const fontPx = Number.parseFloat(getComputedStyle(element).fontSize) || FALLBACK_FONT
		setMetrics(previous => (previous.width === width && previous.fontPx === fontPx ? previous : { width, fontPx }))
	}, [svg])
	useLayoutEffect(() => {
		measure()
	})
	useLayoutEffect(() => {
		const element = svg.current
		if (!element || typeof ResizeObserver === 'undefined') {
			return undefined
		}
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

const changesLabel = (changes: number): string => (changes === 0 ? 'direkt' : `${changes} Umst.`)

const TrainLine = ({ connection }: { connection: WatchConnection }) => (
	<span className="caption ph-readout-train">
		{formatClock(connection.departure)}&ndash;{formatClock(connection.arrival)}
		{' \u00b7 '}{formatDurationShort(connection.durationMs)}
		{' \u00b7 '}{changesLabel(connection.changes)}
		{connection.lines.length > 0 && ` \u00b7 ${connection.lines.join(', ')}`}
		{typeof connection.occupancy === 'number' && connection.occupancy > 0 &&
			` \u00b7 ${OCCUPANCY_ATTRIBUTIVE[connection.occupancy]} Auslastung`}
	</span>
)

const SelectedFare = ({ point }: { point: WindowLowPoint }) => {
	const connection = point.connection
	return (
		<div className="ph-readout" aria-live="polite">
			<span className="ph-readout-price num">{formatEuro(point.price)}&nbsp;&euro;</span>
			<span className="ph-readout-day">
				{shortDate(point.isoDay)}
			</span>
			{connection
				? <TrainLine connection={connection} />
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

/** Gridlines with their tick labels on the right. */
const GridLines = ({ layout, currentPrice, threshold }: {
	layout: ChartLayout
	currentPrice: number
	threshold: number | null
}) => {
	const { viewW, padR, yOf, baseline } = layout
	// Two gridlines, not three: with the limit and the current fare already in
	// the gutter, a middle tick was the fifth number on a chart that answers
	// one question (store review, 2026-09-08).
	const gridPrices = [layout.top, layout.bottom]
	return (
		<>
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
					{gutterFree(layout, yOf(price), currentPrice, threshold) && (
						<text className="ph-axis" x={viewW - padR + 6} y={yOf(price) + baseline}>
							{Math.round(price)}&nbsp;&euro;
						</text>
					)}
				</g>
			))}
		</>
	)
}

const ThresholdLine = ({ layout, threshold, currentPrice }: {
	layout: ChartLayout
	threshold: number
	currentPrice: number
}) => {
	const { viewW, padR, yOf, baseline } = layout
	return (
		<>
			<line
				className="ph-threshold"
				x1={PAD_L} x2={viewW - padR}
				y1={yOf(threshold)} y2={yOf(threshold)}
			/>
			{/* The label shares the right gutter with the current-fare pill, and a
			    limit close to today's fare put one on top of the other. Only the
			    text is nudged clear; the dashed line stays on the real value. */}
			<text className="ph-threshold-label" x={viewW - padR + 6} y={labelY(layout, yOf(threshold), yOf(currentPrice)) + baseline}>
				Limit
			</text>
		</>
	)
}

const PriceLine = ({ svgRef, points, current, threshold, now, layout, active, onPick }: {
	svgRef: RefObject<SVGSVGElement | null>
	points: WindowLowPoint[]
	current: WindowLowPoint
	threshold: number | null
	now: number
	layout: ChartLayout
	active: WindowLowPoint | null
	onPick: (clientX: number) => void
}) => {
	const { viewW, viewH, padR, padT, padB, em, baseline, pillH, xOf, yOf } = layout
	const currentY = yOf(current.price)
	return (
		<svg
			ref={svgRef}
			className="ph-chart"
			viewBox={`0 0 ${viewW} ${viewH}`}
			role="img"
			aria-label={`Preislinie, ${points.length} Messungen, aktuell ${formatEuro(current.price)} Euro`}
		>
			<GridLines layout={layout} currentPrice={current.price} threshold={threshold} />

			<path className="ph-line" d={stepPath(points, layout, now)} />

			{thresholdShown(threshold, layout) && (
				<ThresholdLine layout={layout} threshold={threshold} currentPrice={current.price} />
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
			<circle className="ph-now-dot" cx={xOf(now)} cy={currentY} r={4.5} />

			<text className="ph-axis" x={PAD_L} y={viewH - em * 0.4}>{dayTick(layout.first)}</text>
			<text className="ph-axis ph-axis-end" x={viewW - padR} y={viewH - em * 0.4}>heute</text>

			{/* The current fare stays legible while an older point is being read,
			    so the comparison never needs a second glance elsewhere. */}
			<g className="ph-now">
				<rect x={viewW - padR + 2} y={currentY - pillH / 2} width={padR - 4} height={pillH} rx={3} />
				<text x={viewW - padR + 6} y={currentY + baseline}>{formatEuro(current.price)}&nbsp;&euro;</text>
			</g>

			{/* The nearest point to a finger or a mouse, not the 3 px dot itself. */}
			<rect
				className="ph-hit"
				x={0} y={0} width={viewW} height={viewH}
				onPointerDown={event => onPick(event.clientX)}
				onPointerMove={event => {
					if (event.buttons > 0 || event.pointerType === 'mouse') {
						onPick(event.clientX)
					}
				}}
			/>
		</svg>
	)
}

/**
 * Every point once more as a real button, for keyboards and screen
 * readers: the dots take no focus and the hit area has no name.
 */
const PointButtons = ({ points, active, onSelect }: {
	points: WindowLowPoint[]
	active: WindowLowPoint | null
	onSelect: (index: number) => void
}) => (
	<ol className="sr-only" aria-label="Messpunkte">
		{points.map((point, index) => (
			<li key={`${point.at}-${index}`}>
				<button
					type="button"
					className="sr-only"
					aria-pressed={active === point}
					onClick={() => onSelect(index)}
					onFocus={() => onSelect(index)}
				>
					{/* Hidden with its button: the layout guard measures only visible
					    text, and a 1 px button must not own a visible span. */}
					<span className="sr-only num">{formatEuro(point.price)}&nbsp;&euro;</span>, {shortDate(point.isoDay)}, gemessen <MeasuredAt at={point.at} />
				</button>
			</li>
		))}
	</ol>
)

const RangeChips = ({ rangeId, measurements, onChoose }: {
	rangeId: string
	measurements: number
	onChoose: (id: string) => void
}) => (
	<fieldset className="ph-ranges" aria-label="Zeitraum der Preislinie">
		{RANGES.map(item => (
			<button
				key={item.id}
				type="button"
				className="chip-button"
				aria-pressed={item.id === rangeId}
				onClick={() => onChoose(item.id)}
			>
				{rangeLabel(item, measurements)}
			</button>
		))}
	</fieldset>
)

const ChartHead = ({ label, startPrice, currentPrice }: { label: string, startPrice: number, currentPrice: number }) => {
	const moved = Math.abs(startPrice - currentPrice) >= 0.005
	return (
		// One line above the chart (P3): how far back it reaches, and what
		// the fare did over that stretch - the whole answer for most readers.
		// Each measurement answers on its own point below.
		<div className="ph-head">
			<span className="caption is-strong">Verlauf {'\u00b7'} {label}</span>
			<span className="caption num">
				{moved
					? <>{formatEuro(startPrice)} {'\u2192'} {formatEuro(currentPrice)}&nbsp;&euro;</>
					: <>unver&auml;ndert {formatEuro(currentPrice)}&nbsp;&euro;</>}
			</span>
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

	const current = points[points.length - 1]
	if (series.length === 0 || !current) {
		return (
			<p className="caption ph-empty">
				Noch kein Preis erfasst. Mit der ersten Pr&uuml;fung beginnt der Preisverlauf.
			</p>
		)
	}

	const layout = chartLayout({ points, currentPrice: current.price, threshold, now, viewW, em })
	const active = selected === null ? null : points[Math.min(selected, points.length - 1)]

	const pick = (clientX: number): void => {
		const rect = svgRef.current?.getBoundingClientRect()
		if (!rect || rect.width === 0) {
			return
		}
		const x = ((clientX - rect.left) / rect.width) * viewW
		setSelected(nearestIndex(points, layout.xOf, x))
	}

	const chooseRange = (id: string): void => {
		setRangeId(id)
		setSelected(null)
	}

	// The range chips only once there is more history than the shortest range
	// shows; the reference prices only once the fare has moved at all - three
	// rows of "gleich" would say what the head line already says.
	const longHistory = now - series[0].at > (RANGES[0].ms ?? 0)

	return (
		<div className="price-history">
			<ChartHead label={spanLabel(stats)} startPrice={points[0].price} currentPrice={current.price} />

			<PriceLine
				svgRef={svgRef}
				points={points}
				current={current}
				threshold={threshold}
				now={now}
				layout={layout}
				active={active}
				onPick={pick}
			/>

			<PointButtons points={points} active={active} onSelect={setSelected} />

			{active && <SelectedFare point={active} />}

			{longHistory && <RangeChips rangeId={rangeId} measurements={series.length} onChoose={chooseRange} />}

		</div>
	)
}
