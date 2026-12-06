import { useState } from 'react'
import type { WatchDayRow } from '../lib/watch-view.js'
import type { FareOptions, Station } from '../lib/types.js'
import { ResultRow, type PricedRow } from './WatchResults-row.js'

/**
 * The fares the background run actually found, one row per travel day.
 *
 * Same columns as the day view's connection list - times, price, duration,
 * changes, the trains, how full they are - because a watch that only ever shows
 * one number is asking to be trusted about a train it never names. The row
 * books through the same `connectionShopLink` the trip summary uses, so the
 * hand-off cannot drift from the one the rest of the app makes.
 *
 * A watch is one direction. A round trip is saved as two watches, so there is
 * no second leg to lose here - which is why booking straight from a row is
 * right in this list and wrong in the trip flow's leg picker.
 */

type Order = 'price' | 'day'

const isPriced = (row: WatchDayRow): row is PricedRow => row.observation !== null

const byDay = (a: PricedRow, b: PricedRow): number => a.isoDay.localeCompare(b.isoDay)

// Ties go to the earlier travel day: two days at 39,99 are not equally
// useful, and the nearer one is the one a traveller can still plan around.
const byPrice = (a: PricedRow, b: PricedRow): number =>
	a.observation.price - b.observation.price || byDay(a, b)

export const WatchResults = ({ rows, origin, destination, options, ownsDeutschlandTicket, markedDay, today }: {
	rows: WatchDayRow[]
	origin: Station
	destination: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
	markedDay?: string | null
	/** For naming the day of a foreign fare's exchange rate in words. */
	today: string
}) => {
	const [order, setOrder] = useState<Order>('price')

	const priced = rows.filter(isPriced)
	const waiting = rows.length - priced.length
	const sorted = [...priced].sort(order === 'price' ? byPrice : byDay)

	if (priced.length === 0) {
		return (
			<p className="caption wr-empty">
					Noch kein Tag gepr&uuml;ft; erste Preise erscheinen nach der Pr&uuml;fung.
			</p>
		)
	}

	return (
		<div className="watch-results">
			<div className="wr-head">
				{/* No caption here (store review, 2026-09-08): the card head names
				    the class, the disclosure line counts the priced days, and the
				    Preise tab says that a watched price is not a booked one. */}
				{/* Two adjacent pills rather than a select: there are exactly two
				    answers, and a dropdown hides the one that is not chosen. */}
				<fieldset className="wr-sort" aria-label="Sortierung">
					<button
						type="button" className="chip-button"
						aria-pressed={order === 'price'}
						onClick={() => setOrder('price')}
					>
						Preis
					</button>
					<button
						type="button" className="chip-button"
						aria-pressed={order === 'day'}
						onClick={() => setOrder('day')}
					>
						Datum
					</button>
				</fieldset>
			</div>

			<ul className="wr-list">
				{sorted.map(row => (
					<ResultRow
						key={row.isoDay}
						row={row}
						origin={origin}
						destination={destination}
						options={options}
						ownsDeutschlandTicket={ownsDeutschlandTicket}
						marked={markedDay === row.isoDay}
						today={today}
						alone={priced.length === 1}
					/>
				))}
			</ul>

			{waiting > 0 && (
				// One line, not twenty empty rows. A day without a price has not been
				// checked yet - there is no stored state for "checked and DB had
				// nothing", so an empty row would claim a result nobody measured.
				<p className="caption wr-waiting">
					Noch {waiting} {waiting === 1 ? 'Tag' : 'Tage'} offen. Pro Durchlauf
					pr&uuml;ft die App sechs Tage.
				</p>
			)}
		</div>
	)
}
