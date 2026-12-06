import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { Connection } from '../lib/types.js'
import type { StationAlternative } from './ConnectionPickerAlternatives.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { DbConnectionRow, type DbRowContext } from './ConnectionPickerDbRow.js'
import type { Row } from './ConnectionPickerList.js'
import { tripKey } from './ConnectionPickerMatching.js'
import { DeutschlandTicketAlternativeRow, OperatorRow, StationComparisonRow } from './ConnectionPickerRows.js'
import { toggledKey } from './ConnectionPickerView.js'
import { InfoIcon } from './Icons.js'

/** What the list says when nothing is left to show. */
const EmptyList = ({ waiting, notBefore }: { waiting: boolean, notBefore: string | undefined }) => {
	if (waiting) {
		return null
	}
	if (notBefore) {
		return (
			<p className="notice is-warn"><InfoIcon />
				Keine passende Verbindung nach der Ankunft der Hinfahrt. Anderen Tag w&auml;hlen.
			</p>
		)
	}
	return <p className="muted">Keine Verbindung passt zu den Filtern.</p>
}

/** The rows above and below the day's own list: the paid alternative and the second station. */
interface ComparisonRows {
	paid: { best: Connection | null, key: string }
	station: StationAlternative
	firstClass: boolean
	anyDeutschlandTicket: boolean
	namedPrice: number | null
	openKey: string | null
	setOpenKey: Dispatch<SetStateAction<string | null>>
	selected: Connection | null
	selectedKey: string | null
}

/** The paid alternative of a D-Ticket-only day, as its own row above the list. */
const PaidAlternative = ({ rows, context }: { rows: ComparisonRows, context: DbRowContext }) => {
	const { best, key } = rows.paid
	if (!best) {
		return null
	}
	return (
		<DeutschlandTicketAlternativeRow
			connection={best}
			expanded={rows.openKey === key}
			selected={rows.selectedKey === connectionKey(best)}
			delays={context.delays}
			score={context.scoreOf(best)}
			onToggle={() => rows.setOpenKey(current => toggledKey(current, key))}
			onSelect={() => context.onSelect(best)}
		/>
	)
}

/*
 * After the day's own connections, for the same reason the
 * second-station row answers a question the traveller did not ask
 * the list. They searched one station,
 * and a row for a DIFFERENT town opening the day pushed that
 * station's own cheapest train below the fold.
 */
const SecondStation = ({ rows, context }: { rows: ComparisonRows, context: DbRowContext }) => {
	const { best, stop, key } = rows.station
	const listedAsSelection = best !== null && rows.selected?.endpoints !== undefined &&
		rows.selectedKey === connectionKey(best)
	if (!best || !stop || listedAsSelection) {
		return null
	}
	return (
		<StationComparisonRow
			connection={best}
			stop={stop}
			namedStop={rows.station.namedStop}
			arrival={rows.station.isArrival}
			firstClass={rows.firstClass}
			deutschlandTicketUnchecked={rows.anyDeutschlandTicket && best.deutschlandTicketCovered !== true}
			expanded={rows.openKey === key}
			selected={rows.selectedKey === connectionKey(best)}
			delays={context.delays}
			score={context.scoreOf(best)}
			namedPrice={rows.namedPrice}
			onToggle={() => rows.setOpenKey(current => toggledKey(current, key))}
			onSelect={() => context.onSelect(best)}
		/>
	)
}

/** The DB and operator rows, the comparison rows around them, or why there are none. */
export const PickerConnections = ({
	hasConnections, waiting, notBefore, rows, comparisonFirst, merged, rowContext, operators, dbCheapest,
	selectedTripKey, onSelectTrip,
}: {
	hasConnections: boolean
	waiting: boolean
	notBefore: string | undefined
	rows: ComparisonRows
	/** The comparison row opens the list when no row is its reference. */
	comparisonFirst: boolean
	merged: Row[]
	rowContext: DbRowContext
	operators: OperatorProvider[]
	dbCheapest: number | null
	selectedTripKey: string | null
	onSelectTrip: (trip: OperatorTrip | null) => void
}) => {
	if (!hasConnections) {
		return <EmptyList waiting={waiting} notBefore={notBefore} />
	}
	return (
		<ul className="connections">
			<PaidAlternative rows={rows} context={rowContext} />
			{comparisonFirst && rowContext.comparisonRow}
			{merged.map(item => item.kind === 'operator' ? (
				<OperatorRow
					key={tripKey(item.trip)}
					trip={item.trip}
					providerName={operators.find(provider => provider.id === item.trip.providerId)?.name
						?? item.trip.operator}
					dbCheapest={dbCheapest}
					selected={tripKey(item.trip) === selectedTripKey}
					onSelect={() => onSelectTrip(tripKey(item.trip) === selectedTripKey ? null : item.trip)}
				/>
			) : <DbConnectionRow key={connectionKey(item.connection)} item={item} context={rowContext} />)}
			<SecondStation rows={rows} context={rowContext} />
		</ul>
	)
}

/** "nach X" or "ab X" on every row while the second station is compared. */
export const stationTrainNote = (station: StationAlternative): ReactNode => (station.stop
	? <>{station.isArrival ? 'nach' : 'ab'} {station.namedStop.name}</>
	: null)

