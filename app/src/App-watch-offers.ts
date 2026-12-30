import { useCallback, useRef, type RefObject } from 'react'
import { addDays, daysInRange, spanDays, todayInBerlin, weekdayIndex, type GridSpan } from './lib/calendar.js'
import { shortDate } from './lib/labels.js'
import { emptyWatchState, type FareFilters, type Watch } from './lib/types.js'
import { watchableFilters } from './lib/watch-check.js'
import type { AppStore } from './App-core.js'
import { newId } from './App-platform.js'
import type { Leg } from './App-search.js'
import type { SearchComparison } from './App-search-comparison.js'
import { legEnds } from './App-search-legs.js'
import type { SearchedQuery } from './App-search-state.js'
import { watchesOnlyDay } from './App-status.js'
import type { AppUi } from './App-ui.js'
import type { WatchList } from './App-watches.js'

type Comparison = SearchComparison['comparison']

interface WatchOffer {
	searched: SearchedQuery
	filters: FareFilters
	ranges: Comparison['ranges']
	weekdays: Comparison['weekdays']
}

/** A new watch on one leg of the search, with the search's own options and filters. */
const watchOn = (offer: WatchOffer, which: Leg, fields: Pick<Watch, 'threshold' | 'days' | 'dates'>): Watch => {
	const route = legEnds(offer.searched, which)
	return {
		id: newId(),
		origin: route.origin,
		destination: route.destination,
		options: offer.searched.options,
		filters: watchableFilters(offer.filters),
		...fields,
		createdAt: Date.now(),
		...emptyWatchState(),
	}
}

/** The span a threshold watch on one leg covers, with the comparison's extension applied. */
const thresholdSpan = (offer: WatchOffer, which: Leg): GridSpan | undefined => {
	const base = which === 'inbound' ? offer.searched.inbound?.span : offer.searched.outbound.span
	const range = offer.ranges[which]
	return base && range ? { ...base, ...range } : base
}

/**
 * A window that does not start tomorrow is watched as its OWN days rather
 * than as "the next N days from today": counting forward from today would
 * quietly pull in the days BEFORE the range the user actually searched,
 * spend requests on them and alert on a day they never looked at.
 */
const thresholdWatch = (offer: WatchOffer, which: Leg, span: GridSpan, threshold: number): Watch => {
	const rolling = addDays(todayInBerlin(), 1)
	const weekdays = offer.weekdays[which]
	const dated = span.from > rolling || weekdays.length !== 7 || span.until !== offer.searched[which]?.span.until
	const dates = dated
		? daysInRange(span.from, span.until).filter(day => weekdays.includes(weekdayIndex(day)))
		: undefined
	return watchOn(offer, which, { threshold, days: dates ? dates.length : spanDays(span), dates })
}

const watchedStatus = (days: Array<{ isoDay: string }>, checkedToday: boolean): string => {
	if (days.length === 1) {
		const day = shortDate(days[0].isoDay)
		return checkedToday ? `${day} wird beobachtet und wurde sofort gepr\u00fcft.` : `${day} wird beobachtet.`
	}
	const named = days.map(day => shortDate(day.isoDay)).join(' und ')
	return checkedToday ? `${named} werden beobachtet; heute wurde sofort gepr\u00fcft.` : `${named} werden beobachtet.`
}

/** Watches laid by the search's own switches, which those switches may take back. */
const sessionWatchesOnDay = (
	watches: Watch[], sessionIds: RefObject<Set<string>>, searched: SearchedQuery, day: { leg: Leg, isoDay: string },
): Watch[] => {
	const { origin, destination } = legEnds(searched, day.leg)
	return watches.filter(watch =>
		sessionIds.current.has(watch.id) && watchesOnlyDay(watch, origin.id, destination.id, day.isoDay))
}

interface OfferContext {
	store: AppStore
	ui: AppUi
	watchList: WatchList
	watches: Watch[]
	sessionWatchIds: RefObject<Set<string>>
}

const addThresholdWatch = async (context: OfferContext, offer: WatchOffer | null, which: Leg, threshold: number) => {
	const { ui } = context
	if (!offer) {
		return
	}
	if (!Number.isFinite(threshold) || threshold <= 0) {
		ui.setError('Bitte ein Preislimit gr\u00f6\u00dfer als 0 angeben.')
		return
	}
	await ui.askForNotifications(ui.permission)
	const span = thresholdSpan(offer, which)
	if (!span || !daysInRange(span.from, span.until).some(day => offer.weekdays[which].includes(weekdayIndex(day)))) {
		return
	}
	await context.watchList.persistWatches([...context.watches, thresholdWatch(offer, which, span, threshold)])
	ui.setStatus(which === 'inbound' ? 'R\u00fcckfahrt wird beobachtet.' : 'Hinfahrt wird beobachtet.')
}

