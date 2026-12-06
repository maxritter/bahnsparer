import type { ReactNode } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection } from '../lib/types.js'
import { SAME_PRICE_TOLERANCE } from './ConnectionPickerFares.js'
import { CHECKING_LABEL, CHOOSE_LABEL, CHOSEN_LABEL, FIRST_CLASS_MARK } from './ConnectionPickerRows.js'
import { unverifiedFareEyebrow, unverifiedFareNote, upgradeEyebrow, upgradeTotalNote } from './ConnectionPickerUpgrade.js'
import { ConnectionRow } from './ConnectionRow.js'

/**
 * What the DB fare cannot see on a Deutschlandticket-covered day.
 *
 * Measured by a tester on the VVS (Bondorf -> Stuttgart Hbf, 2026-08-20): DB
 * quoted 33,99 EUR for first class while the Verbund sells a first-class
 * supplement to the Deutschlandticket for 5,30 EUR. The app cannot price any
 * Verbund tariff, so the row names the gap instead of staying silent - and
 * makes no promise, because the supplement, its zones and its price are the
 * Verbund's alone.
 */
const VERBUND_NOTE = (
	<>Verkehrsverb&uuml;nde k&ouml;nnen g&uuml;nstigere Aufpreise zum D-Ticket anbieten;
	diese kennt die App nicht.</>
)

export type ComparisonReference = 'same-train' | 'selection' | 'cheapest'

/** What the second-class price is, as the subject of a sentence. */
const COMPARED_SUBJECT: Record<ComparisonReference, string> = {
	'same-train': 'dieser Zug in der 2. Klasse',
	selection: 'deine Auswahl',
	cheapest: 'die g\u00fcnstigste Verbindung in der 2. Klasse',
}

/** The same, after "gegenueber". */
const COMPARED_OBJECT: Record<Exclude<ComparisonReference, 'cheapest'>, string> = {
	'same-train': 'diesem Zug in der 2. Klasse',
	selection: 'deiner Auswahl',
}

const firstClassDifferenceNote = (difference: number, reference: ComparisonReference): string => {
	const subject = COMPARED_SUBJECT[reference]
	if (Math.abs(difference) < SAME_PRICE_TOLERANCE) {
		return `Gleicher Preis wie ${subject}.`
	}
	if (difference < 0) {
		return `${formatEuro(Math.abs(difference))} \u20ac g\u00fcnstiger als ${subject}.`
	}
	return reference === 'cheapest'
		? `${formatEuro(difference)} \u20ac mehr als ${subject}.`
		: `+${formatEuro(difference)} \u20ac gegen\u00fcber ${COMPARED_OBJECT[reference]}.`
}

interface FirstClassFareState {
	/**
	 * DB sells this fare only as a supplement to a second-class ticket.
	 *
	 * Null while the fare ladder that answers it is still loading, or when it
	 * could not be loaded - in which case the price comparison is withheld rather
	 * than guessed at.
	 */
	upgradeOnly: boolean | null
	/** The supplement itself, before a required base fare is added. */
	upgradePrice: number | null
	/** Required second-class ticket, or null when unavailable/not needed. */
	basePrice: number | null
	baseLoading: boolean
	usesDeutschlandTicket: boolean
	checking: boolean
}

/**
 * An upgrade is not a ticket, so it has nothing to compare with: the traveller
 * pays this ON TOP of a second-class fare. Saying "5,09 EUR guenstiger" beside
 * it is the wrong number by the whole second-class ticket.
 */
const firstClassUpgradeNote = (fare: FirstClassFareState): ReactNode => {
	if (fare.upgradeOnly === null) {
		return unverifiedFareNote(fare.checking)
	}
	if (fare.upgradeOnly === false || fare.upgradePrice === null) {
		return null
	}
	return upgradeTotalNote({ ...fare, upgradePrice: fare.upgradePrice })
}

const firstClassBaseNote = (fare: FirstClassFareState, comparison: string | null): ReactNode => (fare.upgradeOnly === false
	? <>{comparison}{comparison && ' Kompletter Fahrpreis, kein Aufpreis.'}</>
	: firstClassUpgradeNote(fare))

const firstClassEyebrow = (fare: FirstClassFareState, totalChecking: boolean, sameTrain: boolean): string => {
	if (fare.upgradeOnly === null) {
		return unverifiedFareEyebrow(totalChecking)
	}
	if (fare.upgradeOnly) {
		return upgradeEyebrow(fare.usesDeutschlandTicket, fare.basePrice, fare.baseLoading)
	}
	return sameTrain ? 'Gleicher Zug \u00b7 1. Klasse' : 'G\u00fcnstigste 1.-Klasse-Verbindung'
}

