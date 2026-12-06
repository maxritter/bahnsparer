import { formatEuro } from '../lib/filters.js'

export interface SearchProgress {
	leg: 'outbound' | 'inbound'
	done: number
	total: number
}

/** The progress label: a fixed date loads connections, a range computes prices. */
const progressLabel = (leg: SearchProgress['leg'], returnTrip: boolean, fixedDay: boolean): string => {
	const verb = fixedDay ? 'geladen' : 'berechnet'
	if (returnTrip) {
		return leg === 'inbound' ? `R\u00fcckfahrt wird ${verb}` : `Hinfahrt wird ${verb}`
	}
	return fixedDay ? 'Verbindungen werden geladen' : 'Preise werden berechnet'
}

/**
 * One line and a bar: a range names the direction and answered day count; a
 * fixed date names the connection load without rendering the Tag calendar.
 * While a range loads, the lowest complete day fare so far stands beside the
 * label and moves as days arrive (2026-09 design, S2).
 */
export const ScanProgress = ({ progress, returnTrip, fixedDay = false, cheapest = null }: {
	progress: SearchProgress
	returnTrip: boolean
	fixedDay?: boolean
	/** Lowest complete day fare answered so far, or null before the first one. */
	cheapest?: number | null
}) => {
	const label = progressLabel(progress.leg, returnTrip, fixedDay)
	const value = fixedDay ? 'Reisetag wird gepr\u00fcft' : `${progress.done} von ${progress.total} Tagen`
	const started = progress.done !== 0
	return (
		<div className="search-progress">
			<p className="search-progress-copy">
				<span className="search-progress-state">
					<strong aria-live="polite">{label}</strong>
					{typeof cheapest === 'number' && (
						<span className="search-progress-best num">
							bisher ab {formatEuro(cheapest)}{'\u00a0\u20ac'}
						</span>
					)}
				</span>
				<span className="num">{value}</span>
			</p>
			<div
				className={`progress${started ? '' : ' is-indeterminate'}`}
				role="progressbar"
				aria-label={label}
				aria-valuemin={0}
				aria-valuemax={progress.total}
				aria-valuenow={progress.done}
				aria-valuetext={value}
			>
				<span style={started ? { transform: `scaleX(${progress.done / Math.max(1, progress.total)})` } : undefined} />
			</div>
		</div>
	)
}
