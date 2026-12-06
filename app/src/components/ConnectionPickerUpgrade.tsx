import type { ReactNode } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { FareOffer } from '../lib/types.js'
import { CHECKING_LABEL, CHOOSE_LABEL, CHOSEN_LABEL, FIRST_CLASS_MARK } from './ConnectionPickerRows.js'

const NOT_CONFIRMED_LABEL = 'Nicht best\u00e4tigt'

/**
 * What a first-class fare that is only a supplement actually costs the
 * traveller, said the same way wherever it is said.
 *
 * Regional tariffs sell first class as an UPGRADE to a second-class fare, and
 * `tagesbestpreis` marks it in no way at all - verified again against
 * int.bahn.de on 2026-08-20, where Bochum Hbf -> Muenster(Westf)Hbf answered
 * 12,90 EUR in first class with `{abPreis, klasse: KLASSE_1, teilpreis: false}`,
 * byte for byte the shape a genuine 37,99 EUR first-class ICE fare arrives in.
 * So the row cannot be read off the day's response; only the fare ladder says
 * it (`bahnsparer-db-api.md`).
 */
export const UPGRADE_NOTE = (
	<>Ein Ticket der 2. Klasse ist zus&auml;tzlich n&ouml;tig.</>
)

/** The fare ladder has not (yet) said whether the price is the whole ticket. */
export const unverifiedFareNote = (checking: boolean): ReactNode => (checking
	? <>Die Tarifdetails werden gepr&uuml;ft.</>
	: <>DB konnte nicht best&auml;tigen, dass der angezeigte Betrag der Gesamtpreis ist.</>)

const missingBaseNote = (baseLoading: boolean): React.JSX.Element => (baseLoading
	? <>Der Gesamtpreis wird gepr&uuml;ft.</>
	: <>Der Gesamtpreis konnte nicht ermittelt werden. {UPGRADE_NOTE}</>)

/** What an upgrade-only fare costs on top of the ticket it needs. */
export const upgradeTotalNote = ({ upgradePrice, usesDeutschlandTicket, basePrice, baseLoading }: {
	upgradePrice: number
	usesDeutschlandTicket: boolean
	basePrice: number | null
	baseLoading: boolean
}): ReactNode => {
	if (usesDeutschlandTicket) {
		return <>D-Ticket + <span className="num">{formatEuro(upgradePrice)} {'\u20ac'}</span> Aufpreis.</>
	}
	if (basePrice === null) {
		return missingBaseNote(baseLoading)
	}
	return <><span className="num">{formatEuro(basePrice)} {'\u20ac'}</span> Ticket der 2. Klasse
		{' + '}<span className="num">{formatEuro(upgradePrice)} {'\u20ac'}</span> Aufpreis.</>
}

/** The chip over a row whose fare is still being checked or was never confirmed. */
export const unverifiedFareEyebrow = (checking: boolean): string => (checking ? CHECKING_LABEL : NOT_CONFIRMED_LABEL)

/** The chip over an upgrade-only fare: what the shown amount buys. */
export const upgradeEyebrow = (usesDeutschlandTicket: boolean, basePrice: number | null, baseLoading: boolean): string => {
	if (usesDeutschlandTicket) {
		return 'Aufpreis zum D-Ticket'
	}
	if (basePrice !== null) {
		return '1. Klasse gesamt'
	}
	return baseLoading ? CHECKING_LABEL : 'Nur Aufpreis'
}

/** What a DB row's own fare ladder says about its price. */
export interface RowFare {
	/** True for an upgrade-only fare, false for a whole ticket, null while unknown. */
	verification: boolean | null
	upgradeOffer: FareOffer | null
	usesDeutschlandTicket: boolean
	basePrice: number | null
	baseLoading: boolean
	fareChecking: boolean
}

/** Whether the row's price is what the traveller pays in total. */
export const isTotalKnown = (fare: RowFare): boolean =>
	fare.verification === false ||
	(fare.verification === true && (fare.usesDeutschlandTicket || fare.basePrice !== null))

/** The fare's own note, or the row's standing in the list when the fare needs none. */
export const fareNote = (fare: RowFare, fallback: ReactNode): ReactNode => {
	if (fare.verification === null) {
		return unverifiedFareNote(fare.fareChecking)
	}
	if (!fare.upgradeOffer) {
		return fallback
	}
	return upgradeTotalNote({
		upgradePrice: fare.upgradeOffer.price,
		usesDeutschlandTicket: fare.usesDeutschlandTicket,
		basePrice: fare.basePrice,
		baseLoading: fare.baseLoading,
	})
}

/**
 * Above the row, because the note that explains it sits under the anchors -
 * a whole screen below the price it qualifies. The chip is what a traveller
 * scanning twelve identical fares actually sees.
 */
export const upgradeRowProps = (fare: RowFare, totalKnown: boolean): { className?: string, eyebrow?: ReactNode } => {
	if (fare.verification === false) {
		return {}
	}
	const label = fare.verification === null
		? unverifiedFareEyebrow(fare.fareChecking)
		: upgradeEyebrow(fare.usesDeutschlandTicket, fare.basePrice, false)
	return {
		className: totalKnown ? undefined : 'is-upgrade-only',
		eyebrow: <span className={FIRST_CLASS_MARK}>{label}</span>,
	}
}

export const rowActionLabel = ({ selected, pricePending, choosable, totalChecking }: {
	selected: boolean
	pricePending: boolean
	choosable: boolean
	totalChecking: boolean
}): string => {
	if (selected) {
		return CHOSEN_LABEL
	}
	if (pricePending) {
		return CHECKING_LABEL
	}
	if (choosable) {
		return CHOOSE_LABEL
	}
	return totalChecking ? CHECKING_LABEL : 'Gesamtpreis pr\u00fcfen'
}
