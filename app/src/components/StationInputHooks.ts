import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { Station } from '../lib/types.js'
import { canLookUp, DEBOUNCE_MS, findStations, geoQueryFor, type FindStations } from './StationInputLookup.js'

/** The suggestion list's state: what it shows, for which text, and its highlight. */
export const useStationResults = () => {
	const [results, setResults] = useState<Station[]>([])
	/** The query `results` answer, so a blur never settles on a stale list. */
	const [resultsFor, setResultsFor] = useState('')
	/** Set when the list is showing stations near a pasted point, for its banner. */
	const [geoLabel, setGeoLabel] = useState<string | null>(null)
	const [open, setOpen] = useState(false)
	const [active, setActive] = useState(0)
	const clear = useCallback(() => {
		setResults([])
		setResultsFor('')
		setGeoLabel(null)
	}, [])
	const show = useCallback((found: Station[], forQuery: string, label: string | null) => {
		setResults(found)
		setResultsFor(forQuery)
		setGeoLabel(label)
		setActive(0)
	}, [])
	return { results, setResults, resultsFor, geoLabel, open, setOpen, active, setActive, clear, show }
}

export type StationResults = ReturnType<typeof useStationResults>

/** Runs one lookup after the debounce; returns its cancel. */
const scheduleLookup = (query: string, find: FindStations, { land, fail }: {
	land: (found: Station[]) => void
	fail: () => void
}) => {
	let cancelled = false
	const timer = setTimeout(async () => {
		try {
			const found = await find(query, () => !cancelled)
			if (!cancelled) {
				land(found)
			}
		} catch {
			if (!cancelled) {
				fail()
			}
		}
	}, DEBOUNCE_MS)
	return () => {
		cancelled = true
		clearTimeout(timer)
	}
}

/** Debounced lookup of `query`; `round` asks again for the same text. */
const useDebouncedLookup = ({ query, vendoApi, round, find, settle, skipNextLookup, inputRef, lookup }: {
	query: string
	vendoApi: VendoApi | undefined
	round: number
	find: FindStations
	settle: (found: Station[], forQuery: string) => void
	skipNextLookup: RefObject<boolean>
	inputRef: RefObject<HTMLInputElement | null>
	lookup: StationResults
}) => {
	const { clear, show, setOpen } = lookup
	useEffect(() => {
		if (skipNextLookup.current) {
			skipNextLookup.current = false
			return
		}
		if (!canLookUp(query, vendoApi)) {
			clear()
			return
		}
		const geo = geoQueryFor(query, vendoApi)
		return scheduleLookup(query, find, {
			land: found => {
				show(found, query, geo ? geo.label : null)
				// Typed and moved on before the list arrived: the top match is the
				// one the traveller meant, and the list must not pop open over a
				// field they have already left.
				if (document.activeElement === inputRef.current) {
					setOpen(found.length > 0)
				} else {
					settle(found, query)
				}
			},
			fail: clear,
		})
	}, [query, vendoApi, find, settle, round])
}

/** The station lookup for the field: `find` for on-demand use, debounced while typing. */
export const useStationLookup = ({ api, vendoApi, query, settle, skipNextLookup, inputRef, lookup }: {
	api: DbApi
	vendoApi: VendoApi | undefined
	query: string
	settle: (found: Station[], forQuery: string) => void
	skipNextLookup: RefObject<boolean>
	inputRef: RefObject<HTMLInputElement | null>
	lookup: StationResults
}) => {
	const find = useCallback<FindStations>(
		(text, stillWanted, options) => findStations({ api, vendoApi }, text, stillWanted, options),
		[api, vendoApi],
	)
	/** Bumped to ask again for the same text, after a lookup that failed. */
	const [lookupRound, setLookupRound] = useState(0)
	useDebouncedLookup({ query, vendoApi, round: lookupRound, find, settle, skipNextLookup, inputRef, lookup })
	const retryLookup = useCallback(() => setLookupRound(round => round + 1), [])
	return { find, retryLookup }
}

/** Closes the list on a press anywhere outside the field and its list. */
export const useCloseOnOutsidePress = (
	boxRef: RefObject<HTMLDivElement | null>,
	listPress: RefObject<boolean>,
	setOpen: (open: boolean) => void,
) => {
	useEffect(() => {
		const onDocumentPointerDown = (event: PointerEvent) => {
			const box = boxRef.current
			const inside = event.target instanceof Node && box?.contains(event.target)
			if (box && !inside) {
				// A press on the list that never became a row's click (the hint row,
				// a slid finger) must not hold off the settle this press may cause.
				listPress.current = false
				setOpen(false)
			}
		}
		document.addEventListener('pointerdown', onDocumentPointerDown)
		return () => document.removeEventListener('pointerdown', onDocumentPointerDown)
	}, [])
}
