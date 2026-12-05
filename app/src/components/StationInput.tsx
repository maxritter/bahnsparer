import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { toShortLid, type DbApi } from '../lib/db-api.js'
import type { VendoApi, VendoStation } from '../lib/db-vendo.js'
import { parseGeoQuery } from '../lib/geo-query.js'
import { stationTypeLabel } from '../lib/labels.js'
import type { Station } from '../lib/types.js'

// The Vendo location id carries the same volatile "@p=<ts>@i=<id>@" suffix
// int.bahn.de's does; a fare request wants it stripped, as bahn.de does. The
// strip is `toShortLid`, shared with db-api.ts so the two cannot drift.
const stationFromVendo = (near: VendoStation): Station => ({
	id: toShortLid(near.locationId),
	extId: near.evaNr ?? '',
	name: near.name,
	...(near.lat !== null ? { lat: near.lat } : {}),
	...(near.lon !== null ? { lon: near.lon } : {}),
})

const DEBOUNCE_MS = 250
const MIN_QUERY = 2
/** One more try after a failed lookup; a flaky network usually answers the second time. */
const RETRY_MS = 1_200

export interface StationInputHandle {
	/**
	 * The station this field stands for: the one picked, or DB's top match for
	 * what is typed, looked up now if no list ever arrived. Null only when the
	 * text is too short or nothing matches.
	 */
	resolve: () => Promise<Station | null>
	/** Picked, or holding text a lookup could match: otherwise a form fails at once. */
	canResolve: () => boolean
}

/**
 * Station picker with debounced lookahead.
 *
 * Debouncing is not cosmetic here: each keystroke would otherwise be one
 * request against an API with a cumulative rate budget shared with the fare
 * scan. A resolved station is required before searching; when the traveller
 * types and moves on without tapping a row, the field settles on DB's top
 * match for what they typed (Max, 2026-09-17: people typed both stations,
 * saw them in the fields, pressed the button and nothing happened). Only a
 * query DB cannot match at all stays unresolved, and then the form says so.
 */
