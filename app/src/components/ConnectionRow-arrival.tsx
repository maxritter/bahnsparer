import type { ReactNode } from 'react'
import { formatClock } from '../lib/filters.js'
import { sellerExplicitInstant } from '../lib/seller-request.js'
import { monthLabel } from '../lib/labels.js'
import type { DelayRecord, DelayTable, RecentRecord } from '../lib/delay-table.js'
import type { Leg, Realtime } from '../lib/types.js'
import { ClockIcon, MinusIcon, PlusIcon } from './Icons.js'

export const compactPeriodLabel = (from: string, to: string): string => {
	const start = monthLabel(from)
	const end = monthLabel(to)
	const startParts = start.split(' ')
	const endParts = end.split(' ')
	return startParts[1] && startParts[1] === endParts[1]
		? `${startParts[0]}\u2013${endParts[0]} ${endParts[1]}`
		: `${start}\u2013${end}`
}

/** From this DB arrival delay today's live time replaces every historical clock (2026-12 design). */
export const LIVE_DELAY_FROM_MIN = 5
/** The cautious clock earns its place only this far after the planned arrival. */
const PLAN_GAP_MIN = 10
/** "Kam meist puenktlich an" needs this share of punctual arrivals ... */
const PUNCTUAL_SHARE_FROM = 70
/** ... and a typical delay under DB's own punctuality limit. */
const USUALLY_LATE_MIN = 6

/** DB's live arrival for this leg when it is late enough to change the plan, or null. */
export const liveDelayOf = (realtime: Realtime | null | undefined): Realtime | null =>
	realtime && realtime.delayMinutes >= LIVE_DELAY_FROM_MIN ? realtime : null

const arrivalInstant = (scheduled: string, delayMinutes: number): number | null => {
	const instant = sellerExplicitInstant(scheduled)
	return instant ? Date.parse(instant) + delayMinutes * 60_000 : null
}

const arrivalClock = (scheduled: string, delayMinutes: number): string => {
	const ms = arrivalInstant(scheduled, delayMinutes)
	return ms === null ? '' : formatClock(new Date(ms).toISOString())
}

/** A planning time rounded up to the next five minutes: 18:58 becomes 19:00. */
const cautiousClock = (scheduled: string, delayMinutes: number): string => {
	const ms = arrivalInstant(scheduled, delayMinutes)
	if (ms === null) {
		return ''
	}
	const step = 5 * 60_000
	return formatClock(new Date(Math.ceil(ms / step) * step).toISOString())
}

/** Whose arrivals these are, as a heading: the train, comparable trains or the stop's regional trains. */
export const arrivalBasisLabel = (record: DelayRecord, leg: Leg): ReactNode => {
	if (record.basis === 'regional') {
		return <>Nahverkehr an {leg.to}</>
	}
	if (record.basis !== 'category') {
		return <>{leg.line}</>
	}
	return leg.category ? <>&Auml;hnliche {leg.category}</> : <>{'\u00c4hnliche Z\u00fcge'}</>
}

/** The recent row when the last days disagree with the season, with its window length. */
const recentLeadOf = (recent: RecentRecord | null, delays: DelayTable): { row: RecentRecord, days: number } | null => {
	if (!recent || delays.recentDays === null || delays.recentUntil === null) {
		return null
	}
	return { row: recent, days: delays.recentDays }
}

/** Who arrived, as the start of the collapsed sentence. */
const subjectOf = (record: DelayRecord, leg: Leg, direct: boolean): { subject: string, plural: boolean } => {
	if (record.basis === 'regional') {
		return { subject: 'Nahverkehr', plural: false }
	}
	if (record.basis === 'category') {
		return { subject: leg.category ? `\u00c4hnliche ${leg.category}` : '\u00c4hnliche Z\u00fcge', plural: true }
	}
	return { subject: direct ? '' : leg.line, plural: false }
}

/**
 * The collapsed row's one plain sentence about past arrivals (2026-12 design):
 * "ICE 941 kam meist erst 18:38 an", "Kam meist puenktlich an", "Aehnliche ICE
 * kamen oft zu spaet an". The measured stop is named when the journey goes on
 * beyond it. One string, so the English catalogue can reorder it.
 */
