import { useEffect, useState } from 'react'
import { formatClock, formatDuration, formatEuro } from '../lib/filters.js'
import { loadDelayTable, type DelayTable } from '../lib/delay-table.js'
import {
	loadArrivalWindowModel, loadScoreModel,
	type ArrivalWindowModel, type ScoreModel,
} from '../lib/score.js'
import type { DTicketOffer } from '../lib/dticket.js'
import type { DticketTradeoff } from '../lib/dticket-tradeoff.js'
import type { Connection } from '../lib/types.js'
import { TrainIcon } from './Icons.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { SparcheckOffer } from './SparcheckOffer.js'

export { BeyondBorderPanel } from './TripPanelsBeyondBorder.js'
export { FareLadder } from './TripPanelsFareLadder.js'
export { SplitPanel } from './TripPanelsSplit.js'
export { OperatorPanel, operatorLabel, operatorOmissionMessage } from './TripPanelsOperator.js'
export { userErrorMessage as errorOf } from '../lib/user-error.js'

/**
 * The answers a trip step can ask DB for, and the record it reads off disk.
 *
 * Each one costs something - a fare ladder is a request, a split check is up to
 * twelve, the delay table is roughly 0.5 MB - so none of them is folded into a
 * screen that renders without them. They live here rather than inside one step
 * because the picker and the summary both need the same panels: the picker to
 * compare trains, the summary to check the one that was chosen.
 */

export type Async<T> =
	| { kind: 'idle' }
	| { kind: 'loading', checked?: number, total?: number }
	| { kind: 'none' }
	| { kind: 'ready', value: T }
	| { kind: 'error', message: string }

/**
 * The shipped delay table and fitted models, once their chunks arrive.
 *
 * The loaders cache the promise itself, so two steps mounted in the same tick
 * share one chunk load. Everything renders without them and gains the figures
 * when they land - a failed load is still a working screen, just one with no
 * score on it.
 *
 * One hook owns the three chunks because the same surfaces consume them. The
 * reliability model and table are required together; the arrival quantiles are
 * additive and fail open to the raw destination median and p90.
 */
export interface ScoreSource {
	table: DelayTable | null
	model: ScoreModel | null
	arrivalWindowModel: ArrivalWindowModel | null
}

export const useScoreSource = (): ScoreSource => {
	const [source, setSource] = useState<ScoreSource>({
		table: null, model: null, arrivalWindowModel: null,
	})
	useEffect(() => {
		let cancelled = false
		void Promise.all([
			loadDelayTable(),
			loadScoreModel(),
			// The arrival window is additive. A stale or unsupported artifact must not
			// remove the already-validated reliability score and raw destination table.
			loadArrivalWindowModel().catch(() => null),
		])
			.then(([table, model, arrivalWindowModel]) => {
				if (!cancelled) {
					setSource({ table, model, arrivalWindowModel })
				}
			})
			.catch(() => {
				// The screen remains usable without historical scores.
			})
		return () => {
			cancelled = true
		}
	}, [])
	return source
}

/** A line name kept on one line: "ICE 1601" never breaks between product and number. */
const unbroken = (line: string): string => line.replaceAll(' ', '\xa0')

/*
 * What the ticket from the change station gives up (Option A, 2026-12-06):
 * the Zugbindung stays when the feeder is late, and how often that feeder
 * misses the paid train. Two lines, no separator, under the remainder.
 */
const DTicketTradeoffLines = ({ tradeoff }: { tradeoff: DticketTradeoff }) => {
	const train = unbroken(tradeoff.train)
	return (
		<>
			{tradeoff.trainBound && (
				<p className="caption dticket-tradeoff">
					{tradeoff.feederFeminine
						? <>Zugbindung bleibt bei versp&auml;teter {unbroken(tradeoff.feeder)}.</>
						: <>Zugbindung bleibt bei versp&auml;tetem {unbroken(tradeoff.feeder)}.</>}
				</p>
			)}
			{tradeoff.missedOfTen !== null && (
				<p className="caption dticket-miss">
					{tradeoff.missedOfTen === 1
						? <>1 von 10 Fahrten verpasst den {train}.</>
						: <>{tradeoff.missedOfTen} von 10 Fahrten verpassen den {train}.</>}
				</p>
			)}
		</>
	)
}

