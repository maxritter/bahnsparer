import type { ReactNode } from 'react'
import {
	OCCUPANCY_LABELS, formatClock, formatDuration, formatDurationCompact, formatEuro, occupancyLevel, transferMinutes,
} from '../lib/filters.js'
import { applyVoucher } from '../lib/voucher.js'
import { useVouchers } from './VoucherContext.js'
import type { DelayRecord, DelayTable } from '../lib/delay-table.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection, Leg, Realtime } from '../lib/types.js'
import { marksInOrder, type BestMark } from '../lib/best-of.js'
import { SeatIcon } from './Icons.js'
import { ReliabilityInfo } from './ReliabilityInfo.js'
import { ArrivalCompactSummary, compactPeriodLabel, liveDelayOf } from './ConnectionRow-arrival.js'
import { BestMarks, ConnectionDetail, DisclosureToggle } from './ConnectionRow-detail.js'
import { ClassMeta, ConnectionPrice, ConnectionWarnings, TransferSummary } from './ConnectionRow-head.js'
import { Delay, legProfiles, type LegProfile, type OnwardAfterMiss } from './ConnectionRow-itinerary.js'

export { type OnwardAfterMiss } from './ConnectionRow-itinerary.js'
export { MissedShare } from './ConnectionRow-transfer.js'

/**
 * From where the reliability dot turns green.
 *
 * The number carries the meaning either way - the dot only lets a scan find
 * the dependable rows. 80 is the top of the `minScore` filter's own ladder
 * (40/50/60/70), and the line the 2026-08 design draws: 89 green, 76 not.
 */
const RELIABLE_FROM = 80

/**
 * The weakest leg's punctuality, which is the journey's.
 *
 * A trip is only as reliable as the leg that makes you miss the change, so the
 * minimum is the honest single figure - an average over legs would let a
 * dependable second half hide a first half that strands you in Fulda.
 *
 * This is what `FareFilters.minPunctualPercent` filters on, and it stays a
 * per-leg minimum rather than becoming the Zuverlaessigkeits-Score: that filter
 * is persisted in watch configuration, and changing what it means would change
 * what every stored watch is asking for. The score has its own filter beside it.
 *
 * The SHORTCUT that used to live here - "the minimum ignores how much slack each
 * change actually has" - is resolved: slack IS modelled now, in `score.ts`,
 * which is what the Zuverlaessigkeits-Score exists to express. This function
 * deliberately keeps the old, simpler meaning for the old, simpler filter.
 */
export const weakestLeg = (connection: Connection, delays: DelayTable | null): number | null => {
	if (!delays) {
		return null
	}
	let worst: number | null = null
	for (const leg of connection.legs) {
		const record = delays.lookup(leg, 'to')
		if (record && (worst === null || record.arrivalPunctualPercent < worst)) {
			worst = record.arrivalPunctualPercent
		}
	}
	return worst
}

/** The train labels of a connection as the row names them: "ICE 599 -> ICE 1601". */
export const trainLabels = (connection: Connection): string => {
	const trains = connection.legs.filter(leg => leg.product !== 'WALK').map(leg => leg.line)
	return trains.slice(0, 3).join(' \u2192 ') + (trains.length > 3 ? ' \u2026' : '')
}

/**
 * The one Kennzahl line: reliability as a dot plus the figure, occupancy as a
 * seat plus the word (2026-08 design). Neither colour nor icon stands alone -
 * the number and the word carry the meaning.
 */
