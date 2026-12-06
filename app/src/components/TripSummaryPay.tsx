import { formatEuro } from '../lib/filters.js'
import { travellerSummary } from '../lib/labels.js'
import type { FareOptions } from '../lib/types.js'
import { AlertIcon } from './Icons.js'
import { bahnCardSummary } from './SearchForm.js'

export interface PayFacts {
	totalApproximate: boolean
	dticketUnchecked: boolean
	partial: boolean
	incompleteOperator: boolean
	mixedDeutschlandTicket: boolean
	totalCoveredByDeutschlandTicket: boolean
}

const classLabel = (mixedClasses: boolean, firstClass: boolean): string => {
	if (mixedClasses) {
		return '1. und 2. Klasse'
	}
	return firstClass ? '1. Klasse' : '2. Klasse'
}

const nightsLabel = (nights: number | null): string | null => {
	if (nights === null) {
		return null
	}
	if (nights === 0) {
		return 'am selben Tag zur\u00fcck'
	}
	return `${nights} ${nights === 1 ? 'Nacht' : 'N\u00e4chte'}`
}

/** Who travels, in which class - said once, under the total (2026-08 design). */
export const partySummary = ({ options, mixedClasses, bookedFirstClass, roundTrip, nights }: {
	options: FareOptions
	mixedClasses: boolean
	bookedFirstClass: boolean
	roundTrip: boolean
	nights: number | null
}): string => [
	travellerSummary(options.travellers.map(traveller => traveller.type)),
	bahnCardSummary(options.travellers),
	classLabel(mixedClasses, bookedFirstClass || options.firstClass),
	roundTrip ? nightsLabel(nights) : null,
	/*
	 * The bicycle is a search option, never a priced ticket: it tells DB to
	 * return connections that carry one, and DB then quotes the passengers.
	 * A traveller compared 48,99 EUR here with the 30 EUR he had paid for
	 * himself and his bike and rated the app one star (Play, 1.16.2). The
	 * caveat belongs on the line that makes the price claim.
	 */
	options.bikeCarriage ? 'ohne Fahrradkarte' : null,
].filter((part): part is string => part !== null).join(' \u00b7 ')

const totalLabel = (facts: PayFacts, roundTrip: boolean): string => {
	if (facts.dticketUnchecked) {
		return 'Preis ohne D-Ticket'
	}
	if (facts.totalCoveredByDeutschlandTicket) {
		return 'Preis mit D-Ticket'
	}
	if (facts.partial) {
		return 'Summe'
	}
	if (facts.totalApproximate) {
		return roundTrip ? 'Gesamt ca.' : 'Preis ca.'
	}
	return roundTrip ? 'Gesamt' : 'Preis'
}

export const TripTotal = ({ total, facts, roundTrip, party }: {
	total: number
	facts: PayFacts
	roundTrip: boolean
	party: string
}) => (
	<div className="trip-total" aria-live="polite">
		<span className="trip-total-copy">
			<strong>{totalLabel(facts, roundTrip)}</strong>
			<span className="caption">{party}</span>
		</span>
		<span className="trip-total-value num">{formatEuro(total)} {'\u20ac'}</span>
	</div>
)

const PAY_NOTES = [
	'totalApproximate', 'dticketUnchecked', 'partial', 'incompleteOperator', 'mixedDeutschlandTicket',
] as const

const anyPayNote = (facts: PayFacts): boolean => PAY_NOTES.some(note => facts[note])

export const PayNotes = ({ facts }: { facts: PayFacts }) => {
	if (!anyPayNote(facts)) {
		return null
	}
	return (
		<div className="trip-pay-notes">
			{facts.totalApproximate && (
				<p className="caption">
					Euro-N&auml;herung zum EZB-Kurs; Karten- und Fremdw&auml;hrungsgeb&uuml;hren nicht enthalten.
				</p>
			)}

			{facts.dticketUnchecked && (
				<p className="caption">
					D-Tickets werden je Person gepr&uuml;ft; bis dahin Preis ohne D-Ticket.
				</p>
			)}

			{facts.partial && (
				<p className="notice is-warn">
					<AlertIcon />
					DB verkauft nur einen Teil der Strecke. Diese Summe ist nicht der
					Gesamtpreis der Reise.
				</p>
			)}

			{facts.incompleteOperator && (
				<p className="notice is-warn">
					<AlertIcon /> Noch kein Gesamtpreis. Bahnverbindungen ab der tats&auml;chlichen
					{' '}Abfahrt und Ankunft pr&uuml;fen.
				</p>
			)}

			{facts.mixedDeutschlandTicket && (
				<p className="notice is-warn">
					<AlertIcon /> bahn.de merkt das D-Ticket nur f&uuml;r die ganze Gruppe vor;
					{' '}andere Reisende getrennt buchen.
				</p>
			)}
		</div>
	)
}
