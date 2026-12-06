import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { bestTripPairs, type TripPair } from '../lib/return-trip.js'
import type { CalendarCell } from '../lib/types.js'

/**
 * Every day combination the two scans make bookable, cheapest first.
 *
 * The one question a flexible round-trip search asks that neither grid can
 * answer. Each grid marks its own cheapest day, and those two regularly fall the
 * wrong way round - the cheapest TAKEABLE trip is then a pairing neither grid
 * highlights. Both directions were already scanned, up to 56 requests, so this
 * costs nothing but arithmetic; leaving it unsaid wastes what was spent.
 *
 * One row per outbound day rather than every cell of a 28-by-28 grid. The full
 * cross product is 784 rows of mostly the same departure paired with adjacent
 * returns - unreadable on a phone, and no more informative.
 */

const nightsLabel = (nights: number): string => {
	if (nights === 0) {
		return 'am selben Tag zur\u00fcck'
	}
	return `${nights} ${nights === 1 ? 'Nacht' : 'N\u00e4chte'}`
}

export const TripPairs = ({ outbound, inbound, outboundDay, inboundDay, onPick }: {
	outbound: CalendarCell[]
	inbound: CalendarCell[]
	/** The days currently chosen, so the list can mark the traveller's own trip. */
	outboundDay: string | undefined
	inboundDay: string | undefined
	/** Sets both days at once - a combination is one decision, not two. */
	onPick: (pair: TripPair) => void
}) => {
	const pairs = bestTripPairs(outbound, inbound)
	// A single pairing is not a comparison - it is the trip the summary directly
	// above already spells out, with both trains and the total. Repeating it as a
	// one-row "Kombinationen" list would read as a second, different answer.
	if (pairs.length < 2) {
		return null
	}

	return (
		<section className="trip-pairs">
			<h3>G&uuml;nstigste Tageskombinationen</h3>
			{/*
			  * Says where the figures come from. Both legs are separate Sparpreise at
			  * DB, so a total is a sum and not a return fare - and the row prices the
			  * DAYS, not the trains chosen on them.
			  */}
			<p className="caption">
				Gesamtpreis beider Richtungen, jeweils zum g&uuml;nstigsten Preis des Tages.
			</p>
			<ul className="pair-list">
				{pairs.map(pair => {
					const chosen = pair.outboundDay === outboundDay && pair.inboundDay === inboundDay
					return (
						<li key={`${pair.outboundDay}-${pair.inboundDay}`} className={chosen ? 'is-selected' : undefined}>
							<button
								type="button"
								className="pair-row"
								aria-pressed={chosen}
								aria-label={
									`Diese Kombination w\u00e4hlen: hin am ${shortDate(pair.outboundDay)}, ` +
									`zur\u00fcck am ${shortDate(pair.inboundDay)}, ` +
									`zusammen ${formatEuro(pair.total)} Euro`
								}
								onClick={() => onPick(pair)}
							>
								<span className="pair-days num">
									{shortDate(pair.outboundDay)}
									<span aria-hidden="true"> {'\u2192'} </span>
									{shortDate(pair.inboundDay)}
								</span>
								<span className="pair-total num">{formatEuro(pair.total)} {'\u20ac'}</span>
								<span className="pair-meta caption">
									{nightsLabel(pair.nights)}
									{' \u00b7 '}
									{formatEuro(pair.outboundPrice)} + {formatEuro(pair.inboundPrice)}
								</span>
							</button>
						</li>
					)
				})}
			</ul>
		</section>
	)
}
