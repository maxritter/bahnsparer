import { useCallback, useEffect, type RefObject } from 'react'
import type { Station } from '../lib/types.js'
import type { StationResults } from './StationInputHooks.js'
import { longEnough } from './StationInputLookup.js'

/** Picking a station, settling on the top match, and syncing an outside value. */
export const useStationPick = ({ value, onChange, setQuery, lookup, skipNextLookup, valueRef, listPress, inputRef }: {
	value: Station | null
	onChange: (station: Station | null) => void
	setQuery: (query: string) => void
	lookup: Pick<StationResults, 'setOpen' | 'setResults'>
	skipNextLookup: RefObject<boolean>
	valueRef: RefObject<Station | null>
	/** A finger is on the list: the blur it causes must not settle on the top row. */
	listPress: RefObject<boolean>
	inputRef: RefObject<HTMLInputElement | null>
}) => {
	const { setOpen, setResults } = lookup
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
		const top = found[0]
		if (listPress.current || valueRef.current || !top || !longEnough(forQuery)) {
			return
		}
		pick(top)
	}, [pick])

	// A value set from outside - a recent-route chip, a swap, a pasted bahn.de
	// link - fills the field without popping the suggestion list open over the
	// rest of the form. Only typing should do that.
	//
	// A null value is deliberately ignored: typing over an already-picked
	// station clears the parent's selection on the first keystroke, and syncing
	// that back would wipe the characters as they are typed.
	useEffect(() => {
		if (!value) {
			return
		}
		skipNextLookup.current = true
		setQuery(value.name)
		setOpen(false)
		setResults([])
	}, [value])

	return { pick, settle }
}
