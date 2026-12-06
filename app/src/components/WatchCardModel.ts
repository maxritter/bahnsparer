import { connectionShopLink, dayShopLink } from '../lib/shop-link.js'
import {
	alertFound, coverage, lastMove, watchDayRows, watchGridCells, watchSeries,
} from '../lib/watch-view.js'
import {
	DEFAULT_REPEAT_WEEKS, allTravellersHaveDeutschlandTicket, type Watch,
} from '../lib/types.js'
import { spanLabel } from './WatchCardLabels.js'

export type WatchDayRow = ReturnType<typeof watchDayRows>[number]
export type WatchFound = NonNullable<ReturnType<typeof alertFound>>

/** The watch's own D-Ticket answer, or the profile's when the watch has none. */
const ownsTicket = (watch: Watch, profileOwnsTicket: boolean): boolean => {
	const travellers = watch.options.travellers
	if (allTravellersHaveDeutschlandTicket(travellers)) {
		return true
	}
	return profileOwnsTicket && travellers.every(traveller => traveller.deutschlandTicket === undefined)
}

/** The bahn.de link for a DB-priced day row, or null for a provider fare. */
export const watchBookHref = (
	watch: Watch,
	row: WatchDayRow | null,
	ownsDeutschlandTicket: boolean,
): string | null => {
	if (!row?.observation || row.observation.provider) {
		return null
	}
	const connection = row.observation.connection
	return connection
		? connectionShopLink(watch.origin, watch.destination, connection.departure, watch.options, {
			direct: connection.changes === 0,
			ownsDeutschlandTicket,
		})
		: dayShopLink(watch.origin, watch.destination, row.isoDay, watch.options, {
			ownsDeutschlandTicket,
		})
}

const statusOf = (expired: boolean, paused: boolean | undefined): string => {
	if (expired) {
		return 'Abgelaufen'
	}
	return paused ? 'Pausiert' : 'Aktiv'
}

/** Everything a card shows, derived from what the background run found. */
export const watchCardModel = (
	watch: Watch,
	{ today, now, markedDay, ownsDeutschlandTicket }: {
		today: string
		now: number
		markedDay: string | null | undefined
		ownsDeutschlandTicket: boolean
	},
) => {
	const rows = watchDayRows(watch, today, now)
	const series = watchSeries(watch, today)
	const { priced, total } = coverage(rows)
	const route = `${watch.origin.name} \u2192 ${watch.destination.name}`
	const expired = total === 0
	const markedRow = markedDay ? rows.find(row => row.isoDay === markedDay) ?? null : null
	const single = rows.length === 1
	const repeat = watch.repeat
	return {
		rows,
		series,
		priced,
		total,
		cheapest: rows.find(row => row.cheapest) ?? null,
		move: lastMove(series),
		route,
		title: watch.label || route,
		expired,
		off: watch.paused || expired,
		// Not "Termin vorbei": the coverage line already says that, and the two
		// answer different questions - which days, and whether anything still runs.
		status: statusOf(expired, watch.paused),
		repeat,
		weeks: repeat?.weeks ?? DEFAULT_REPEAT_WEEKS,
		recurring: repeat !== undefined && repeat.weekdays.length > 0,
		span: spanLabel(watch, today),
		markedRow,
		found: markedRow ? alertFound(watch, markedRow) : null,
		single,
		cells: single ? [] : watchGridCells(rows, today, { recurring: repeat !== undefined }),
		ownsDeutschlandTicket: ownsTicket(watch, ownsDeutschlandTicket),
	}
}

export type WatchCardModel = ReturnType<typeof watchCardModel>
