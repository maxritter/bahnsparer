// The words of a fare notification. Split out of watch-check.ts, which
// re-exports `formatAlertTitle` and `formatAlertBody`.

import { formatClock, OCCUPANCY_ATTRIBUTIVE } from './filters.js'
import type { FareAlert } from './watch-check-alert.js'

// Formatted by hand: the Background Runner's JS engine has no Intl, and this
// module is loaded there. Building an Intl.DateTimeFormat at module level threw
// "'Intl' is not defined" and took the entire runner down with it.
const WEEKDAYS_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const MONTHS_DE = ['Jan.', 'Feb.', 'M\u00e4rz', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.']

const RETURNED_LOW = 'returned-low'
const ABOVE_PRIOR_LOW = 'above-prior-low'

const formatDay = (isoDay: string): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	return `${WEEKDAYS_DE[date.getUTCDay()]}, ${date.getUTCDate()}. ${MONTHS_DE[date.getUTCMonth()]}`
}

const formatEuro = (value: number): string => `${value.toFixed(2).replace('.', ',')} \u20ac`
const formatNative = (value: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(value.amount)
		? String(value.amount)
		: value.amount.toFixed(2).replace('.', ',')
	return `${amount} ${value.currency}`
}

type GuidanceKind = NonNullable<FareAlert['guidance']>['kind']

const DROP_LEADS: Record<GuidanceKind, string> = {
	[RETURNED_LOW]: 'Wieder am Tiefstpreis',
	[ABOVE_PRIOR_LOW]: 'Preis gefallen',
}

const riseTitle = (alert: FareAlert): string => {
	const previous = alert.previousPrice ?? 0
	const rise = previous > 0
		? ` (+${Math.round((alert.price / previous - 1) * 100)} %)`
		: ''
	return `Preis steigt: ${formatEuro(alert.price)}${rise}`
}

const operatorTitle = (alert: FareAlert, operatorPrice: number): string => {
	const who = alert.operatorName ?? 'Anderer Anbieter'
	const price = alert.operatorOriginalPrice
		? `${formatNative(alert.operatorOriginalPrice)} (ca. ${formatEuro(operatorPrice)})`
		: formatEuro(operatorPrice)
	return `${price} bei ${who}`
}

/**
 * The title is the news, the body the facts (PN1, 2026-08 design).
 *
 * A rise leads with what happened and how far, because a price-first title is
 * the shape of good news and reads as one until the body is opened. A drop
 * says what kind of drop it is: a fare that came back is not a new low, and a
 * fall that stays above the earlier low is not one either. The route moves to
 * the body, where a collapsed notification still shows it after the price.
 */
export const formatAlertTitle = (alert: FareAlert): string => {
	if (alert.reason === 'rise') {
		return riseTitle(alert)
	}
	// The competing fare leads, because it IS the news - the DB price is what
	// the traveller already knew. The operator is named rather than assumed:
	// Flix sells partner-brand trains alongside FlixTrain, so "FlixTrain" here
	// would be wrong about half the time.
	if (typeof alert.operatorPrice === 'number') {
		return operatorTitle(alert, alert.operatorPrice)
	}
	const lead = alert.guidance ? DROP_LEADS[alert.guidance.kind] : 'Neuer Tiefstpreis'
	return `${lead}: ${formatEuro(alert.price)}`
}

/**
 * The one circumstance that changes the decision, or nothing at all.
 *
 * ONE clause, never two: both platforms truncate a collapsed notification, and
 * the price has to survive that cut - so context is appended, never prepended.
 * A reported disruption outranks an occupancy figure, because it is the only
 * one of the two that can make the journey not happen.
 *
 * Past tense for the occupancy, deliberately. `DEFAULT_DAYS_PER_RUN` and
 * Android's 15-minute floor mean this message can be hours old, so it reports
 * what DB expected when the price was found rather than claiming a train is
 * empty right now.
 *
 * It labels, it does not suppress: the cheap disrupted day is still announced,
 * because whether the fare is worth a diversion is the traveller's decision.
 */
