import { OCCUPANCY_ATTRIBUTIVE, occupancyLevel } from '../lib/filters.js'
import type { TrackedJourney } from '../lib/journeys.js'

const occupancyCopy = (journey: TrackedJourney, leg: TrackedJourney['legs'][number]): string => {
	const firstClass = journey.booking?.travelClass === 'first'
		? true
		: journey.booking?.travelClass === 'second'
			? false
			: journey.options?.firstClass
	if (firstClass !== undefined) {
		const level = occupancyLevel(leg.occupancy ?? null, firstClass)
		return level > 0
			? `${firstClass ? '1.' : '2.'} Klasse \u00b7 ${OCCUPANCY_ATTRIBUTIVE[level]} Auslastung erwartet`
			: `${firstClass ? '1.' : '2.'} Klasse \u00b7 Auslastung nicht bekannt`
	}
	const first = occupancyLevel(leg.occupancy ?? null, true)
	const second = occupancyLevel(leg.occupancy ?? null, false)
	if (first === 0 && second === 0) return 'Auslastung nicht bekannt'
	return [
		first > 0 ? `1. Klasse \u00b7 ${OCCUPANCY_ATTRIBUTIVE[first]} Auslastung erwartet` : null,
		second > 0 ? `2. Klasse \u00b7 ${OCCUPANCY_ATTRIBUTIVE[second]} Auslastung erwartet` : null,
	].filter((value): value is string => value !== null).join(' \u00b7 ')
}

const reservationCopy = (journey: TrackedJourney): string | null => {
	/*
	 * The booking rows above name the coach and seat outright (5c, 2026-09
	 * design). Saying "a reservation exists" underneath repeats a weaker version
	 * of the same fact, so it only appears while the exact place is unknown.
	 */
	if (journey.legs.some(leg => leg.reservation?.coach || leg.reservation?.seats)) return null
	if (journey.booking?.seatReservation === true) {
		return 'Sitzplatzreservierung in der DB-Buchung vorhanden.'
	}
	if (journey.booking?.seatReservation === false) {
		return 'Keine Sitzplatzreservierung in der DB-Buchung.'
	}
	return 'Reservierung nicht bekannt.'
}

/** Expected occupancy per stored train and the attributable booking reservation state. */
export const JourneyTravelFacts = ({ journey }: { journey: TrackedJourney }) => {
	const reservation = reservationCopy(journey)
	return (
		<section className="journey-travel-facts" role="region" aria-label="Auslastung und Reservierung">
			<h4>Auslastung und Reservierung</h4>
			<ul>
				{journey.legs.map((leg, index) => (
					<li key={`${leg.departure}-${leg.line}-${index}`}>
						<strong>{leg.line}</strong>
						<span className="caption">{occupancyCopy(journey, leg)}</span>
					</li>
				))}
			</ul>
			{reservation && <p className="caption"><strong>Reservierung</strong> {'\u00b7'} {reservation}</p>}
		</section>
	)
}
