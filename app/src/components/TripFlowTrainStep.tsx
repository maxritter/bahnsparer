import { ConnectionPicker, type PickerSort } from './ConnectionPicker.js'
import { InfoIcon } from './Icons.js'
import { todayInBerlin } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, FareFilters, FareOptions } from '../lib/types.js'
import type { TripChoices } from './TripFlowChoices.js'
import { isPickerReady } from './TripFlowCurrent.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

type WatchDayAction = (leg: LegKey, isoDay: string, threshold?: number) => Promise<void> | void

/** A fixed date whose DB response contains neither a price nor a connection. */
const FixedDayEmpty = ({ leg, onEditSearch, onWatch }: {
	leg: FlowLeg
	onEditSearch: () => void
	/**
	 * Watch this day for its first fare (7a, 2026-09-18). Handed in only where
	 * checks run in the background and the day still lies ahead; a day without
	 * a price is a dead end only if the single way out is back to the form.
	 */
	onWatch: (() => void) | undefined
}) => (
	<section className="fixed-day-empty" aria-labelledby="fixed-day-empty-title">
		<h3 id="fixed-day-empty-title">Keine Preise f&uuml;r diesen Reisetag</h3>
		{leg.messages.length > 0
			? leg.messages.map(message => (
				<p key={message} className="notice"><InfoIcon /> {message}</p>
			))
			: (
				<p className="notice">
					<InfoIcon /> DB liefert f&uuml;r diesen Reisetag keinen Preis f&uuml;r diese Strecke.
				</p>
			)}
		<p className="muted">
			Start, Ziel oder Datum pr&uuml;fen. Bei Bus und Tram kann eine Suche ab dem n&auml;chsten Bahnhof helfen.
		</p>
		<button type="button" className="is-primary is-block" onClick={onEditSearch}>
			Suche &auml;ndern
		</button>
		{leg.namedDay && leg.watchedDays.has(leg.namedDay)
			? <p className="caption fixed-day-empty-watch">Dieser Tag wird beobachtet. Du findest den Preisalarm unter Preise.</p>
			: onWatch && (
				<>
					<button type="button" className="is-block" onClick={onWatch}>Diesen Tag beobachten</button>
					{/* No promise about when: background checks have no fixed schedule. */}
					<p className="caption fixed-day-empty-watch">Bahnsparer meldet den ersten Preis, den eine Pr&uuml;fung findet.</p>
				</>
			)}
	</section>
)

/** Watching a fixed date is offered only where it runs and while it lies ahead. */
const fixedDayWatch = (native: boolean, leg: FlowLeg, onWatchDay: WatchDayAction): (() => void) | undefined => {
	const namedDay = leg.namedDay
	if (!native || !namedDay || namedDay <= todayInBerlin()) {
		return undefined
	}
	return () => {
		void onWatchDay(leg.key, namedDay)
	}
}

export interface TrainStepProps {
	leg: FlowLeg
	cell: CalendarCell | undefined
	providerFare: OperatorTrip | null
	fixedDayUnavailable: boolean
	choices: TripChoices
	roundTrip: boolean
	combined: boolean
	native: boolean
	notBefore: string | undefined
	api: DbApi
	operators: OperatorProvider[]
	options: FareOptions
	compareFirstClass: boolean
	filters: FareFilters
	ownsDeutschlandTicket: boolean
	onFilters: ((next: FareFilters) => void) | undefined
	sort: PickerSort | undefined
	onSort: ((next: PickerSort) => void) | undefined
	onEditSearch: () => void
	onBackToDay: () => void
	onAvailability: (available: boolean) => void
	onWatchDay: WatchDayAction
}

/**
 * Side by side the calendar is already on screen, so only a fixed
 * date keeps an edit action; a day is changed in the grid.
 */
const editDayOf = ({ leg, combined, onEditSearch, onBackToDay }: TrainStepProps): { onEditDay?: () => void } => {
	if (leg.namedDay) {
		return { onEditDay: onEditSearch }
	}
	return combined ? {} : { onEditDay: onBackToDay }
}

const DayPicker = (props: TrainStepProps & { cell: CalendarCell }) => {
	const { leg, cell, choices, roundTrip, notBefore, onFilters, sort, onSort } = props
	return (
		<ConnectionPicker
			// Per day: the picker holds the day's own async state (loaded
			// connections, fare ladders). Without a remount, choosing a second
			// day would show the first day's answers under the new date.
			key={`${leg.key}-${cell.isoDay}`}
			cell={cell}
			api={props.api}
			origin={leg.origin}
			destination={leg.destination}
			{...(leg.alternative ? { alternative: leg.alternative } : {})}
			filters={props.filters}
			options={props.options}
			compareFirstClass={props.compareFirstClass}
			ownsDeutschlandTicket={props.ownsDeutschlandTicket}
			selected={choices.chosen[leg.key] ?? null}
			selectedTrip={choices.chosenTrip[leg.key] ?? null}
			watched={leg.watchedDays.has(cell.isoDay)}
			offerWatch={cell.isoDay !== leg.namedDay}
			hideTitle
			{...(roundTrip ? { direction: leg.key } : {})}
			{...(notBefore ? { notBefore } : {})}
			{...(onFilters ? { onFilters } : {})}
			{...(sort ? { sort } : {})}
			{...(onSort ? { onSort } : {})}
			editDayLabel={leg.namedDay ? 'Datum \u00e4ndern' : 'Tag \u00e4ndern'}
			{...editDayOf(props)}
			onSelect={connection => choices.chooseConnection(leg.key, connection)}
			onSelectTrip={trip => choices.chooseTrip(leg.key, trip)}
			{...(notBefore ? { onAvailability: props.onAvailability } : {})}
			operators={props.operators}
			onWatchDay={isoDay => props.onWatchDay(leg.key, isoDay)}
		/>
	)
}

/** The Zug question for one leg: the day's trains, or why there are none. */
export const TrainStep = (props: TrainStepProps) => {
	const { leg, cell, providerFare } = props
	if (props.fixedDayUnavailable) {
		return (
			<FixedDayEmpty
				leg={leg}
				onEditSearch={props.onEditSearch}
				onWatch={fixedDayWatch(props.native, leg, props.onWatchDay)}
			/>
		)
	}
	if (isPickerReady(cell, providerFare)) {
		return <DayPicker {...props} cell={cell} />
	}
	return (
		<p className="muted">
			W&auml;hle zuerst einen Tag mit Preis. Dann siehst du die Verbindungen.
		</p>
	)
}