const firstClassActionLabel = (selected: boolean, totalKnown: boolean, totalChecking: boolean): string => {
	if (selected) {
		return CHOSEN_LABEL
	}
	if (totalKnown) {
		return CHOOSE_LABEL
	}
	return totalChecking ? CHECKING_LABEL : 'Erneut pr\u00fcfen'
}

const isUpgradeTotalKnown = (fare: FirstClassFareState): boolean =>
	fare.upgradeOnly === false ||
	(fare.upgradeOnly === true && (fare.usesDeutschlandTicket || fare.basePrice !== null))

/**
 * The one extra connection the optional first-class request contributes.
 *
 * Choosing it takes THIS connection into the trip - it does not re-run the
 * search in first class. A re-run spent a whole second calendar (14 requests one
 * way, 28 for a round trip) to answer a question the traveller had already had
 * answered for the day in front of them, and threw away the second-class prices
 * they were comparing against.
 */
export const FirstClassComparisonRow = ({
	connection, secondClassPrice, reference, upgradeOnly, upgradePrice, basePrice, baseLoading,
	usesDeutschlandTicket, replacesUpgrade, replacesUnknownUpgrade, outsideDeutschlandTicketFilter, verbundHint,
	expanded, selected, checking, delays, score,
	onToggle, onSelect, onRetry,
}: FirstClassFareState & {
	connection: Connection
	secondClassPrice: number | null
	/**
	 * What `secondClassPrice` is: the same physical train in second class, the
	 * train the traveller chose, or the day's cheapest second-class fare.
	 */
	reference: ComparisonReference
	replacesUpgrade: boolean
	replacesUnknownUpgrade: boolean
	outsideDeutschlandTicketFilter: boolean
	/**
	 * The day is Deutschlandticket-covered, so a Verkehrsverbund may sell a
	 * first-class supplement DB's fare cannot see (VERBUND_NOTE above).
	 */
	verbundHint: boolean
	expanded: boolean
	selected: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
	onRetry: () => void
}) => {
	const fare: FirstClassFareState = { upgradeOnly, upgradePrice, basePrice, baseLoading, usesDeutschlandTicket, checking }
	const comparison = secondClassPrice === null || connection.price === null
		? null
		: firstClassDifferenceNote(connection.price - secondClassPrice, reference)
	const upgradeTotalKnown = isUpgradeTotalKnown(fare)
	const totalChecking = checking || baseLoading
	const base = firstClassBaseNote(fare, comparison)
	// The search carries no comparison switch of its own any more (2026-08
	// redesign), so the row itself says where the setting lives - and that
	// choosing it takes this one connection rather than re-running the search.
	const note: ReactNode = (
		<>
			{base}
			{base !== null && ' '}
			{replacesUpgrade && <>Vollst&auml;ndiges Ticket; g&uuml;nstiger als Aufpreis plus Basisticket. </>}
			{replacesUnknownUpgrade && <>Vollst&auml;ndiges Ticket; der Gesamtpreis des Aufpreises ist unbekannt. </>}
			{outsideDeutschlandTicketFilter && <>Au&szlig;erhalb des D-Ticket-Filters. </>}
			{verbundHint && <>{VERBUND_NOTE}{' '}</>}
			{upgradeOnly !== null && <>
				Die Auswahl gilt nur f&uuml;r diese Verbindung. Den Vergleich &auml;nderst du im Profil.
			</>}
		</>
	)

	return (
		<ConnectionRow
			connection={connection}
			expanded={expanded}
			selected={selected}
			firstClass
			showClass
			className={`is-first-class-comparison${upgradeTotalKnown ? '' : ' is-upgrade-only'}`}
			eyebrow={(
				<span className={FIRST_CLASS_MARK}>
					{firstClassEyebrow(fare, totalChecking, reference === 'same-train')}
				</span>
			)}
			delays={delays}
			score={score}
			note={note}
			action={(
				<button
					type="button"
					className="chip-button"
					aria-pressed={selected}
					disabled={!upgradeTotalKnown && totalChecking}
					onClick={upgradeTotalKnown ? onSelect : onRetry}
				>
					{firstClassActionLabel(selected, upgradeTotalKnown, totalChecking)}
				</button>
			)}
			onToggle={onToggle}
		/>
	)
}
