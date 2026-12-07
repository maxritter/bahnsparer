import { Fragment, type ComponentProps, type ReactNode } from 'react'
import type { BestMark } from '../lib/best-of.js'
import { samePhysicalConnection } from '../lib/dticket.js'
import { formatEuro, type SearchSort } from '../lib/filters.js'
import type { ExistingTicket } from '../lib/journeys.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection } from '../lib/types.js'
import { ConnectionRow } from './ConnectionRow.js'
import { connectionKey, isChosenFirstClassTrain } from './ConnectionPickerChoice.js'
import { withUpgradeTotal } from './ConnectionPickerFares.js'
import { isInspectableFlix } from './ConnectionPickerFlix.js'
import { ladderFare, type FareContext } from './ConnectionPickerLadderFare.js'
import type { DbRow } from './ConnectionPickerList.js'
import { CoveredGroupHead } from './ConnectionPickerRows.js'
import type { Recommendation } from './ConnectionPickerSearchPrice.js'
import { fareNote, isTotalKnown, rowActionLabel, upgradeRowProps, type RowFare } from './ConnectionPickerUpgrade.js'
import { FareLadder } from './TripPanels.js'

type RowProps = Partial<ComponentProps<typeof ConnectionRow>>

/** Everything a DB row reads from the picker around it. */
export interface DbRowContext {
	fareContext: FareContext
	existingTicket: ExistingTicket | undefined
	firstClass: boolean
	sort: SearchSort
	selected: Connection | null
	selectedListKey: string | null
	openKey: string | null
	recommended: Recommendation
	bestMarks: Map<Connection, BestMark[]>
	/** "nach X" or "ab X" when the second station is compared. */
	trainNote: ReactNode
	delays: ComponentProps<typeof ConnectionRow>['delays']
	scoreOf: (connection: Connection) => ConnectionScore | null
	fastest: number | undefined
	onwardAfterMiss: (station: string, afterDeparture: string) => { departure: string, arrival: string } | null
	flexOf: (connection: Connection) => number | null
	comparisonAfterKey: string | null
	comparisonRow: ReactNode
	onSelect: (connection: Connection) => void
	onToggle: (connection: Connection) => void
	onRetryPrice: (connection: Connection) => void
	onLoadLadder: (connection: Connection) => void
}

/** Everything a DB row's fare says beyond its price: still checked, an upgrade, or complete. */
const rowFare = (connection: Connection, key: string, context: DbRowContext): RowFare => {
	const { ladders, upgradeBaseFares } = context.fareContext
	/*
	 * Only ever from THIS row's own ladder, which the app holds for the
	 * chosen row and for any row the traveller has opened. A price
	 * shared with a proven upgrade is not proof of one - DB may sell a
	 * genuine ticket for the same amount - so an unchecked row says
	 * nothing rather than guessing.
	 */
	const fare = ladderFare(connection, context.fareContext)
	const proven = context.existingTicket || !context.firstClass
		? { ...fare, verification: false, upgradeOffer: null, usesDeutschlandTicket: false }
		: fare
	return {
		...proven,
		baseLoading: upgradeBaseFares[key]?.kind === 'loading',
		fareChecking: ladders[key]?.kind === 'loading',
	}
}

/**
 * This row's standing in the list, or nothing when it has none.
 *
 * Both notes only ever appear when the two rows differ. A recommendation that
 * IS the cheapest needs no sentence, and labelling one row twice would say the
 * list made a choice where it made none.
 */
// The compromise winner keeps its one-sentence "why" - the trade it made is
// what a chip alone cannot say. The cheapest no longer carries a note: the
// "Guenstigste" chip marks it, so a sentence saying the same is noise.
const recommendationNote = (connection: Connection, context: DbRowContext): ReactNode => {
	const { recommended } = context
	if (!recommended?.reason) {
		return null
	}
	const isRecommendedRow = connection === recommended.connection ||
		(context.firstClass && samePhysicalConnection(connection, recommended.connection))
	return isRecommendedRow ? recommended.reason : null
}

/**
 * Under the Flexpreis order the anchor says the flexible fare and a chip
 * names it; the best-of marks stay off, they rank the Sparpreis. A train
 * DB sells no Flexpreis for keeps its Sparpreis anchor and says so.
 */
const flexpreisProps = (connection: Connection, context: DbRowContext): RowProps => {
	if (context.existingTicket || context.sort !== 'flexpreis' || connection.deutschlandTicketCovered === true) {
		return {}
	}
	const flex = context.flexOf(connection)
	if (flex !== null) {
		// Built outside the object so the copy gate reads the class as a class.
		const flexMark = <span className="best-mark is-flexpreis">Flexpreis</span>
		return { priceSlot: <>{formatEuro(flex)} {'\u20ac'}</>, eyebrow: flexMark }
	}
	const state = context.fareContext.ladders[connectionKey(connection)]
	if (connection.refreshToken && (!state || state.kind === 'loading')) {
		return { priceSlot: 'Flexpreis wird gepr\u00fcft' }
	}
	return { note: 'kein Flexpreis f\u00fcr diesen Zug \u2013 Sparpreis gezeigt' }
}

/** The props a DB row takes beyond its fare: comparison station, marks, Flexpreis, ticket validity. */
const rowExtras = (connection: Connection, context: DbRowContext): RowProps => {
	const marks = context.bestMarks.get(connection)
	const showMarks = marks !== undefined && !context.existingTicket && context.sort !== 'flexpreis'
	return {
		...(context.trainNote ? { trainNote: context.trainNote } : {}),
		...(showMarks ? { markers: marks } : {}),
		...flexpreisProps(connection, context),
	}
}

