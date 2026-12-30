import { OCCUPANCY_LABELS, occupancyLevel } from '../lib/filters.js'
import { productShort } from '../lib/labels.js'
import type { Leg } from '../lib/types.js'

const isSprinterAmenity = (amenity: string): boolean => amenity === 'Sprinter' || amenity === 'ICE Sprinter'

/**
 * The priced class only where a leg's class says something the day head
 * does not: first class, or a train that has none (2026-08 design).
 */
const legClassTag = (leg: Leg, firstClass: boolean): string | null => {
	if (leg.product === 'WALK') {
		return null
	}
	if (leg.firstClassUnavailable) {
		return 'Zug nur 2. Klasse'
	}
	return firstClass ? 'Preis 1. Klasse' : null
}

const legClassTagName = (leg: Leg, firstClass: boolean): string => {
	let className = 'travel-class-tag leg-class-tag'
	if (firstClass && !leg.firstClassUnavailable) {
		className += ' is-first'
	}
	if (leg.firstClassUnavailable) {
		className += ' is-unavailable'
	}
	return className
}

/**
 * The product only where the line does not already say it: "RE 4711"
 * needs no "RE", a "STB U6" tram does say "Tram".
 */
const legProductChip = (leg: Leg): string | null => {
	if (leg.product === 'WALK' || !leg.product || leg.line.startsWith(productShort(leg.product))) {
		return null
	}
	return productShort(leg.product)
}

/**
 * The train's facts as a row of chips under its name (2026-09-05
 * audit, 6b) instead of one long sentence: type, occupancy of THIS
 * train, what is on board, who runs it, the priced class.
 */
export const LegFacts = ({ leg, firstClass }: { leg: Leg, firstClass: boolean }) => {
	const productChip = legProductChip(leg)
	const isSprinter = leg.amenities.some(isSprinterAmenity)
	const onboardAmenities = leg.amenities.filter(amenity => !isSprinterAmenity(amenity))
	const classTag = legClassTag(leg, firstClass)
	const legLoad = leg.product === 'WALK' ? 0 : occupancyLevel(leg.occupancy, firstClass)
	const chips = [
		productChip && <span key="product" className="fact-chip">{productChip}</span>,
		isSprinter && <span key="sprinter" className="fact-chip">Sprinter</span>,
		leg.reservationRequired && <span key="reservation" className="fact-chip is-warn">Reservierungspflicht</span>,
		legLoad > 0 && <span key="load" className="fact-chip">Auslastung {OCCUPANCY_LABELS[legLoad]}</span>,
		...onboardAmenities.map(amenity => <span key={`amenity-${amenity}`} className="fact-chip">{amenity}</span>),
		leg.operator && <span key="operator" className="fact-chip">{leg.operator}</span>,
		classTag && (
			<span key="class" className={legClassTagName(leg, firstClass)}>
				{classTag}
			</span>
		),
	].filter(Boolean)
	if (chips.length === 0) {
		return null
	}
	return <span className="itinerary-facts">{chips}</span>
}

