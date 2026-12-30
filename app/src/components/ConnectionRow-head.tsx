import type { ReactNode } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { Connection, Leg } from '../lib/types.js'
import { AlertIcon } from './Icons.js'

type BarPart = { leg: Leg, offset: number, width: number }

const barPart = (leg: Leg, start: number, total: number): BarPart | null => {
	const from = new Date(leg.departure).getTime()
	const to = new Date(leg.arrival).getTime()
	if (Number.isNaN(from) || Number.isNaN(to) || to <= from) {
		return null
	}
	return { leg, offset: (from - start) / total, width: (to - from) / total }
}

/**
 * The journey as a proportional bar: riding in ink, waiting as a gap.
 *
 * A change is the part of a trip that goes wrong and the part a list of times
 * hides - "9 h 01 min, 1 Umstieg" says nothing about the 84 minutes of it spent
 * standing in Augsburg. The bar makes that one glance instead of two
 * subtractions, and it makes two connections comparable without expanding
 * either.
 *
 * Shown only when there IS a change; on a direct train it would be one solid
 * block carrying no information.
 */
const JourneyBar = ({ connection }: { connection: Connection }) => {
	const start = new Date(connection.departure).getTime()
	const total = new Date(connection.arrival).getTime() - start
	if (Number.isNaN(total) || total <= 0) {
		return null
	}

	const parts = connection.legs
		.map(leg => barPart(leg, start, total))
		.filter((part): part is BarPart => part !== null)
	if (parts.length === 0) {
		return null
	}

	const waiting = Math.round((total - parts.reduce((sum, part) => sum + part.width * total, 0)) / 60000)

	return (
		<span
			className="journey-bar"
			role="img"
			aria-label={waiting > 0
				? `Reiseverlauf, davon ${waiting} Minuten Umstieg`
				: 'Reiseverlauf ohne Wartezeit'}
		>
			{parts.map((part, index) => (
				<span
					key={`${part.leg.departure}-${index}`}
					className={part.leg.product === 'WALK' ? 'is-walk' : ''}
					style={{ left: `${part.offset * 100}%`, width: `${part.width * 100}%` }}
				/>
			))}
		</span>
	)
}

const TransferCount = ({ changes, tightest }: { changes: number, tightest: number | null }) => {
	if (changes === 1) {
		return <>Umstieg{tightest !== null && <> {tightest} min</>}</>
	}
	return <>{changes} Umstiege{tightest !== null && <>, knappster {tightest} min</>}</>
}

/** "Direkt", or the journey bar with the number of changes and the tightest one. */
export const TransferSummary = ({ connection, tightest }: { connection: Connection, tightest: number | null }) => (
	<span className="connection-transfer caption">
		{connection.changes === 0
			? 'Direkt'
			: (
				<>
					<JourneyBar connection={connection} />
					<span>
						<TransferCount changes={connection.changes} tightest={tightest} />
					</span>
				</>
			)}
	</span>
)

const priceClassName = (withSource: boolean, pending: boolean): string => {
	let className = 'connection-price num'
	if (withSource) {
		className += ' has-source'
	}
	if (pending) {
		className += ' is-pending'
	}
	return className
}

/** The price anchor: the caller's slot, the pending state, or the price the traveller pays. */
export const ConnectionPrice = ({ price, voucherPrice, withSource, priceSlot }: {
	price: number | null
	voucherPrice: number | null
	withSource: boolean
	priceSlot?: ReactNode
}) => {
	const pending = price === null && !priceSlot
	const content = priceSlot ?? (price === null
		? 'Preis wird gepr\u00fcft'
		: <>{formatEuro(voucherPrice ?? price)} {'\u20ac'}</>)
	return <span className={priceClassName(withSource, pending)}>{content}</span>
}

export const ClassMeta = ({ firstClass }: { firstClass: boolean }) => (
	<span className="connection-meta caption">
		<span className={`travel-class-tag${firstClass ? ' is-first' : ''}`}>
			{firstClass ? '1. Klasse' : '2. Klasse'}
		</span>
		{' \u00b7 '}<span className="operator-tag">DB</span>
	</span>
)

/** The row's warnings: D-Ticket coverage, a partial fare, cancellations and HOCH disruptions. */
export const ConnectionWarnings = ({ connection, urgentCount }: { connection: Connection, urgentCount: number }) => (
	<>
		{connection.deutschlandTicketCovered && connection.price === null && (
			<p className="hint">
				D-Ticket deckt diese Verbindung; Restpreis der Gruppe folgt in der &Uuml;bersicht.
			</p>
		)}

		{connection.hasPartialPrice && (
			<p className="notice is-warn is-compact">
				<AlertIcon />
				Dieser Preis deckt nur den Teil der Strecke, den DB verkauft.
			</p>
		)}
		{connection.cancelled && (
			<p className="notice is-warn is-compact"><AlertIcon /> Teile dieser Verbindung fallen aus.</p>
		)}
		{connection.legs.some(leg => leg.reservationRequired) && (
			<p className="notice is-warn is-compact"><AlertIcon /> Reservierungspflicht</p>
		)}
		{/*
		  * Only HOCH reaches the row, and only as ONE line.
		  *
		  * Measured on Berlin -> Muenchen for 9 August 2026: DB attached
		  * "Der Zug faellt zwischen Bamberg und Bamberg aus" as HOCH and
		  * "RE 14, RE 19, RE 20 und S 1 - Bauarbeiten" as NIEDRIG. The second
		  * rides on every connection of the day and names lines this journey
		  * never touches, so showing both alike spent the row on noise.
		  *
		  * The full text used to sit here too, and DB writes paragraphs - on a
		  * list of a dozen connections that buried the times and the fares the
		  * list exists to compare. A disruption still must not be hidden, so
		  * the row keeps a one-line marker and the wording moves into the
		  * expander, one tap away.
		  */}
		{urgentCount > 0 && (
			<p className="notice is-warn is-compact">
				<AlertIcon />
				{urgentCount === 1
					? 'St\u00f6rung gemeldet'
					: `${urgentCount} St\u00f6rungen gemeldet`}
				{!connection.cancelled && ' \u00b7 wird weiter verkauft'}
			</p>
		)}
	</>
)

type Notice = Connection['notices'][number]

/** The wording behind the row's disruption marker, then DB's lower-ranked notes behind a disclosure. */
export const DetailNotices = ({ urgent, routine }: { urgent: Notice[], routine: Notice[] }) => (
	<>
		{/* The wording the row's one-line marker stands for. */}
		{urgent.map(notice => (
			<p key={notice.text} className="notice is-warn">
				<AlertIcon /> {notice.text}
			</p>
		))}
		{routine.length > 0 && (
			// Down here rather than on the row: DB ranked these below the
			// ones above, and most of them are line-wide roadworks that
			// this journey only passes near.
			<details className="disclosure more-notices">
				<summary>
					{routine.length} {routine.length === 1 ? 'weiterer Hinweis' : 'weitere Hinweise'} zur Strecke
				</summary>
				{routine.map(notice => (
					<p key={notice.text} className="caption">{notice.text}</p>
				))}
			</details>
		)}
	</>
)