const existingTicketProps = (connection: Connection, context: DbRowContext): RowProps => {
	const { existingTicket, recommended } = context
	if (!existingTicket) {
		return {}
	}
	const recommendedForTicket = recommended !== null && connectionKey(connection) === connectionKey(recommended.connection)
	const confirmed = existingTicket.validity === 'db-booking'
	// Built outside the object so the copy gate reads the classes as classes.
	const ticketMark = <span className="best-mark">Empfohlen</span>
	const validity = (
		<span className={confirmed ? 'existing-ticket-validity is-confirmed' : 'existing-ticket-validity'}>
			{confirmed ? 'Ticket gilt' : 'selbst pr\u00fcfen'}
		</span>
	)
	return {
		eyebrow: recommendedForTicket ? ticketMark : undefined,
		priceSlot: validity,
	}
}

/** The row's one action: choose it, or ask again for a price it still lacks. */
const RowAction = ({ connection, rendered, selected, fare, context }: {
	connection: Connection
	rendered: Connection
	selected: boolean
	fare: RowFare
	context: DbRowContext
}) => {
	const totalKnown = isTotalKnown(fare)
	const totalChecking = fare.fareChecking || fare.baseLoading
	const ticketMode = context.existingTicket !== undefined
	// The price anchor already says "Preis wird geprueft"; the action
	// waits with it rather than choosing a train at an unknown fare.
	const pricePending = !ticketMode && rendered.pricePending === true
	const choosable = ticketMode || totalKnown || isInspectableFlix(rendered)
	const waitsForTotal = !ticketMode && !totalKnown && totalChecking
	const choose = (): void => {
		if (choosable) {
			context.onSelect(rendered)
		} else {
			context.onRetryPrice(connection)
		}
	}
	return (
		<button
			type="button"
			className="chip-button"
			aria-pressed={selected}
			disabled={pricePending || waitsForTotal}
			onClick={choose}
		>
			{rowActionLabel({ selected, pricePending, choosable, totalChecking })}
		</button>
	)
}

/** "Alle Tarife" on demand, then the ladder: a second-class search outside existing-ticket mode. */
const RowTariffs = ({ connection, ladderKey, context }: {
	connection: Connection
	ladderKey: string
	context: DbRowContext
}) => {
	const { existingTicket, firstClass } = context
	const { ladders, hasBahnCard } = context.fareContext
	const offersAllTariffs = !existingTicket && !firstClass && !ladders[ladderKey] && connection.refreshToken
	return (
		<>
			{/* A text link, not a second button beside the one action (2026-09 audit, 6b). */}
			{offersAllTariffs && (
				<button
					type="button"
					className="link-button caption connection-tariffs"
					onClick={() => context.onLoadLadder(connection)}
				>
					Alle Tarife
				</button>
			)}
			{!existingTicket && (
				<FareLadder
					firstClass={firstClass}
					state={ladders[ladderKey] ?? { kind: 'idle' }}
					hasBahnCard={hasBahnCard}
				/>
			)}
		</>
	)
}

/** One DB connection of the list, with the comparison row when it follows this train. */
export const DbConnectionRow = ({ item, context }: { item: DbRow, context: DbRowContext }) => {
	const connection = item.connection
	const key = connectionKey(connection)
	const fare = rowFare(connection, key, context)
	const rendered = withUpgradeTotal(connection, fare.upgradeOffer, fare.usesDeutschlandTicket, fare.basePrice) ??
		connection
	// The class guard is what `matchesSelected` above already carries:
	// without it, choosing the first-class comparison marked the
	// SECOND-class fare of the same physical train "Gewaehlt" too, so
	// the list showed two answers to one question and the traveller
	// read their tap as having done nothing.
	const selected = key === context.selectedListKey || isChosenFirstClassTrain(context.selected, rendered)
	// The supplement outranks the recommendation reason: one explains
	// why this row was preselected, the other that its price is not
	// the whole ticket.
	const inspectable = isInspectableFlix(rendered)
	const rowNote = inspectable ? null : fareNote(fare, recommendationNote(connection, context))
	// A comparison row inside a second-class search states ITS OWN
	// class - the tag, the occupancy figure and the per-leg labels
	// all follow the fare rather than the query. A first-class
	// search stays first class throughout: its own upgrade
	// machinery is keyed on the query, not on the row.
	const rowFirstClass = rendered.firstClass === true || context.firstClass
	return (
		<Fragment>
			{item.groupHead && <CoveredGroupHead />}
			<ConnectionRow
				connection={rendered}
				expanded={context.openKey === key}
				selected={selected}
				firstClass={rowFirstClass}
				showClass={rowFirstClass !== context.firstClass}
				delays={context.delays}
				score={context.scoreOf(connection)}
				fastestDurationMs={context.fastest}
				onwardAfterMiss={context.onwardAfterMiss}
				{...rowExtras(connection, context)}
				{...(!inspectable && upgradeRowProps(fare, isTotalKnown(fare)))}
				{...(rowNote ? { note: rowNote } : {})}
				{...(rendered.matchedFlix && { trainNote: 'Flix und bahn.de' })}
				{...(inspectable && { priceSlot: 'Preis offen' })}
				{...existingTicketProps(connection, context)}
				action={<RowAction connection={connection} rendered={rendered} selected={selected} fare={fare} context={context} />}
				onToggle={() => context.onToggle(connection)}
			>
				<RowTariffs connection={connection} ladderKey={key} context={context} />
			</ConnectionRow>
			{context.comparisonAfterKey === key && context.comparisonRow}
		</Fragment>
	)
}
