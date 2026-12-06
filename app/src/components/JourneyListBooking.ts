import { todayInBerlin } from '../lib/calendar.js'
import { formatClock } from '../lib/filters.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { BAHNCARD_LABELS, shortDate, travellerSummary } from '../lib/labels.js'

/** "Di, 1. Sep. 00:00", the Berlin reading of a stored instant. */
const stamp = (iso: string): string => `${shortDate(todayInBerlin(new Date(iso)))} ${formatClock(iso)}`

/**
 * How long the ticket is valid. DB sends both ends together, but a half answer
 * is still worth reading once a delay has lifted the Zugbindung.
 */
const validityLabel = (from?: string, until?: string): string | null => {
	if (from && until) {
		return `${stamp(from)} bis ${stamp(until)}`
	}
	if (from) {
		return `ab ${stamp(from)}`
	}
	if (until) {
		return `bis ${stamp(until)}`
	}
	return null
}

/*
 * DB's own seat wording, unchanged. `plaetzeBeschreibung` already reads as a
 * place ("51", "Sitzplatz 51, Fenster"), so prefixing "Platz" risks saying it
 * twice - and the ride view shows the same value, which must not read
 * differently one screen away.
 */
const seatLabel = (reservation: { coach: string | null, seats: string | null }): string | null => {
	const parts = [
		reservation.coach ? `Wagen ${reservation.coach}` : null,
		reservation.seats,
	].filter((one): one is string => one !== null && one !== '')
	return parts.length > 0 ? parts.join(' \u00b7 ') : null
}

export interface BookingDetailRow {
	label: string
	value: string
	numeric?: boolean
}

const seatRows = (journey: TrackedJourney): BookingDetailRow[] => {
	const seats = journey.legs
		.map(leg => ({ line: leg.line, seat: leg.reservation ? seatLabel(leg.reservation) : null }))
		.filter((one): one is { line: string, seat: string } => one.seat !== null)
	return seats.map(one => ({ label: seats.length > 1 ? `Platz ${one.line}` : 'Dein Platz', value: one.seat }))
}

/**
 * The rest of what a paid DB order carries (5c, 2026-09 design): validity,
 * direction, the reserved seat, wheelchair spaces and the order number the DB
 * claim form asks for first. A row the DB did not answer is left out entirely -
 * unknown stays unknown rather than reading as "none".
 */
export const bookingDetailRows = (journey: TrackedJourney): BookingDetailRow[] => {
	const booking = journey.booking
	const rows: BookingDetailRow[] = []
	const validity = validityLabel(booking?.validFrom, booking?.validUntil)
	if (validity) {
		rows.push({ label: 'Ticket g\u00fcltig', value: validity })
	}
	if (booking?.direction) {
		rows.push({ label: 'Richtung', value: booking.direction === 'return' ? 'R\u00fcckfahrt' : 'Hinfahrt' })
	}
	rows.push(...seatRows(journey))
	if (booking?.wheelchairSpaces) {
		rows.push({ label: 'Rollstuhlpl\u00e4tze', value: String(booking.wheelchairSpaces), numeric: true })
	}
	if (booking?.orderNumber) {
		rows.push({ label: 'Auftragsnummer', value: booking.orderNumber, numeric: true })
	}
	return rows
}

const classLabel = (firstClass: boolean): string => (firstClass ? '1. Klasse' : '2. Klasse')

const travellerCountLabel = (count: number): string => (count === 1 ? '1 reisende Person' : `${count} Reisende`)

/** What the DB booking itself says about offer, class and travellers. */
const bookedFacts = (journey: TrackedJourney): string[] => {
	const booking = journey.booking
	const facts: string[] = []
	if (booking?.offerName) {
		facts.push(booking.offerName)
	}
	if (booking?.travelClass) {
		facts.push(classLabel(booking.travelClass === 'first'))
	}
	if (booking?.travellerCount) {
		facts.push(travellerCountLabel(booking.travellerCount))
	}
	return facts
}

/** Class, travellers and BahnCards from the search options the journey was saved with. */
const searchOptionFacts = (options: NonNullable<TrackedJourney['options']>): string[] => {
	const cards = options.travellers
		.map(one => (one.bahncard ? BAHNCARD_LABELS[one.bahncard] : null))
		.filter((value): value is string => value !== null)
	return [
		classLabel(options.firstClass),
		travellerSummary(options.travellers.map(one => one.type)),
		...new Set(cards),
	]
}

/**
 * Offer, class and travellers: the booking's own answer first, otherwise the
 * search options the journey was saved with.
 */
export const bookingFacts = (journey: TrackedJourney): string[] => {
	const facts = bookedFacts(journey)
	if (facts.length > 0 || !journey.options) {
		return facts
	}
	return searchOptionFacts(journey.options)
}
