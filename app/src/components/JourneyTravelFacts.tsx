import { OCCUPANCY_ATTRIBUTIVE, occupancyLevel } from '../lib/filters.js'
import type { TrackedJourney } from '../lib/journeys.js'

type Leg = TrackedJourney['legs'][number]

/** The booked class decides; a search option is the fallback when no booking names one. */
const bookedFirstClass = (journey: TrackedJourney): boolean | undefined => {
	const travelClass = journey.booking?.travelClass
	if (travelClass === 'first') {
		return true
	}
	if (travelClass === 'second') {
		return false
	}
	return journey.options?.firstClass
}

const classLabel = (firstClass: boolean): string => (firstClass ? '1.' : '2.')

const expectedOccupancyCopy = (firstClass: boolean, level: number): string =>
	`${classLabel(firstClass)} Klasse \u00b7 ${OCCUPANCY_ATTRIBUTIVE[level]} Auslastung erwartet`

const singleClassOccupancyCopy = (leg: Leg, firstClass: boolean): string => {
	const level = occupancyLevel(leg.occupancy ?? null, firstClass)
	return level > 0
		? expectedOccupancyCopy(firstClass, level)
		: `${classLabel(firstClass)} Klasse \u00b7 Auslastung nicht bekannt`
}

const bothClassesOccupancyCopy = (leg: Leg): string => {
	const first = occupancyLevel(leg.occupancy ?? null, true)
	const second = occupancyLevel(leg.occupancy ?? null, false)
	if (first === 0 && second === 0) {
		return 'Auslastung nicht bekannt'
	}
	return [
		first > 0 ? expectedOccupancyCopy(true, first) : null,
		second > 0 ? expectedOccupancyCopy(false, second) : null,
	].filter((value): value is string => value !== null).join(' \u00b7 ')
}

const occupancyCopy = (journey: TrackedJourney, leg: Leg): string => {
	const firstClass = bookedFirstClass(journey)
	return firstClass === undefined ? bothClassesOccupancyCopy(leg) : singleClassOccupancyCopy(leg, firstClass)
}

const reservationCopy = (journey: TrackedJourney): string | null => {
	/*
	 * The booking rows above name the coach and seat outright (5c, 2026-09
	 * design). Saying "a reservation exists" underneath repeats a weaker version
	 * of the same fact, so it only appears while the exact place is unknown.
	 */
	if (journey.legs.some(leg => leg.reservation?.coach || leg.reservation?.seats)) {
		return null
	}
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
		<section className="journey-travel-facts" aria-label="Auslastung und Reservierung">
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
