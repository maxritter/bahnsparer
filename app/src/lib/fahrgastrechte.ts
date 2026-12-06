// Passenger-rights (Fahrgastrechte) delay compensation for a single ticket.
//
// The rates are statutory, not ours: EU Regulation 2021/782, as stated by
// bahn.de itself (re-verified 2026-08-20 against DB's own FAQ, "Regelungen") -
//   - 25% of the fare paid for the single journey from 60 min late at the
//     destination,
//   - 50% from 120 min,
//   - and amounts under 4 EUR are not paid out (the Bagatellgrenze).
//
// This covers Einzelfahrkarten only. Season tickets and the Deutschlandticket
// are compensated with flat amounts, not a percentage (DB pays 1,50-15 EUR by
// ticket type and class, capped at 25% of the ticket's value), so this
// deliberately does not compute them - a wrong figure there would be worse than
// none. It is an informational estimate ("ohne Gewaehr"); the claim is filed
// with DB.
//
// ⛔ `farePaidEur` is the fare for ONE direction, which is why the editor asks
// for "Fahrpreis fuer diese Fahrt" and a tracked journey is one leg chain. DB's
// rule for a return ticket is explicit: "Wenn der Fahrpreis fuer die Hin- und
// Rueckfahrt gesamthaft ausgewiesen ist, wird die Entschaedigung auf der
// Grundlage des halben entrichteten Fahrpreises berechnet." So anything that
// ever fills this field automatically from a combined round-trip Gesamtpreis -
// which is exactly what `connectionShopLink` hands to bahn.de for a round trip -
// must halve it first, or the estimate is double what DB pays.

/** Compensation is not paid below this amount (statutory Bagatellgrenze). */
export const MIN_PAYOUT_EUR = 4
/** Delay, in minutes at the destination, from which 25% is due. */
export const DELAY_25_MIN = 60
/** Delay from which 50% is due. */
export const DELAY_50_MIN = 120

export interface Compensation {
	/** The statutory rate that applies: 0, 0.25, or 0.5. */
	rate: number
	/** The amount the rate yields, rounded to the cent, before the 4 EUR rule. */
	gross: number
	/** Estimated payable amount: `gross`, or 0 when it is under the 4 EUR floor. */
	payout: number
	/** A rate applied, but the estimate fell under the 4 EUR payout floor. */
	belowMinimum: boolean
}

/** The share of the fare refunded at this arrival delay. */
const compensationRate = (delayMinutes: number): number => {
	if (delayMinutes >= DELAY_50_MIN) {
		return 0.5
	}
	return delayMinutes >= DELAY_25_MIN ? 0.25 : 0
}

/**
 * Delay compensation for one single ticket (Einzelfahrkarte). `farePaidEur` is
 * the price of the single journey; `delayMinutes` is the arrival delay at the
 * destination. Invalid or negative fares are treated as zero.
 */
export const singleTicketCompensation = (farePaidEur: number, delayMinutes: number): Compensation => {
	const fare = Number.isFinite(farePaidEur) && farePaidEur > 0 ? farePaidEur : 0
	const rate = compensationRate(delayMinutes)
	const gross = Math.round(fare * rate * 100) / 100
	const payout = gross >= MIN_PAYOUT_EUR ? gross : 0
	return { rate, gross, payout, belowMinimum: rate > 0 && payout === 0 }
}