export const ConnectionFacts = ({ reliability, partial, period, uncovered, load, hideUnknownLoad, children }: {
	/** 0-100, or null when the journey could not be measured. */
	reliability: number | null
	/** The figure covers only part of the journey. */
	partial?: boolean
	period?: string | null
	uncovered?: string[]
	/** Occupancy level 1-4, or 0 when unknown. */
	load: number
	/**
	 * Drop the seat fact instead of saying "unbekannt".
	 *
	 * The search list says it, because there the gap IS the answer: DB reports
	 * occupancy for most long-distance trains, so its absence is a fact about
	 * this train. A rescue row comes from a query that carries no occupancy at
	 * all, so the same word would describe the request, not the train.
	 */
	hideUnknownLoad?: boolean
	/** A further fact, such as a rescue row's delay against the booked arrival. */
	children?: ReactNode
}) => (
	<div className="connection-facts" role="group" aria-label="Verbindungswerte">
		<ReliabilityInfo
			reliability={reliability}
			partial={partial === true}
			good={reliability !== null && reliability >= RELIABLE_FROM}
			period={period ?? null}
			uncovered={uncovered ?? []}
		/>
		{(load > 0 || hideUnknownLoad !== true) && (
			<span className="connection-load caption">
				<SeatIcon />
				<span>Auslastung </span>
				{load > 0 ? OCCUPANCY_LABELS[load] : 'unbekannt'}
			</span>
		)}
		{children}
	</div>
)

/**
 * DB can encode a transfer as its own zero-minute section - a "Fahrrad" one
 * at the same stop, measured Stuttgart Flughafen/Messe -> Muenchen Hbf on
 * 2026-08-28 (tester report 2026-08-20). No times moved, no instruction
 * given, so the row said nothing and read as a phantom leg.
 */
const isShownLeg = (leg: Leg): boolean =>
	leg.product !== 'WALK' || new Date(leg.arrival).getTime() > new Date(leg.departure).getTime()

/** The shortest change between two trains, or null on a direct journey. */
const tightestTransfer = (connection: Connection): number | null => {
	const rail = connection.legs.filter(leg => leg.product !== 'WALK')
	const gaps = rail.slice(1)
		.map((leg, index) => transferMinutes(rail[index].arrival, leg.departure))
		.filter((gap): gap is number => gap !== null)
	return gaps.length ? Math.min(...gaps) : null
}

/** A score-less caller's own figure wins, even when that figure is null. */
const rowReliability = (reliabilityPercent: number | null | undefined, score: ConnectionScore | null): number | null => {
	if (reliabilityPercent !== undefined) {
		return reliabilityPercent
	}
	return score?.reliability ?? null
}

/** Beside the price rather than as a sentence of its own in the details. */
const slowerThanFastest = (connection: Connection, fastestDurationMs: number | undefined): string | null => {
	if (!fastestDurationMs || fastestDurationMs <= 0) {
		return null
	}
	const slower = Math.max(0, connection.durationMs - fastestDurationMs)
	return slower > 0 ? `${formatDuration(slower)} l\u00e4nger als die schnellste` : null
}

interface ArrivalSummary {
	leg: Leg
	record: DelayRecord | null
	delays: DelayTable | null
	/** DB's live arrival at the destination when it is late enough to replace the historical line. */
	live: Realtime | null
}

/** The anchor leg's measured arrival, or DB's live destination time on a delayed day. */
const arrivalSummary = (connection: Connection, itinerary: Leg[], profiles: LegProfile[], delays: DelayTable | null): ArrivalSummary | null => {
	const finalLeg = itinerary.at(-1)
	const live = liveDelayOf(finalLeg?.arrivalRealtime ?? connection.arrivalRealtime)
	const leg = itinerary[profiles.indexOf('anchor')]
	const record = leg && delays ? delays.lookup(leg, 'to') : null
	if (live && finalLeg) {
		return { leg: leg ?? finalLeg, record, delays, live }
	}
	return leg && record ? { leg, record, delays, live: null } : null
}

const connectionClassName = (connection: Connection, selected: boolean | undefined, className: string | undefined): string => {
	const classes = ['connection']
	if (connection.cancelled) {
		classes.push('is-cancelled')
	}
	if (selected) {
		classes.push('is-selected')
	}
	if (className) {
		classes.push(className)
	}
	return classes.join(' ')
}