/**
 * A watch on ONE travel day per direction. The overview can hand in its
 * explicit limit; when this session already laid an alarm on that day,
 * changing the limit updates it in place instead of deleting or duplicating it.
 */
const addDayWatches = async (
	context: OfferContext, offer: WatchOffer | null, days: Array<{ leg: Leg, isoDay: string, threshold?: number }>,
) => {
	const { ui } = context
	if (!offer || days.length === 0) {
		return
	}
	const { watchesRef } = context.store
	const updates = new Map<string, number | null>()
	const fresh: Array<{ leg: Leg, isoDay: string, threshold?: number }> = []
	for (const day of days) {
		const existing = sessionWatchesOnDay(watchesRef.current, context.sessionWatchIds, offer.searched, day)
		if (existing.length > 0) {
			for (const watch of existing) {
				updates.set(watch.id, day.threshold ?? null)
			}
		} else {
			fresh.push(day)
		}
	}
	if (updates.size > 0) {
		const updated = watchesRef.current.map(watch =>
			updates.has(watch.id) ? { ...watch, threshold: updates.get(watch.id) ?? null } : watch)
		await context.watchList.persistWatches(updated)
	}
	if (fresh.length === 0) {
		ui.setStatus(watchedStatus(days, false))
		return
	}
	await ui.askForNotifications(ui.permission)
	const added = fresh.map(({ leg, isoDay, threshold }) =>
		watchOn(offer, leg, { threshold: threshold ?? null, days: 1, dates: [isoDay] }))
	for (const watch of added) {
		context.sessionWatchIds.current.add(watch.id)
	}
	const checkedToday = await context.watchList.persistAddedWatches(added)
	ui.setStatus(watchedStatus(days, checkedToday))
}

/** The switch's own undo: only an alarm it laid in this session, on this day. */
const removeDayWatch = async (context: OfferContext, searched: SearchedQuery | null, day: { leg: Leg, isoDay: string }) => {
	if (!searched) {
		return
	}
	const { watchesRef } = context.store
	const removed = sessionWatchesOnDay(watchesRef.current, context.sessionWatchIds, searched, day)
	if (removed.length === 0) {
		return
	}
	for (const watch of removed) {
		context.sessionWatchIds.current.delete(watch.id)
	}
	await context.watchList.persistWatches(watchesRef.current.filter(watch => !removed.includes(watch)))
	context.ui.setStatus(`${shortDate(day.isoDay)} wird nicht mehr beobachtet.`)
}

interface WatchOfferOptions {
	store: AppStore
	searched: SearchedQuery | null
	filters: FareFilters
	comparison: Comparison
	ui: AppUi
	watchList: WatchList
	watches: Watch[]
}

/**
 * The search's offers to watch a price: a threshold over the range, or single
 * named days. Each callback reads the stable parts of its context plus the
 * values in its dependency list.
 */
export const useWatchOffers = ({ store, searched, filters, comparison, ui, watchList, watches }: WatchOfferOptions) => {
	const { permission } = ui
	const { persistWatches, persistAddedWatches } = watchList
	const { ranges, weekdays } = comparison
	// The switches' own undo reaches only what they laid in this session.
	const sessionWatchIds = useRef<Set<string>>(new Set())
	const context: OfferContext = { store, ui, watchList, watches, sessionWatchIds }
	const offer: WatchOffer | null = searched && { searched, filters, ranges, weekdays }
	const addWatch = useCallback(
		(which: Leg, threshold: number) => addThresholdWatch(context, offer, which, threshold),
		[searched, filters, watches, persistWatches, permission, ranges, weekdays],
	)
	const watchDays = useCallback(
		(days: Array<{ leg: Leg, isoDay: string, threshold?: number }>) => addDayWatches(context, offer, days),
		[searched, filters, permission, ranges, weekdays, persistAddedWatches],
	)
	const unwatchDay = useCallback(
		(day: { leg: Leg, isoDay: string }) => removeDayWatch(context, searched, day),
		[store, searched, persistWatches],
	)
	return { addWatch, watchDays, unwatchDay }
}
