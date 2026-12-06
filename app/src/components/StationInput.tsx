import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { Station } from '../lib/types.js'
import { useCloseOnOutsidePress, useStationLookup, useStationResults } from './StationInputHooks.js'
import { listKeyDown, StationList } from './StationInputList.js'
import { longEnough, stationInputHandle } from './StationInputLookup.js'
import { useStationPick } from './StationInputPick.js'

/** No pick, and the typed text never got the list it should have. */
const lookupFailedFor = (value: Station | null, resultsFor: string, query: string): boolean =>
	!value && resultsFor !== query && longEnough(query)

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
	const lookup = useStationResults()
	const { results, resultsFor, geoLabel, open, setOpen, active, setActive } = lookup
	const boxRef = useRef<HTMLDivElement>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const skipNextLookup = useRef(false)
	const valueRef = useRef(value)
	valueRef.current = value
	/** A finger is on the list: the blur it causes must not settle on the top row. */
	const listPress = useRef(false)

	const { pick, settle } = useStationPick({ value, onChange, setQuery, lookup, skipNextLookup, valueRef, listPress, inputRef })

	const { find, retryLookup } = useStationLookup({ api, vendoApi, query, settle, skipNextLookup, inputRef, lookup })

	useImperativeHandle(ref, () => stationInputHandle({ query, lookup: { results, resultsFor }, vendoApi, valueRef, find, pick }),
		[query, results, resultsFor, vendoApi, find, pick])

	useCloseOnOutsidePress(boxRef, listPress, setOpen)

	const listShown = open && results.length > 0

	const onKeyDown = listKeyDown({ lookup, listShown, pick })

	const onFocus = () => {
		if (results.length > 0) {
			setOpen(true)
		}
		// Back in a field whose lookup failed: ask again rather than wait
		// for a keystroke that may never come.
		else if (lookupFailedFor(value, resultsFor, query)) {
			retryLookup()
		}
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
				aria-activedescendant={listShown ? `${listId}-${active}` : undefined}
				aria-invalid={invalid ? true : undefined}
				autoComplete="off"
				style={{ width: '100%' }}
				onChange={event => {
					setQuery(event.target.value)
					// The previous pick no longer matches what is typed.
					if (value) {
						onChange(null)
					}
				}}
				onFocus={onFocus}
				// Leaving the field with a matched list settles on its top row. A
				// list still loading settles when it lands (see the lookup effect).
				onBlur={() => {
					if (resultsFor === query) {
						settle(results, query)
					}
				}}
				onKeyDown={onKeyDown}
			/>
			{listShown && (
				<StationList
					listId={listId}
					results={results}
					active={active}
					geoLabel={geoLabel}
					pasteHint={Boolean(vendoApi) && !geoLabel}
					listPress={listPress}
					onPick={pick}
					onHover={setActive}
				/>
			)}
		</div>
	)
}
