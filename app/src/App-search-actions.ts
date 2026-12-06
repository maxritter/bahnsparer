import { useCallback } from 'react'
import {
	clampReturnWindow, clampWindow, DEFAULT_WEEKS, defaultRange, defaultReturnWindow, switchWindowKind, todayInBerlin,
	type SearchWindow,
} from './lib/calendar.js'
import type { RouteEntry } from './lib/history.js'
import { optionsFromSettings, type Settings } from './lib/settings.js'
import { parseShopLink } from './lib/shop-link.js'
import type { AppStore } from './App-core.js'
import type { SearchState } from './App-search-state.js'

type SetStatus = (status: string) => void

const importLink = (search: SearchState, setStatus: SetStatus, link: string): void => {
	const parsed = parseShopLink(link)
	if (!parsed) {
		return
	}
	search.setOrigin({ id: parsed.origin.id, extId: '', name: parsed.origin.name })
	search.setDestination({ id: parsed.destination.id, extId: '', name: parsed.destination.name })
	// The link names one route; a second station kept from the previous one
	// would be compared against a journey it has nothing to do with.
	search.setAltDestination(null)
	search.setOptions(previous => ({
		...previous,
		firstClass: parsed.firstClass,
		travellers: parsed.travellers,
		products: parsed.products,
		bikeCarriage: parsed.bikeCarriage,
		deutschlandTicketOnly: parsed.deutschlandTicketOnly,
		maxTransfers: parsed.maxTransfers,
	}))
	// A pasted round-trip link already answers "when back?". Dropping that and
	// asking again would be the app throwing away what the traveller just
	// handed it.
	if (parsed.departure) {
		const day = parsed.departure.slice(0, 10)
		search.setOutboundWindow({ kind: 'day', day })
		if (parsed.returnDay) {
			search.setReturnTrip(true)
			search.setInboundWindow(clampReturnWindow({ kind: 'day', day }, { kind: 'day', day: parsed.returnDay }))
		}
	}
	setStatus(parsed.returnDay
		? 'Hin- und R\u00fcckfahrt aus dem bahn.de-Link \u00fcbernommen. Suche jetzt die Preise.'
		: 'Verbindung aus dem bahn.de-Link \u00fcbernommen. Suche jetzt die Preise.')
}

const pickRoute = (search: SearchState, route: RouteEntry): void => {
	search.setOrigin(route.origin)
	search.setDestination(route.destination)
	if (!route.lastSearch) {
		return
	}

	const today = todayInBerlin()
	const outbound = clampWindow(route.lastSearch.outbound, today, search.horizon)
	search.setOutboundWindow(outbound)
	if (route.lastSearch.inbound === null) {
		search.setReturnTrip(false)
		return
	}
	search.setReturnTrip(true)
	search.setInboundWindow(clampReturnWindow(
		outbound,
		clampWindow(route.lastSearch.inbound, today, search.horizon),
	))
}

const patchSettings = (search: SearchState, store: AppStore, settings: Settings): void => {
	const previousDefaults = store.stateRef.current.settings.defaults
	/*
	 * The default order is deliberately outside this comparison. Every other
	 * default decides what DB is asked, so changing one invalidates the scan
	 * and returns to the search form; the order only decides how the answers
	 * are listed, and dropping the traveller back into Suche for it would be
	 * a worse version of the complaint that started this.
	 */
	const seeded = ({ sort, vouchers, ...rest }: Settings['defaults']): unknown => rest
	const defaultsChanged =
		JSON.stringify(seeded(previousDefaults)) !== JSON.stringify(seeded(settings.defaults))
	store.setState(previous => ({ ...previous, settings }))
	if (previousDefaults.sort !== settings.defaults.sort) {
		search.setSort(settings.defaults.sort)
	}
	if (!defaultsChanged) {
		return
	}
	search.abortRef.current.aborted = true
	search.setOptions(optionsFromSettings(settings))
	search.setFilters({ ...settings.defaults.filters })
	search.setSort(settings.defaults.sort)
	const opening = defaultRange(DEFAULT_WEEKS)
	search.setOutboundWindow(opening)
	search.setInboundWindow(defaultReturnWindow(opening, null))
	search.setEditingSearch(true)
	search.setFlowStep(0)
}

const changeMode = (search: SearchState, kind: SearchWindow['kind']): void => {
	// Always the one-week opening: the range is extended in the date fields.
	const nextOut = switchWindowKind(search.outboundWindow, kind, DEFAULT_WEEKS, search.horizon)
	search.setOutboundWindow(nextOut)
	search.setInboundWindow(current =>
		clampReturnWindow(nextOut, switchWindowKind(current, kind, DEFAULT_WEEKS, search.horizon)))
}

const toggleReturnTrip = (search: SearchState, on: boolean): void => {
	search.setReturnTrip(on)
	// Ticked fresh, the return leg opens a week out rather than on whatever it
	// was left at - which after a mode switch could be the outbound day itself,
	// and a same-day return is nobody's default.
	if (on) {
		search.setInboundWindow(defaultReturnWindow(search.outboundWindow, search.horizon))
	}
}

const swapStations = (search: SearchState): void => {
	search.setOrigin(search.destination)
	search.setDestination(search.origin)
	// The second station is paired with the DESTINATION, so a swap
	// leaves it on the wrong end of the journey - Buerstadt is a
	// second Bensheim, never a second Muenchen. Dropped rather than
	// carried, because carrying it would search a route nobody asked
	// for.
	search.setAltDestination(null)
}

/*
 * The one first-class comparison setting, written from the search's option
 * sheet as well as from Profil. Not through `patchSettings`: that reseeds
 * the whole search from the defaults, and this switch changes no default a
 * search is seeded from.
 */
const setCompareFirstClass = (store: AppStore, compareFirstClass: boolean): void => {
	store.setState(previous => ({
		...previous,
		settings: { ...previous.settings, defaults: { ...previous.settings.defaults, compareFirstClass } },
	}))
}

/**
 * The search form's own actions, and the settings changes that reseed it.
 *
 * Each callback reads only the stable setters and refs of `search` plus the
 * values named in its dependency list.
 */
export const useSearchActions = (search: SearchState, store: AppStore, setStatus: SetStatus) => {
	const { outboundWindow, horizon } = search
	return {
		importLink: useCallback((link: string) => importLink(search, setStatus, link), []),
		pickRoute: useCallback((route: RouteEntry) => pickRoute(search, route), [horizon]),
		changeMode: useCallback((kind: SearchWindow['kind']) => changeMode(search, kind), [outboundWindow, horizon]),
		toggleReturnTrip: useCallback((on: boolean) => toggleReturnTrip(search, on), [outboundWindow, horizon]),
		swapStations: () => swapStations(search),
		setCompareFirstClass: useCallback((on: boolean) => setCompareFirstClass(store, on), [store]),
		patchSettings: useCallback((settings: Settings) => patchSettings(search, store, settings), [store]),
	}
}
