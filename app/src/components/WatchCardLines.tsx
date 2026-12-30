import { euroCents, formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { lastMove, rateLabel, watchDayRows, watchSeries } from '../lib/watch-view.js'
import type { Watch } from '../lib/types.js'
import { lowestEver, nativeMoney, spanLabel } from './WatchCardLabels.js'

type DayRow = ReturnType<typeof watchDayRows>[number]
type Observation = NonNullable<DayRow['observation']>
type Provider = Observation['provider']
type Move = ReturnType<typeof lastMove>

const watchTitle = (watch: Watch): string =>
	watch.label || `${watch.origin.name} \u2192 ${watch.destination.name}`

/** A paused or ended watch: the route and one caption (P7). */
const CompactLines = ({ watch, title, span, expired, observation }: {
	watch: Watch
	title: string
	span: string
	expired: boolean
	observation: Observation | undefined
}) => {
	const dates = [...(watch.dates ?? [])].sort((a, b) => a.localeCompare(b))
	const last = dates.at(-1)
	const low = lowestEver(watch)
	return (
		<span className="watch-row-copy">
			<strong>{title}</strong>
			<span className="caption">
				{expired
					? (
						<>
							abgelaufen
							{last && <> {'\u00b7'} letzter Termin {shortDate(last)}</>}
							{low !== null && <> {'\u00b7'} Tiefstpreis war {formatEuro(low)}&nbsp;&euro;</>}
						</>
					)
					: (
						<>
							{span} {'\u00b7'} pausiert
							{observation && <> {'\u00b7'} zuletzt {formatEuro(observation.price)}&nbsp;&euro;</>}
						</>
					)}
			</span>
		</span>
	)
}

const LinesPrice = ({ observation, provider }: { observation: Observation | undefined, provider: Provider }) => (
	observation
		? (
			<strong className="num watch-row-price">
				{provider?.approximation && '\u2248 '}{formatEuro(observation.price)}&nbsp;&euro;
			</strong>
		)
		: <span className="caption watch-row-none">Noch kein Preis</span>
)

/** The limit, as a calm cue once the shown price is at or under it. */
const LimitCue = ({ threshold, price }: { threshold: number, price: number | undefined }) => (
	price !== undefined && euroCents(price) <= euroCents(threshold)
		? <span className="watch-row-limit is-reached">Limit {formatEuro(threshold)}&nbsp;&euro;{' erreicht'}</span>
		: <>Limit {formatEuro(threshold)}&nbsp;&euro;</>
)

const LinesSource = ({ provider, threshold, price }: { provider: Provider, threshold: number | null, price: number | undefined }) => (
	<>
		{provider && <> {'\u00b7'} {provider.name}{provider.originalPrice && <> {'\u00b7'} {nativeMoney(provider.originalPrice)}</>}</>}
		{threshold !== null && <> {'\u00b7'} <LimitCue threshold={threshold} price={price} /></>}
	</>
)

const LinesDelta = ({ move, provider, observation, today }: {
	move: Move
	provider: Provider
	observation: Observation | undefined
	today: string
}) => {
	if (move) {
		return (
			<span className={`caption watch-row-delta${move.delta < 0 ? ' is-down' : ''}`}>
				{move.delta < 0 ? '\u25bc' : '\u25b2'} {formatEuro(Math.abs(move.delta))}&nbsp;&euro;
			</span>
		)
	}
	if (provider?.approximation) {
		return <span className="caption watch-row-delta">{rateLabel(provider.approximation.observedOn, today)}</span>
	}
	return observation ? <span className="caption watch-row-delta">unver&auml;ndert</span> : null
}

/**
 * What a watch says about itself before it is opened (P2): one line with the
 * route and the price, one line with the days and what the price did. Paused
 * and ended watches (P7) collapse to the route and one caption. Also the
 * selector row of the wide layout, where the list only picks (PD1).
 */
export const WatchLines = ({ watch, today, now = Date.now(), compact = false }: {
	watch: Watch
	today: string
	now?: number
	compact?: boolean
}) => {
	const rows = watchDayRows(watch, today, now)
	const observation = rows.find(row => row.cheapest)?.observation ?? undefined
	const title = watchTitle(watch)
	const provider = observation?.provider
	const span = spanLabel(watch, today)

	if (compact) {
		return <CompactLines watch={watch} title={title} span={span} expired={rows.length === 0} observation={observation} />
	}

	return (
		<>
			<span className="watch-row-line">
				<strong className="watch-row-title">{title}</strong>
				<LinesPrice observation={observation} provider={provider} />
			</span>
			<span className="watch-row-line">
				<span className="caption">
					{span}
					<LinesSource provider={provider} threshold={watch.threshold} price={observation?.price} />
				</span>
				<LinesDelta move={lastMove(watchSeries(watch, today))} provider={provider} observation={observation} today={today} />
			</span>
		</>
	)
}
