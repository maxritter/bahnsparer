import { formatEuro } from '../lib/filters.js'
import type { PricePoint } from '../lib/types.js'

/**
 * Price history for one watch.
 *
 * Deliberately unlabelled and unaxised: at this size the only readable question
 * is "is it going up or down", and gridlines would cost more legibility than
 * they add. The current and lowest figures sit next to it as text, where they
 * are exact.
 */
export const Sparkline = ({ points, width = 120, height = 32 }: {
	points: PricePoint[]
	width?: number
	height?: number
}) => {
	if (points.length < 2) {
		return null
	}

	const prices = points.map(point => point.price)
	const low = Math.min(...prices)
	const high = Math.max(...prices)
	const span = high - low || 1
	const step = width / (points.length - 1)

	const coords = points.map((point, index) => {
		const x = index * step
		// 2px inset top and bottom so the stroke is never clipped.
		const y = height - 2 - ((point.price - low) / span) * (height - 4)
		return `${x.toFixed(1)},${y.toFixed(1)}`
	})

	const first = points[0]
	const last = points.at(-1)
	const lastCoord = coords.at(-1)
	if (!first || !last || !lastCoord) {
		return null
	}
	const [lastX, lastY] = lastCoord.split(',')
	const falling = last.price < first.price

	return (
		<svg
			className={`sparkline${falling ? ' is-falling' : ''}`}
			viewBox={`0 0 ${width} ${height}`}
			width={width}
			height={height}
			role="img"
			aria-label={`Preisverlauf: von ${formatEuro(first.price)} auf ${formatEuro(last.price)} Euro, Tiefstwert ${formatEuro(low)} Euro`}
		>
			<polyline points={coords.join(' ')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
			<circle cx={lastX} cy={lastY} r="2.5" fill="currentColor" />
		</svg>
	)
}
