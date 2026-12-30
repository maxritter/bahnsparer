import type { ReactNode } from 'react'
import { BEST_MARK_LABELS, type BestMark } from '../lib/best-of.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection, Leg } from '../lib/types.js'
import { DetailNotices } from './ConnectionRow-head.js'
import { ItineraryLeg, transferPredecessor, type LegProfile, type OnwardAfterMiss } from './ConnectionRow-itinerary.js'
import { ChevronIcon } from './Icons.js'

/** The legs the score could not measure; the chances themselves sit in the transfer boxes. */
const ScoreBreakdown = ({ score }: { score: ConnectionScore }) => {
	if (score.uncovered.length === 0) {
		return null
	}
	return (
		<section className="score-detail" aria-label="Fehlende Daten">
			<h4>Fehlende Daten</h4>
			<p className="caption">
				F&uuml;r {score.uncovered.join(', ')} fehlen Daten. Die Zuverl&auml;ssigkeit
				{' '}ber&uuml;cksichtigt deshalb nur den &uuml;brigen Teil der Reise.
			</p>
		</section>
	)
}

export const BestMarks = ({ eyebrow, marks, toggle }: { eyebrow: ReactNode, marks: BestMark[], toggle: ReactNode }) => (
	<div className="best-marks">
		{eyebrow}
		{marks.map(mark => (
			<span key={mark} className={`best-mark is-${mark}`}>{BEST_MARK_LABELS[mark]}</span>
		))}
		{toggle}
	</div>
)

/**
 * One disclosure control: labelled "Details" with chevron on the collapsed
 * footer bar, compact closing chevron in the head once open (2026-09-05 audit,
 * 6b). Keeps the stable accessible name "Details anzeigen" / "Details schliessen".
 */
export const DisclosureToggle = ({ expanded, onToggle }: { expanded: boolean, onToggle: () => void }) => (
	<button
		type="button"
		className={expanded ? 'icon-button connection-disclosure is-open' : 'connection-disclosure-text'}
		aria-label={expanded ? 'Details schlie\u00dfen' : 'Details anzeigen'}
		aria-expanded={expanded}
		onClick={onToggle}
	>
		{!expanded && <span>Details</span>}
		<ChevronIcon />
	</button>
)

export const ConnectionDetail = ({ connection, itinerary, profiles, firstClass, score, delays, reliability, compare, onwardAfterMiss, action, children }: {
	connection: Connection
	itinerary: Leg[]
	profiles: LegProfile[]
	firstClass: boolean
	score: ConnectionScore | null
	delays: DelayTable | null
	reliability: number | null
	compare: string | null
	onwardAfterMiss?: OnwardAfterMiss
	action?: ReactNode
	children?: ReactNode
}) => (
	<div className="connection-detail">
		{/*
		  * First line of the details, as the gallery has it (S5): in the price
		  * column it widened that column until the duration and the transfer
		  * note stood one word per line (Pixel 7a, 2026-09-07).
		  */}
		{compare && <p className="connection-compare caption">{compare}</p>}
		<h4 className="sr-only">Reiseverlauf</h4>
		<ol className="itinerary">
			{itinerary.map((leg, index) => (
				<ItineraryLeg
					key={`${leg.departure}-${leg.line}-${index}`}
					leg={leg}
					firstClass={firstClass}
					previous={transferPredecessor(itinerary, index)}
					last={index === itinerary.length - 1}
					profile={profiles[index]}
					score={score}
					delays={delays}
					notableCancellation={score?.cancellations.some(one => one.line === leg.line) ?? false}
					reliability={reliability}
					changes={connection.changes}
					plannedArrival={connection.arrival}
					onwardAfterMiss={onwardAfterMiss}
				/>
			))}
		</ol>
		{connection.reservationOutsidePresale && (
			<p className="caption">Sitzplatzreservierung noch au&szlig;erhalb des Vorverkaufszeitraums.</p>
		)}
		<DetailNotices
			urgent={connection.notices.filter(notice => notice.priority === 'HOCH')}
			routine={connection.notices.filter(notice => notice.priority !== 'HOCH')}
		/>
		{score && <ScoreBreakdown score={score} />}
		{children}
		{action && <div className="connection-actions is-detail">{action}</div>}
	</div>
)