const contextOf = (alert: FareAlert): string => {
	if (alert.disrupted) {
		return ' DB meldet eine St\u00f6rung.'
	}
	// A number or nothing. 0 is DB's own "no forecast" and `undefined` is an
	// alert stored before this field existed - both say nothing rather than
	// printing a level that was never measured.
	const level = alert.occupancy
	if (typeof level !== 'number' || level < 1 || level >= OCCUPANCY_ATTRIBUTIVE.length) {
		return ''
	}
	return ` DB erwartete ${OCCUPANCY_ATTRIBUTIVE[level]} Auslastung.`
}

/** "0,01 EUR unter deinem Limit." - or "genau dein Limit.", never a zero distance. */
const limitClause = (price: number, threshold: number): string | null => {
	const under = Math.round((threshold - price) * 100) / 100
	if (under > 0) {
		return `${formatEuro(under)} unter deinem Limit.`
	}
	if (under === 0) {
		return 'genau dein Limit.'
	}
	return null
}

const previousClause = (previousPrice: number): string => ` \u00b7 vorher ${formatEuro(previousPrice)}`

const riseBody = (alert: FareAlert, where: string): string => {
	const before = alert.previousPrice === null ? '' : previousClause(alert.previousPrice)
	return `${where}${before}.${contextOf(alert)}`
}

const operatorBody = (alert: FareAlert, where: string, operatorPrice: number): string => {
	// Both figures, because the saving is the whole message and a single
	// number cannot carry it. No occupancy or disruption clause: those
	// describe the DB connection, and this alert is about a different train.
	const approximate = alert.operatorApproximation ? 'ca. ' : ''
	const saved = `${approximate}${formatEuro(alert.price - operatorPrice)}`
	return `${where} \u00b7 ${saved} g\u00fcnstiger als die ${formatEuro(alert.price)} bei der DB.`
}

/** Why a drop matters: the history hint, the limit, or plainly that it fell. */
const dropReason = (alert: FareAlert, guidance: FareAlert['guidance'], dropped: boolean): string | null => {
	if (guidance?.kind === RETURNED_LOW) {
		return 'Wieder beim beobachteten Tiefstpreis; keine Prognose.'
	}
	if (guidance?.kind === ABOVE_PRIOR_LOW) {
		return `${formatEuro(guidance.difference)} \u00fcber fr\u00fcherem Tiefstpreis; keine Prognose.`
	}
	const limit = alert.reason === 'threshold' && alert.threshold !== null
		? limitClause(alert.price, alert.threshold)
		: null
	return limit ?? (dropped ? null : 'Preis gefallen.')
}

const dropBody = (alert: FareAlert, where: string): string => {
	const previous = alert.previousPrice
	const dropped = previous !== null && previous > alert.price
	const before = dropped ? previousClause(previous) : ''
	// A disruption can make the cheap journey not happen, so it outranks the
	// history hint in the one-clause notification body.
	const guidance = alert.disrupted ? null : alert.guidance
	const why = dropReason(alert, guidance, dropped)
	const reasonClause = why ? ' \u00b7 ' + why : '.'
	return `${where}${before}${reasonClause}${guidance ? '' : contextOf(alert)}`
}

export const formatAlertBody = (alert: FareAlert): string => {
	// The departure, so it is clear which train the price belongs to. A watch
	// with a time window narrows the day to a couple of intervals, and without
	// the clock the alert cannot say whether it landed inside the window.
	const at = alert.departure ? `, ${formatClock(alert.departure)}` : ''
	const where = `${alert.route}, ${formatDay(alert.isoDay)}${at}`

	if (alert.reason === 'rise') {
		return riseBody(alert, where)
	}
	if (alert.reason === 'operator' && typeof alert.operatorPrice === 'number') {
		return operatorBody(alert, where, alert.operatorPrice)
	}
	return dropBody(alert, where)
}
