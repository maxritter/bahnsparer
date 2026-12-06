import type { RefObject } from 'react'
import type { Watch } from '../lib/types.js'
import { FareGrid } from './FareGrid.js'
import { WatchResults } from './WatchResults.js'
import type { WatchCardModel } from './WatchCardModel.js'

/*
 * The travel days as the search calendar draws them (P3); a single
 * day skips the grid and lists its one fare directly. Nothing is
 * listed before the first price - the block above already says so.
 */
export const WatchDays = ({
	watch, model, today, markedDay, pickedDay, resultsOpen, panel, onResultsOpen, onPickDay,
}: {
	watch: Watch
	model: WatchCardModel
	today: string
	markedDay: string | null | undefined
	pickedDay: string | null
	resultsOpen: boolean
	panel: RefObject<HTMLDivElement | null>
	onResultsOpen: (open: boolean) => void
	onPickDay: (isoDay: string) => void
}) => {
	const { rows, priced, total, single, cells } = model
	const results = (
		<div className="watch-panel" ref={panel}>
			<WatchResults
				rows={rows}
				origin={watch.origin}
				destination={watch.destination}
				options={watch.options}
				ownsDeutschlandTicket={model.ownsDeutschlandTicket}
				markedDay={pickedDay ?? markedDay}
				today={today}
			/>
		</div>
	)
	if (single) {
		return priced > 0 ? results : null
	}
	if (rows.length === 0) {
		return null
	}
	return (
		<div className="watch-days">
			<FareGrid
				cells={cells}
				markDay={markedDay ?? undefined}
				selectedDay={pickedDay ?? undefined}
				caption="Reisetage"
				action=", Verbindung anzeigen"
				onOpenDay={cell => onPickDay(cell.isoDay)}
			/>
			{priced > 0 && (
				<details
					className="disclosure watch-results-group"
					open={resultsOpen}
					onToggle={event => onResultsOpen(event.currentTarget.open)}
				>
					<summary>
						Alle Preise<span className="caption">{priced} von {total} Tagen mit Preis</span>
					</summary>
					{results}
				</details>
			)}
		</div>
	)
}