export const DTicketPanel = ({ offer, covered, coveredHref, onRetry, tradeoff = null }: {
	offer: Async<DTicketOffer>
	covered: Async<Connection>
	/** bahn.de, restricted to the regional connections the ticket covers. */
	coveredHref: (connection: Connection) => string
	onRetry?: () => void
	/** Only for a confirmed remainder of a party that all holds the ticket. */
	tradeoff?: DticketTradeoff | null
}) => (
	<>
		{offer.kind === 'loading' && <p className="caption">Die App pr&uuml;ft den Deutschlandticket-Preis ...</p>}
		{offer.kind === 'none' && (
			<p className="caption">F&uuml;r diese Verbindung konnte kein vollst&auml;ndiger Deutschlandticket-Preis ermittelt werden.</p>
		)}
		{offer.kind === 'error' && (
			<p className="error">Deutschlandticket-Preis konnte nicht gepr&uuml;ft werden. {offer.message}</p>
		)}
		{offer.kind === 'ready' && (
			<>
				<SparcheckOffer className="dticket-fare" title={<>Fahrpreis:</>}
					price={<>{formatEuro(offer.value.price)}{'\u00a0\u20ac'}</>}>
					<p className="caption">
					{offer.value.saving !== null && offer.value.saving > 0.01 && (
						<> {'\u2013'} {formatEuro(offer.value.saving)}{'\u00a0\u20ac'} weniger als regul&auml;r.</>
					)}
					</p>
					{tradeoff && <DTicketTradeoffLines tradeoff={tradeoff} />}
				</SparcheckOffer>
				{offer.value.purchase && (
					<p className="caption dticket-purchase">
						{offer.value.purchase.ticketsNeeded === 1
							? 'D-Ticket kaufen'
							: `${offer.value.purchase.ticketsNeeded} D-Tickets kaufen`}
						{': '}<strong className="num">{formatEuro(offer.value.purchase.total)}{'\u00a0\u20ac'}</strong>
						{' '}({formatEuro(offer.value.purchase.purchaseCost)}{'\u00a0\u20ac'} pro Monat
						{' + '}{formatEuro(offer.value.purchase.fareAfterPurchase)}{'\u00a0\u20ac'} Restpreis).
						{offer.value.purchase.saving !== null && (
							offer.value.purchase.saving > 0.01
								? <> {' '}{formatEuro(offer.value.purchase.saving)}{'\u00a0\u20ac'} g&uuml;nstiger als regul&auml;r.</>
								: <> Lohnt sich f&uuml;r diese Fahrt allein nicht.</>
						)}
					</p>
				)}
			</>
		)}
		{covered.kind === 'loading' && <p className="caption">Die App sucht eine Nahverkehrsverbindung ...</p>}
		{covered.kind === 'ready' && (
			<>
				<p className="hint">
					<TrainIcon />
					Der Deutschlandticket-Anteil ist abgedeckt: {formatClock(covered.value.departure)}
					{'\u2013'}{formatClock(covered.value.arrival)}, {formatDuration(covered.value.durationMs)},{' '}
					{covered.value.changes} Umstiege, ohne Aufpreis.
				</p>
				{/*
				  * Naming a connection without a way to reach it is where this panel
				  * stopped short: the answer was "yes, and it leaves at 08:12", and
				  * the traveller then had to rebuild that search on bahn.de by hand.
				  * The link carries the Deutschlandticket flags, so it lands on the
				  * regional-only set this figure came from rather than on the full
				  * timetable.
				  */}
				<ExternalBookingAction
					className="book is-quiet"
					href={coveredHref(covered.value)}
				>
					Diese Verbindung auf bahn.de
				</ExternalBookingAction>
			</>
		)}
		{covered.kind === 'none' && (
			<p className="caption">Keine durchgehende Nahverkehrs-Verbindung an diesem Tag.</p>
		)}
		{covered.kind === 'error' && (
			<p className="error">Nahverkehrsverbindung konnte nicht gesucht werden. {covered.message}</p>
		)}
		{onRetry && (offer.kind === 'error' || covered.kind === 'error') && (
			<button type="button" className="link" onClick={onRetry}>Deutschlandticket erneut pr&uuml;fen</button>
		)}
	</>
)
