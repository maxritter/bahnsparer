import { formatEuro } from '../lib/filters.js'
import { WEEKDAYS_LONG, WEEKDAYS_SHORT, shortDate } from '../lib/labels.js'
import { weekdayIndex, type PriceStats } from '../lib/calendar.js'

/**
 * One line under the grid (2026-09 design, 9b): which days share the lowest
 * fare, and how far the fares run.
 *
 * The two tiles it replaces said less than they cost: "Guenstigster Tag" was
 * the green cell directly above, and a median labelled "Typischer Preis" with
 * "kaum Unterschied" under it answered a question nobody had asked. The days
 * that tie for cheapest are the pattern a flexible traveller is looking for,
 * and the span says whether shifting the date is worth anything at all.
 */
export const StatsStrip = ({ stats, cheapestDays }: {
	stats: PriceStats
	/** Every priced day at `stats.cheapest`, in date order. */
	cheapestDays: string[]
}) => {
	const spread = stats.dearest - stats.cheapest
	const single = cheapestDays.length <= 1

	return (
		<div className="day-stats">
			<div className="day-stat">
				<span className="stat-label">{single ? <>G&uuml;nstigster Tag</> : <>G&uuml;nstigste Tage</>}</span>
				<strong className="stat-value">
					{single
						? shortDate(stats.cheapestDay)
						: cheapestDays.map(day => WEEKDAYS_SHORT[weekdayIndex(day)]).join(', ')}
				</strong>
			</div>
			<div className="day-stat is-end">
				<span className="stat-label">{spread > 0.5 ? 'Spanne' : 'Alle Tage'}</span>
				{/* The one figure in fare colour - it is a price, nothing else here is. */}
				<strong className="stat-value num day-stat-fare">
					{spread > 0.5
						? `${formatEuro(stats.cheapest)}\u2013${formatEuro(stats.dearest)}\u00a0\u20ac`
						: `${formatEuro(stats.cheapest)}\u00a0\u20ac`}
				</strong>
			</div>
		</div>
	)
}

/**
 * The rest of the spread, in one sentence under the grid: how far the fares
 * run, over how many priced days, and the weekday that is cheapest on average
 * when there is one. Out of the strip (2026-08 design), not out of the app.
 */
export const spreadSentence = (stats: PriceStats): string => {
	const spread = stats.dearest - stats.cheapest
	const range = spread > 0.5
		? `Spanne ${formatEuro(stats.cheapest)}\u2013${formatEuro(stats.dearest)}\u00a0\u20ac`
		: `Alle Tage ${formatEuro(stats.cheapest)}\u00a0\u20ac`
	const days = `an ${stats.priced} ${stats.priced === 1 ? 'Tag' : 'Tagen'} mit Preis`
	const weekday = stats.cheapestWeekday !== null && spread > 0.5
		? ` Im Schnitt am g\u00fcnstigsten: ${WEEKDAYS_LONG[stats.cheapestWeekday]}.`
		: ''
	return `${range} ${days}.${weekday}`
}