export const StationInput = ({ api, vendoApi, label, value, onChange, placeholder, invalid, ref }: {
	api: DbApi
	/**
	 * The Vendo backend, for turning a pasted coordinate or map-service link into
	 * the nearest stations. Optional: without it, geo paste falls through to an
	 * ordinary (and fruitless) text search, so the field still works.
	 */
	vendoApi?: VendoApi
	label: string
	value: Station | null
	onChange: (station: Station | null) => void
	placeholder: string
	/** The form asked for a station here and got none: mark the field. */
	invalid?: boolean
	/** Lets a form resolve typed text on submit, when no list ever arrived. */
	ref?: Ref<StationInputHandle>
}) => {
	const listId = useId()
	const [query, setQuery] = useState(value?.name ?? '')
	const [results, setResults] = useState<Station[]>([])
	/** The query `results` answer, so a blur never settles on a stale list. */
	const [resultsFor, setResultsFor] = useState('')
	/** Set when the list is showing stations near a pasted point, for its banner. */
	const [geoLabel, setGeoLabel] = useState<string | null>(null)
	const [open, setOpen] = useState(false)
	const [active, setActive] = useState(0)
	const boxRef = useRef<HTMLDivElement>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const skipNextLookup = useRef(false)
	const valueRef = useRef(value)
	valueRef.current = value
	/** A finger is on the list: the blur it causes must not settle on the top row. */
	const listPress = useRef(false)

	const pick = useCallback((station: Station) => {
		skipNextLookup.current = true
		setQuery(station.name)
		setOpen(false)
		setResults([])
		onChange(station)
		// Blur, for two reasons that happen to point the same way.
		//
		// Correctness: Android's IME keeps a composing region over what is being
		// typed, and it re-commits that text AFTER React sets the field to the
		// chosen station - leaving "Muenchen HbfMuenchen" in a field the user
		// believes says one station. Blurring commits and clears the composing
		// state first. Observed on the emulator; the same mechanism exists on a
		// real keyboard.
		//
		// UX: once a station is chosen the next thing wanted is the other field
		// or the search button, and on a phone the keyboard covers both.
		//
		// The blur fires synchronously, before React has committed this pick, so
		// the blur handler would still see the old list and settle on its top
		// row over the tapped one. The flag holds it off for exactly that call.
		listPress.current = true
		inputRef.current?.blur()
		listPress.current = false
	}, [onChange])

	/**
	 * Settle on the top match when the traveller has typed something DB can
	 * match and is no longer in the field. Called on blur and when a lookup
	 * lands after the field was left; never while typing, and never while a
	 * finger is on the list, where the tapped row must win.
	 */
	const settle = useCallback((found: Station[], forQuery: string) => {
		if (listPress.current || valueRef.current || found.length === 0) return
		if (forQuery.trim().length < MIN_QUERY) return
		pick(found[0])
	}, [pick])

	// A value set from outside - a recent-route chip, a swap, a pasted bahn.de
	// link - fills the field without popping the suggestion list open over the
	// rest of the form. Only typing should do that.
	//
	// A null value is deliberately ignored: typing over an already-picked
	// station clears the parent's selection on the first keystroke, and syncing
	// that back would wipe the characters as they are typed.
	useEffect(() => {
		if (!value) return
		skipNextLookup.current = true
		setQuery(value.name)
		setOpen(false)
		setResults([])
	}, [value])

	/**
	 * Stations for `text`, with one paced retry: a lookup that fails leaves the
	 * field without a list, and the form then asks for a pick from a list the
	 * traveller never saw (report, 2026-09-21).
	 */
	const find = useCallback(async (
		text: string,
		stillWanted: () => boolean = () => true,
		{ retry = true }: { retry?: boolean } = {},
	): Promise<Station[]> => {
		// A pasted coordinate or map link searches nearest-stops-to-that-point
		// instead of by name - but only when a Vendo client is present to answer it.
		const geo = vendoApi ? parseGeoQuery(text) : null
		const once = async (): Promise<Station[]> => geo
			? (await vendoApi!.nearbyStations(geo.lat, geo.lon, { limit: 6 })).map(stationFromVendo)
			: await api.locations(text, { limit: 6 })
		try {
			return await once()
		} catch (error) {
			if (!retry) throw error
			await new Promise(resolve => setTimeout(resolve, RETRY_MS))
			if (!stillWanted()) throw error
			return await once()
		}
	}, [api, vendoApi])

	/** Bumped to ask again for the same text, after a lookup that failed. */
	const [lookupRound, setLookupRound] = useState(0)

	useEffect(() => {
		if (skipNextLookup.current) { skipNextLookup.current = false; return }

		const geo = vendoApi ? parseGeoQuery(query) : null
		if (!geo && query.trim().length < MIN_QUERY) { setResults([]); setResultsFor(''); setGeoLabel(null); return }

		let cancelled = false
		const timer = setTimeout(async () => {
			try {
				const found = await find(query, () => !cancelled)
				if (cancelled) return
				setResults(found)
				setResultsFor(query)
				setGeoLabel(geo ? geo.label : null)
				setActive(0)
				// Typed and moved on before the list arrived: the top match is the
				// one the traveller meant, and the list must not pop open over a
				// field they have already left.
				if (document.activeElement !== inputRef.current) settle(found, query)
				else setOpen(found.length > 0)
			} catch {
				if (!cancelled) { setResults([]); setResultsFor(''); setGeoLabel(null) }
			}
		}, DEBOUNCE_MS)

		return () => { cancelled = true; clearTimeout(timer) }
	}, [query, vendoApi, find, settle, lookupRound])

	useImperativeHandle(ref, () => ({
		canResolve: () => valueRef.current !== null ||
			query.trim().length >= MIN_QUERY || (vendoApi !== undefined && parseGeoQuery(query) !== null),
		resolve: async () => {
			if (valueRef.current) return valueRef.current
			const text = query
			if (text.trim().length < MIN_QUERY && !(vendoApi && parseGeoQuery(text))) return null
			let found = resultsFor === text ? results : []
			if (found.length === 0) {
				// One attempt: the traveller is waiting on the button, and the
				// lookup itself already tried both DB backends.
				try {
					found = await find(text, () => true, { retry: false })
				} catch {
					return null
				}
			}
			if (found.length === 0) return null
			pick(found[0])
			return found[0]
		},
	}), [query, results, resultsFor, vendoApi, find, pick])

	useEffect(() => {
		const onDocumentPointerDown = (event: PointerEvent) => {
			if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
				// A press on the list that never became a row's click (the hint row,
				// a slid finger) must not hold off the settle this press may cause.
				listPress.current = false
				setOpen(false)
			}
		}
		document.addEventListener('pointerdown', onDocumentPointerDown)
		return () => document.removeEventListener('pointerdown', onDocumentPointerDown)
	}, [])

	const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (!open || results.length === 0) return
		if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => (i + 1) % results.length) }
		else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (i - 1 + results.length) % results.length) }
		else if (event.key === 'Enter') { event.preventDefault(); pick(results[active]) }
		else if (event.key === 'Escape') setOpen(false)
	}

	return (
		<div className="combo field-grow" ref={boxRef}>
			<input
				ref={inputRef}
				type="text"
				value={query}
				placeholder={placeholder}
				aria-label={label}
				role="combobox"
				aria-expanded={open}
				aria-controls={listId}
				aria-autocomplete="list"
				// Without this an arrow key moves the highlight silently, and Enter
				// then picks a station the user was never told about - which sends the
				// whole scan to the wrong place.
				aria-activedescendant={open && results.length > 0 ? `${listId}-${active}` : undefined}
				aria-invalid={invalid ? true : undefined}
				autoComplete="off"
				style={{ width: '100%' }}
				onChange={event => {
					setQuery(event.target.value)
					// The previous pick no longer matches what is typed.
					if (value) onChange(null)
				}}
				onFocus={() => {
					if (results.length > 0) setOpen(true)
					// Back in a field whose lookup failed: ask again rather than wait
					// for a keystroke that may never come.
					else if (!value && resultsFor !== query && query.trim().length >= MIN_QUERY) setLookupRound(round => round + 1)
				}}
				// Leaving the field with a matched list settles on its top row. A
				// list still loading settles when it lands (see the lookup effect).
				onBlur={() => { if (resultsFor === query) settle(results, query) }}
				onKeyDown={onKeyDown}
			/>
			{open && results.length > 0 && (
				<ul
					className="combo-list"
					id={listId}
					role="listbox"
					// A touch tap sends pointerup BEFORE the mousedown that moves focus,
					// so a guard dropped on pointerup let the blur settle on the top row
					// and the tapped row never got its click (Play review, 1.22.0).
					// Keeping focus in the field stops that blur for mouse and touch
					// alike; the guard stays up until the row's click or a cancel.
					onMouseDown={event => { event.preventDefault() }}
					onPointerDown={() => { listPress.current = true }}
					onPointerCancel={() => { listPress.current = false }}
				>
					{geoLabel && (
						<li className="combo-note caption" aria-hidden="true">
							Haltestellen nahe {geoLabel}
						</li>
					)}
					{results.map((station, index) => (
						<li
								key={station.id}
								id={`${listId}-${index}`}
								role="option"
								aria-selected={index === active}
								onClick={event => { event.preventDefault(); pick(station) }}
								onKeyDown={event => {
									if (event.key === 'Enter' || event.key === ' ') {
										event.preventDefault()
										pick(station)
									}
								}}
								onPointerEnter={() => setActive(index)}
						>
							<strong>{station.name}</strong>
							{/* What kind of stop it is, as quiet second information - only
							    when DB's location answer actually says (2026-08 design). */}
							{stationTypeLabel(station.products) && (
								<span className="combo-sub caption">{stationTypeLabel(station.products)}</span>
							)}
						</li>
					))}
					{/* The paste route exists only with a Vendo client to answer it. */}
					{vendoApi && !geoLabel && (
						<li className="combo-note combo-foot caption" aria-hidden="true">
							Auch ein Karten-Link oder Koordinaten lassen sich einf&uuml;gen.
						</li>
					)}
				</ul>
			)}
		</div>
	)
}
