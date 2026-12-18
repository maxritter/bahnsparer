import type { ReactNode } from 'react'
import { formatClock } from '../lib/filters.js'
import { sellerExplicitInstant } from '../lib/seller-request.js'
import { monthLabel, shortDate } from '../lib/labels.js'
import type { DelayRecord, DelayTable, RecentRecord } from '../lib/delay-table.js'
import type { ConnectionScore, ReliabilityPart } from '../lib/score.js'
import type { Leg } from '../lib/types.js'
import { ClockIcon, MinusIcon, PlusIcon } from './Icons.js'

const COUNT_FORMATTER = new Intl.NumberFormat('de-DE')

export const compactPeriodLabel = (from: string, to: string): string => {
	const start = monthLabel(from)
	const end = monthLabel(to)
	const startParts = start.split(' ')
	const endParts = end.split(' ')
	return startParts[1] && startParts[1] === endParts[1]
		? `${startParts[0]}\u2013${endParts[0]} ${endParts[1]}`
		: `${start}\u2013${end}`
}

const recentWindowEndLabel = (exclusiveEnd: string): string => {
	const lastDay = new Date(Date.parse(`${exclusiveEnd}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
	return shortDate(lastDay).replace(/^[^,]+,\s*/, '')
}

const arrivalClock = (scheduled: string, delayMinutes: number): string => {
	const instant = sellerExplicitInstant(scheduled)
	return instant ? formatClock(new Date(Date.parse(instant) + delayMinutes * 60_000).toISOString()) : ''
}

export const arrivalBasisLabel = (record: DelayRecord, leg: Leg): ReactNode => {
	if (record.basis === 'regional') {
		return <>Nahverkehr an {leg.to}</>
	}
	if (record.basis !== 'category') {
		return <>{leg.line}</>
	}
	return leg.category ? <>vergleichbare {leg.category}-Z&uuml;ge</> : <>{'vergleichbare Z\u00fcge'}</>
}

/** A recent row that disagrees with the season, together with the window it was measured in. */
interface RecentLead {
	row: RecentRecord
	days: number
	until: string
}

const recentLead = (recent: RecentRecord | null, delays: DelayTable): RecentLead | null => {
	if (!recent || delays.recentDays === null || delays.recentUntil === null) {
		return null
	}
	return { row: recent, days: delays.recentDays, until: delays.recentUntil }
}

/**
 * Compact one-line historical arrival summary for collapsed comparison rows.
 * Keeps median and p90 comparable without tapping while staying visually
 * subordinate to the scheduled timetable clock.
 */
export const ArrivalCompactSummary = ({ leg, record, recent, delays, changes, destination }: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	changes: number
	destination: string
}) => {
	const lead = recentLead(recent, delays)
	const typical = lead?.row ?? record
	const period = compactPeriodLabel(delays.from, delays.to)
	const sameDestination = leg.to === destination
	const qualifier = changes === 1 ? 'bei Anschluss' : changes > 1 ? 'bei Anschl\u00fcssen' : null
	return (
		<div className="arrival-compact-summary caption" role="group" aria-label={`Historische Ankunft in ${leg.to}`}>
			<ClockIcon />
			<span className="arrival-compact-text">
				<span>Historisch</span>{' '}
				<span>
					({arrivalBasisLabel(record, leg)}
					{record.basis !== 'regional' && !sameDestination && <> {'\u00b7'} {leg.to}</>}
					{qualifier && <> {'\u00b7'} <span>{qualifier}</span></>}):
				</span>{' '}
				<span>meist</span>{' '}
				<strong className="num">{arrivalClock(leg.arrival, typical.arrivalMedianMinutes)}</strong>
				{lead && <> ({`${lead.days} Tage bis ${recentWindowEndLabel(lead.until)}`})</>}
				{' \u00b7 '}
				<span>9 von 10 bis</span>{' '}
				<strong className="num">{arrivalClock(leg.arrival, record.arrivalP90Minutes)}</strong>
				{lead && <> ({period})</>}
			</span>
		</div>
	)
}

/** The same observed clock pair on the comparison row and in its details. */
export const ArrivalClocks = ({ leg, record, recent, delays, changes }: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	changes: number
}) => {
	const lead = recentLead(recent, delays)
	const typical = lead?.row ?? record
	const period = compactPeriodLabel(delays.from, delays.to)
	return (
		<div className="arrival-clock-summary" role="group" aria-label={`Historische Ankunft in ${leg.to}`}>
			<p className="caption">Historische Ankunft &middot; {arrivalBasisLabel(record, leg)}{record.basis !== 'regional' && <> &middot; {leg.to}</>}{!lead && <> &middot; {period}</>}</p>
			{changes > 0 && <p className="caption">{changes === 1 ? 'Bei erreichtem Anschluss' : 'Bei erreichten Anschl\u00fcssen'}</p>}
			<div className="arrival-clocks">
				<div>
					<span className="caption">Meist angekommen</span><strong className="num">{arrivalClock(leg.arrival, typical.arrivalMedianMinutes)}</strong>
					{lead && <span className="caption">{lead.days} Tage bis {recentWindowEndLabel(lead.until)}</span>}
				</div>
				<div>
					<span className="caption">9 von 10 bis</span><strong className="num">{arrivalClock(leg.arrival, record.arrivalP90Minutes)}</strong>
					{lead && <span className="caption">{period}</span>}
				</div>
			</div>
		</div>
	)
}

const partBasisLabel = (basis: ReliabilityPart['basis']): string | null => {
	if (basis === 'category') {
		return 'Wert aus vergleichbaren Z\u00fcgen'
	}
	if (basis === 'regional') {
		return 'Wert aus dem Nahverkehr an diesem Halt'
	}
	return null
}

/** "5 von 10 Fahrten kommen zu spaet" - the late share of an arrival, in tenths. */
const LateShare = ({ punctualPercent }: { punctualPercent: number }) => {
	const late = 10 - Math.round(punctualPercent / 10)
	if (late <= 0) {
		return <>Fast alle Fahrten kommen p&uuml;nktlich.</>
	}
	if (late === 1) {
		return <>1 von 10 Fahrten kommt zu sp&auml;t.</>
	}
	return <>{late} von 10 Fahrten kommen zu sp&auml;t.</>
}

const tenths = (percent: number): number => Math.round(percent / 10)

/** What "wie geplant" includes for the journey's changes. */
const changesHeldText = (changes: number): string => {
	if (changes === 1) {
		return 'Anschluss erreicht, '
	}
	return changes > 1 ? 'alle Anschl\u00fcsse erreicht, ' : ''
}

const RecentWindowNote = ({ lead, record, period }: { lead: RecentLead, record: DelayRecord, period: string }) => (
	<p className="caption num">
		Das sind die letzten {lead.days} Tage bis {recentWindowEndLabel(lead.until)}
		{' '}({COUNT_FORMATTER.format(lead.row.observations)} Ank&uuml;nfte).
		{' '}{period}: {tenths(record.arrivalPunctualPercent)} von 10 p&uuml;nktlich
		{' '}(<span className="num">{record.arrivalPunctualPercent}&nbsp;%</span>).
	</p>
)

const ReliabilityNote = ({ reliability, changes }: { reliability: number, changes: number }) => (
	<p className="caption">
		<strong className="num">{reliability}&nbsp;% zuverl&auml;ssig:</strong>
		{' '}{reliability} von 100 vergleichbaren Fahrten verliefen wie geplant &ndash;
		{' '}{changesHeldText(changes)}
		p&uuml;nktlich am Ziel, kein Ausfall.
	</p>
)

/**
 * The approved 1a clock pair uses observed median and season p90 values.
 * A differing recent median keeps its own window. Definitions and reliability
 * remain in the disclosure rather than becoming a second headline statistic.
 */
export const ArrivalProfile = ({
	leg, record, recent, delays, basisLabel, notableCancellation, reliability, changes, score,
}: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	/** Whose record this is: the train, "vergleichbare ICE-Zuege" or the stop's regional trains. */
	basisLabel: ReactNode
	notableCancellation: boolean
	/** The journey's reliability score, 0-100, or null when it could not be measured. */
	reliability: number | null
	changes: number
	score: ConnectionScore | null
}) => {
	const period = compactPeriodLabel(delays.from, delays.to)
	const lead = recentLead(recent, delays)
	const typical = lead?.row ?? record
	const usual = arrivalClock(leg.arrival, typical.arrivalMedianMinutes)
	const latest = arrivalClock(leg.arrival, record.arrivalP90Minutes)
	// Which changes were measured on comparable trains rather than the train
	// itself: the one honesty note the transfer box no longer carries.
	const approximated = (score?.parts ?? []).filter(part => part.minutes !== null && part.basis !== 'train')
	return (
		<section
			className="arrival-profile"
			role="group"
			aria-label={`Messwerte zur Ankunft in ${leg.to}`}
			data-season-punctual={record.arrivalPunctualPercent}
		>
			<div className="arrival-guidance">
				<ArrivalClocks leg={leg} record={record} recent={recent} delays={delays} changes={changes} />
				<span className="caption"><LateShare punctualPercent={typical.arrivalPunctualPercent} /></span>
				{notableCancellation && (
					<span className="caption">
						<small>F&auml;llt auff&auml;llig oft aus: {record.cancelledPercent}&nbsp;% der Fahrten.</small>
					</span>
				)}
			</div>
			<details className="arrival-method">
				<summary>
					<span>Zuverl&auml;ssigkeit im Detail</span>
					<span className="arrival-method-toggle" aria-hidden="true"><PlusIcon /><MinusIcon /></span>
				</summary>
				<div className="arrival-method-body">
					<p className="caption num">
						9 von 10 Fahrten waren bis {latest} da, die H&auml;lfte bis {usual}.
						{' '}{tenths(typical.arrivalPunctualPercent)} von 10 kamen p&uuml;nktlich an
						{' '}(<span className="num">{typical.arrivalPunctualPercent}&nbsp;%</span>, weniger als {delays.punctualUnderMinutes} min Versp&auml;tung, wie die DB es z&auml;hlt).
						{record.cancelledPercent > 0 && <> {record.cancelledPercent}&nbsp;% fielen aus.</>}
					</p>
					{lead && <RecentWindowNote lead={lead} record={record} period={period} />}
					{reliability !== null && <ReliabilityNote reliability={reliability} changes={changes} />}
					{approximated.map(part => (
						<p key={part.label} className="caption">
							{part.label.replace(/^Umstieg in (.+), \d+ min$/, 'Anschluss in $1')}: {partBasisLabel(part.basis)}.
						</p>
					))}
					<p className="caption">
						{period} {'\u00b7'} {basisLabel} {'\u00b7'} {COUNT_FORMATTER.format(record.observations)} Ank&uuml;nfte.
						{' '}Historische Werte, keine Vorhersage f&uuml;r deinen Reisetag.
					</p>
				</div>
			</details>
		</section>
	)
}