/**
 * One priced connection as a card (2026-08 design): three anchors - clock,
 * duration, price - with one fact under each, then one line of Kennzahlen and
 * the actions. Everything else DB knows - platforms, onboard facilities, the
 * measured arrivals, the disruption text - lives one tap down, because putting
 * it all on the row turns a comparison list into a wall of text.
 *
 * Shared by the day list, the trip summary and the Fahrten rescue list, so the
 * three read the same way: a row without a score passes `reliabilityPercent`,
 * a row without a fare fills the price anchor through `priceSlot`.
 */
export const ConnectionRow = ({
	connection, expanded, selected, firstClass, action, note, markers, eyebrow, className,
	delays, score, reliabilityPercent, hideUnknownLoad, priceSlot, fastestDurationMs, showClass, trainNote, facts, showArrivalSummary = true,
	onwardAfterMiss, onToggle, children,
}: {
	connection: Connection
	expanded: boolean
	/** This is the connection the trip will be booked with. */
	selected?: boolean
	firstClass: boolean
	/**
	 * Which of the day's best-of marks this row earns - Guenstigste, Schnellste,
	 * Zuverlaessigste, Bester Kompromiss - shown as chips so the four axes are scannable
	 * without sorting the list four times. Only ever set where the winners differ.
	 */
	markers?: BestMark[]
	/** A chip in the row's chip line, before the best-of marks: "Zweites Ziel", "Nicht bestaetigt". */
	eyebrow?: ReactNode
	/** A visual variant owned by the caller; the shared row keeps its structure. */
	className?: string
	/**
	 * What this row does next, in the footer beside the details control:
	 * choosing it in a leg step, sharing it in the summary, following it in
	 * Fahrten. The row never books on its own - the hand-off to bahn.de happens
	 * once, on the last step, for the whole trip.
	 */
	action?: ReactNode
	/**
	 * One line about this row's standing in the list - why it was preselected,
	 * or what its fare compares against. Under the head, never inside it.
	 */
	note?: ReactNode
	/** The shipped delay table, or null while its chunk is still loading. */
	delays: DelayTable | null
	/** Both scores for this connection, or null until the table and weights land. */
	score: ConnectionScore | null
	/** The booking summary keeps its compact leg row; comparisons expose the clock pair. */
	showArrivalSummary?: boolean
	/**
	 * A reliability figure computed elsewhere, for a caller that has none of the
	 * score's internals - the Fahrten rescue list. Wins over `score.reliability`.
	 */
	reliabilityPercent?: number | null
	/** Drop the seat fact rather than saying "unbekannt" - see `ConnectionFacts`. */
	hideUnknownLoad?: boolean
	/** What stands in the price anchor when there is no fare: "+53 min" on a rescue row. */
	priceSlot?: ReactNode
	/** The shortest journey offered that day, for the Reisezeit comparison in the details. */
	fastestDurationMs?: number
	/**
	 * Say the class on this row. The day head says it once for the whole list,
	 * so only a row in a DIFFERENT class - the first-class comparison, a mixed
	 * summary - carries the tag (2026-08 design).
	 */
	showClass?: boolean
	/** Appended to the train labels: "nach Berlin Hbf" when a second station is compared. */
	trainNote?: ReactNode
	/** A further Kennzahl beside reliability and occupancy. */
	facts?: ReactNode
	/** The list's own answer to a missed change, for the transfer box in the details. */
	onwardAfterMiss?: OnwardAfterMiss
	onToggle: () => void
	children?: ReactNode
}) => {
	const itinerary = connection.legs.filter(isShownLeg)
	const profiles = legProfiles(itinerary, delays)
	const arrival = showArrivalSummary && !expanded && !connection.cancelled
		? arrivalSummary(connection, itinerary, profiles, delays)
		: null
	const load = occupancyLevel(connection.occupancy, firstClass)
	const price = connection.price
	const urgentCount = connection.notices.filter(notice => notice.priority === 'HOCH').length
	const bestMarks = marksInOrder(markers)
	const reliability = rowReliability(reliabilityPercent, score)
	const withSource = price === 0 && connection.deutschlandTicketCovered === true
	// A personal DB voucher from Profil: the anchor says what the traveller
	// pays, the note keeps DB's list price. Never on a partial fare.
	const vouchers = useVouchers()
	const flixPrice = connection.matchedFlix?.price === price
	const voucher = connection.hasPartialPrice || flixPrice ? null : applyVoucher(price, vouchers)
	const toggle = <DisclosureToggle expanded={expanded} onToggle={onToggle} />

	const kennzahlen = (
		<ConnectionFacts
			reliability={reliability}
			partial={reliability !== null && (score?.uncovered.length ?? 0) > 0}
			period={delays ? compactPeriodLabel(delays.from, delays.to) : null}
			uncovered={score?.uncovered ?? []}
			load={load}
			{...(hideUnknownLoad === true ? { hideUnknownLoad: true } : {})}
		>
			{facts}
		</ConnectionFacts>
	)

	return (
		<li className={connectionClassName(connection, selected, className)}>
			{(eyebrow || bestMarks.length > 0 || expanded) && (
				<BestMarks eyebrow={eyebrow} marks={bestMarks} toggle={expanded && toggle} />
			)}
			<div className="connection-head">
				<span className="connection-clock num">
					<span className="connection-clock-part">{formatClock(connection.departure)}</span>
					<span className="connection-clock-separator">{'\u2013'}</span>
					<span className="connection-clock-part">{formatClock(connection.arrival)}</span>
					<Delay realtime={connection.arrivalRealtime} />
				</span>
				<span className="connection-duration num">{formatDurationCompact(connection.durationMs)}</span>
				<ConnectionPrice price={price} voucherPrice={voucher?.price ?? null} withSource={withSource} priceSlot={priceSlot} />
				<span className="connection-trains caption">
					{trainLabels(connection)}
					{trainNote && <> {'\u00b7'} {trainNote}</>}
				</span>
				<TransferSummary connection={connection} tightest={tightestTransfer(connection)} />
				{withSource && (
					<span className="connection-price-notes caption">
						<span className="connection-price-source">mit D-Ticket</span>
					</span>
				)}
				{voucher && (
					<span className="connection-price-notes caption">
						<span className="connection-price-source">mit Gutschein statt {formatEuro(voucher.listPrice)} {'\u20ac'}</span>
					</span>
				)}
				{showClass && <ClassMeta firstClass={firstClass} />}
			</div>

			{/*
			  * The action sits on the collapsed row, not behind the expander: a
			  * traveller who has read the times and the price has already decided,
			  * and making them expand the row first put a tap between the decision
			  * and the act. Opened, the same action closes the details instead.
			  */}
			<div className="connection-foot is-stacked">
				{kennzahlen}
				{arrival && (
					<ArrivalCompactSummary
						leg={arrival.leg}
						record={arrival.record}
						recent={arrival.delays?.recent(arrival.leg, 'to') ?? null}
						delays={arrival.delays}
						changes={connection.changes}
						destination={connection.legs[connection.legs.length - 1]?.to ?? arrival.leg.to}
						live={arrival.live}
					/>
				)}
				{note && <p className="connection-note caption">{note}</p>}
				{!expanded && (
					<div className="connection-foot-bar">
						{toggle}
						{action && <span className="connection-actions">{action}</span>}
					</div>
				)}
			</div>

			<ConnectionWarnings connection={connection} urgentCount={urgentCount} />

			{expanded && (
				<ConnectionDetail connection={connection} itinerary={itinerary} profiles={profiles} firstClass={firstClass}
					score={score} delays={delays} reliability={reliability}
					compare={slowerThanFastest(connection, fastestDurationMs)}
					onwardAfterMiss={onwardAfterMiss} action={action}>
					{children}
				</ConnectionDetail>
			)}
		</li>
	)
}