export const pastArrivalSentence = ({ leg, record, recent, destination, direct }: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	destination: string
	direct: boolean
}): string => {
	const typical = recent ?? record
	const { subject, plural } = subjectOf(record, leg, direct)
	const verb = plural ? 'kamen' : 'kam'
	const where = leg.to === destination
		? (record.basis === 'regional' ? ' hier' : '')
		: ` in ${leg.to}`
	let outcome: string
	if (typical.arrivalPunctualPercent >= PUNCTUAL_SHARE_FROM && typical.arrivalMedianMinutes < USUALLY_LATE_MIN) {
		outcome = 'meist p\u00fcnktlich'
	} else if (typical.arrivalMedianMinutes >= USUALLY_LATE_MIN) {
		outcome = `meist erst ${arrivalClock(leg.arrival, typical.arrivalMedianMinutes)}`
	} else {
		outcome = 'oft zu sp\u00e4t'
	}
	const sentence = `${verb}${where} ${outcome} an`
	return subject ? `${subject} ${sentence}` : sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

/**
 * The collapsed row's arrival line. On a delayed travel day DB's live time
 * replaces every historical clock, so the row never shows a usual arrival
 * that lies before the one DB expects today.
 */
export const ArrivalCompactSummary = ({ leg, record, recent, delays, changes, destination, live }: {
	leg: Leg
	record: DelayRecord | null
	recent: RecentRecord | null
	delays: DelayTable | null
	changes: number
	destination: string
	/** DB's live arrival at the destination, already filtered by `liveDelayOf`. */
	live: Realtime | null
}) => {
	if (live) {
		return (
			<div className="arrival-compact-summary caption" role="group" aria-label={`Heutige Ankunft in ${destination}`}>
				<ClockIcon />
				<span className="arrival-compact-text">
					<span>Heute laut DB erst</span>{' '}
					<strong className="num">{formatClock(live.actual)}</strong>
				</span>
			</div>
		)
	}
	if (!record || !delays) {
		return null
	}
	const lead = recentLeadOf(recent, delays)
	return (
		<div className="arrival-compact-summary caption" role="group" aria-label={`Historische Ankunft in ${leg.to}`}>
			<ClockIcon />
			<span className="arrival-compact-text">
				{pastArrivalSentence({ leg, record, recent: lead?.row ?? null, destination, direct: changes === 0 })}
			</span>
		</div>
	)
}

/** Usual arrival and the time to plan for, or today's DB time on a delayed day. */
const ArrivalClocks = ({ leg, record, recent, changes, live }: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	changes: number
	live: Realtime | null
}) => {
	if (live) {
		return (
			<div className="arrival-clock-summary" role="group" aria-label={`Heutige Ankunft in ${leg.to}`}>
				<div className="arrival-clocks">
					<div>
						<span className="caption">Heute laut DB</span><strong className="num">{formatClock(live.actual)}</strong>
					</div>
				</div>
			</div>
		)
	}
	const typical = recent ?? record
	return (
		<div className="arrival-clock-summary" role="group" aria-label={`Historische Ankunft in ${leg.to}`}>
			<p className="caption">{arrivalBasisLabel(record, leg)}{record.basis !== 'regional' && <> &middot; {leg.to}</>}</p>
			{changes > 0 && <p className="caption">{changes === 1 ? 'Bei erreichtem Anschluss' : 'Bei erreichten Anschl\u00fcssen'}</p>}
			<div className="arrival-clocks">
				<div>
					<span className="caption">Kam meist an</span><strong className="num">{arrivalClock(leg.arrival, typical.arrivalMedianMinutes)}</strong>
				</div>
				{record.arrivalP90Minutes >= PLAN_GAP_MIN && (
					<div>
						<span className="caption">Plane lieber mit</span><strong className="num">{cautiousClock(leg.arrival, record.arrivalP90Minutes)}</strong>
					</div>
				)}
			</div>
		</div>
	)
}

/** "6 von 10": punctuality in tenths. */
const tenthsText = (percent: number): string => `${Math.round(percent / 10)} von 10`

/** "3 von 100", or "< 1 von 100" for a rare but real cancellation. */
const hundredthsText = (percent: number): string =>
	percent > 0 && percent < 0.5 ? '< 1 von 100' : `${Math.round(percent)} von 100`

/**
 * The arrival block under the last measurable stop (2026-12, merged Opus 5.6 +
 * Astra 6.3 design): two clocks, or today's DB time on a delayed day, then
 * three plain figures behind one closed disclosure. No sample sizes, no
 * method prose.
 */
export const ArrivalProfile = ({
	leg, record, recent, delays, notableCancellation, reliability, changes,
}: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	notableCancellation: boolean
	/** The journey's reliability score, 0-100, or null when it could not be measured. */
	reliability: number | null
	changes: number
}) => {
	const period = compactPeriodLabel(delays.from, delays.to)
	const lead = recentLeadOf(recent, delays)
	const typical = lead?.row ?? record
	const live = liveDelayOf(leg.arrivalRealtime)
	return (
		<section
			className="arrival-profile"
			role="group"
			aria-label={`Messwerte zur Ankunft in ${leg.to}`}
			data-season-punctual={record.arrivalPunctualPercent}
		>
			<div className="arrival-guidance">
				<ArrivalClocks leg={leg} record={record} recent={lead?.row ?? null} changes={changes} live={live} />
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
					<dl className="arrival-facts num">
						<div>
							<dt>P&uuml;nktlich am Ziel</dt>
							<dd>{tenthsText(typical.arrivalPunctualPercent)}</dd>
						</div>
						<div>
							<dt>Zug ausgefallen</dt>
							<dd>{hundredthsText(record.cancelledPercent)}</dd>
						</div>
						{reliability !== null && (
							<div>
								<dt>Alles wie geplant</dt>
								<dd>{`${reliability} von 100`}</dd>
							</div>
						)}
					</dl>
					<div className="arrival-method-notes">
						<p className="caption">{`P\u00fcnktlich hei\u00dft: unter ${delays.punctualUnderMinutes} min zu sp\u00e4t.`}</p>
						<p className="caption">{lead ? `Aus den letzten ${lead.days} Tagen und ${period}.` : `Aus Fahrten von ${period}.`}</p>
						<p className="caption">Dein Reisetag kann anders laufen.</p>
					</div>
				</div>
			</details>
		</section>
	)
}
