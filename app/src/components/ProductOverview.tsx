import { delayLabel, formatEuro } from '../lib/filters.js'
import { journeyOverviewStats, watchOverviewStats } from '../lib/product-stats.js'
import type { TrackedJourney } from '../lib/journeys.js'
import type { Watch } from '../lib/types.js'

const arrivalsCaption = (measuredArrivals: number): string => {
	if (measuredArrivals <= 0) {
		return 'noch keine Ankunft erfasst'
	}
	return measuredArrivals === 1 ? 'erfasster Ankunft' : 'erfassten Ank\u00fcnften'
}

const pricedDaysCaption = (pricedDays: number): string => {
	if (pricedDays === 0) {
		return 'noch kein Reisetag mit Preis'
	}
	return `${pricedDays} ${pricedDays === 1 ? 'Reisetag' : 'Reisetage'} mit Preis`
}

/**
 * The two figures a journey record can honestly carry (F2, 2026-08 design):
 * how many measured arrivals were punctual, and the delay they added up to.
 * Both count only journeys with a captured arrival - an unobserved arrival
 * is missing data, never a punctual train, and the caption says so.
 */
export const JourneyOverview = ({ journeys, now, watches = [] }: {
	journeys: TrackedJourney[]
	now: number
	/** Price series for the saving figure; without them it stays unmeasured. */
	watches?: Watch[]
}) => {
	const stats = journeyOverviewStats(journeys, now, watches)
	const measured = stats.measuredArrivals > 0
	return (
		<section className="journey-overview" aria-label="Statistik deiner Fahrten">
			<div className="stats">
				<div className="stat">
					<span className="stat-label">P&uuml;nktlich</span>
					<span className="stat-value num">
						{measured ? `${stats.onTimeArrivals} von ${stats.measuredArrivals}` : '\u2013'}
					</span>
					<span className="stat-sub">
						{arrivalsCaption(stats.measuredArrivals)}
					</span>
				</div>
				<div className="stat">
					<span className="stat-label">Versp&auml;tung gesamt</span>
					<span className="stat-value num">
						{measured ? delayLabel(stats.totalDelayMinutes) : '\u2013'}
					</span>
					<span className="stat-sub">erfasste Ank&uuml;nfte</span>
				</div>
			</div>
			{/* The measured saving keeps its count: a sum over three of eleven
			    journeys presented alone reads as a claim about eleven. */}
			{stats.savingsMeasured > 0 && (
				<p className="caption overview-note">
					{formatEuro(stats.savedEur)}&nbsp;&euro; gemessene Ersparnis bei {stats.savingsMeasured} von{' '}
					{stats.totalJourneys} {stats.totalJourneys === 1 ? 'Fahrt' : 'Fahrten'}.
				</p>
			)}
		</section>
	)
}

/**
 * The two figures the price list can honestly carry (P2, 2026-08 design):
 * how many alerts still run, and how many observed drops there were. The
 * largest drop rides under the count, so no figure is lost to the strip.
 */
export const WatchOverview = ({ watches, today }: { watches: Watch[]; today?: string }) => {
	const stats = watchOverviewStats(watches, today)
	return (
		<section className="watch-overview" aria-label="Statistik deiner Preisalarme">
			<div className="stats">
				<div className="stat">
					<span className="stat-label">Aktive Alarme</span>
					<span className="stat-value num">{stats.activeAlerts}</span>
					<span className="stat-sub">
						{pricedDaysCaption(stats.pricedDays)}
					</span>
				</div>
				<div className="stat">
					<span className="stat-label">Preisr&uuml;ckg&auml;nge</span>
					<span className="stat-value num">{stats.priceDrops}</span>
					<span className="stat-sub">
						{stats.largestDropEur === null
							? 'noch keiner beobachtet'
							: <>gr&ouml;&szlig;ter {formatEuro(stats.largestDropEur)}&nbsp;&euro;</>}
					</span>
				</div>
			</div>
			<p className="caption overview-note">
				Beobachtete Preisr&uuml;ckg&auml;nge sind keine gebuchte Ersparnis.
			</p>
		</section>
	)
}
