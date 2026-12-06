import { useEffect } from 'react'
import type { ExistingTicket } from '../lib/journeys.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { Connection, FareInterval, FareOffer, FareOptions } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import type { FareContext } from './ConnectionPickerLadderFare.js'
import type { Recommendation } from './ConnectionPickerSearchPrice.js'
import { nextSelection, selectionState, type SeparateSources } from './ConnectionPickerSelectionRules.js'

export interface SelectionSync {
	selectedKey: string | null
	selectedListKey: string | null
	matchesSelected: (candidate: Connection) => boolean
	stale: boolean
}

/**
 * The train the calendar was quoting, chosen for the traveller - and kept
 * honest when the ground moves under it.
 *
 * The grid cell said "27,99 EUR on the 14th"; the default is the connection
 * that costs it, picked by the same rule the cell used, so a complete fare
 * beats a cheaper partial one. Without it the traveller would have to re-make
 * a choice the calendar already presented as made.
 *
 * The same effect re-picks when a filter, or the outbound train, rules the
 * current choice out. Carrying it silently would let the summary book a train
 * the traveller's own filters exclude, or a return that leaves before they
 * arrive.
 */
export const useSelectionSync = ({
	selected, selectedTrip, existingTicket, options, all, usable, sources, fareContext, search, listedTrips,
	operators, intervals, rawRecommended, loadLadder, onSelect, onSelectTrip,
}: {
	selected: Connection | null
	selectedTrip: OperatorTrip | null
	existingTicket: ExistingTicket | undefined
	options: FareOptions
	all: Connection[]
	usable: (connection: { departure: string }) => boolean
	sources: SeparateSources
	fareContext: FareContext
	search: { primary: Connection | null, upgradeOffer: FareOffer | null, recommended: Recommendation }
	listedTrips: OperatorTrip[]
	operators: OperatorProvider[]
	intervals: FareInterval[]
	rawRecommended: Recommendation
	loadLadder: (connection: Connection) => Promise<void>
	onSelect: (connection: Connection | null) => void
	onSelectTrip: (trip: OperatorTrip | null) => void
}): SelectionSync => {
	const {
		matchesSelected, selectedListKey, selectedRawConnection, stale, refreshed, fareCannotRemain,
		primaryNeedsReplacement: selectedPrimaryNeedsReplacement, replacementTrip: selectedReplacementTrip,
	} = selectionState({
		selected, existingTicket, options, all, usable, sources, fareContext, search, listedTrips, operators,
	})
	const recommended = search.recommended?.connection ?? null

	useEffect(() => {
		if (!selectedReplacementTrip || selectedTrip !== null) {
			return
		}
		// Provider results arrive after the DB calendar. If the same physical train
		// is cheaper direct, move the default/previous DB selection to the one row
		// that remains visible. TripFlow clears the competing DB choice atomically.
		onSelectTrip(selectedReplacementTrip)
	}, [onSelectTrip, selectedReplacementTrip, selectedTrip])

	useEffect(() => {
		const next = nextSelection({
			fareCannotRemain,
			refreshed,
			selected,
			stale,
			primaryNeedsReplacement: selectedPrimaryNeedsReplacement,
			tripChosen: selectedTrip !== null,
			dayEmpty: intervals.length === 0,
			recommended,
		})
		if (next !== undefined) {
			onSelect(next)
		}
	}, [
		selected, fareCannotRemain, selectedPrimaryNeedsReplacement, refreshed,
		selectedTrip, stale, intervals, search.recommended, onSelect,
	])

	/*
	 * The chosen train's own fare ladder, but only in a first-class search.
	 *
	 * Nothing in a `tagesbestpreis` answer separates a first-class TICKET from a
	 * first-class UPGRADE - measured again on 2026-08-20, both arrive as
	 * `{abPreis, klasse: KLASSE_1, teilpreis: false}` and nothing else. Without
	 * this the whole day reads as a run of unusually cheap first-class fares, and
	 * the traveller is short a second-class ticket at the checkout: on the
	 * measured route that is 6,99-17,99 EUR on top of the 12,90 EUR on screen.
	 *
	 * One request, for the row the trip will actually be BOOKED with - the same
	 * one-per-opened-day the comparison row above already spends, never one per
	 * row. Every other row stays unflagged rather than guessed at, and a row the
	 * traveller opens is flagged from the ladder that opening it already fetched.
	 *
	 * A second-class search needs none of this: the comparison row runs its own
	 * load, and there is no such thing as an upgrade to the class you are in.
	 */
	useEffect(() => {
		if (existingTicket || !options.firstClass) {
			return
		}
		const chosen = selectedRawConnection ?? rawRecommended?.cheapest ?? null
		if (chosen) {
			void loadLadder(chosen)
		}
		// `loadLadder` guards against a repeat itself, and is recreated every
		// render, so the connection is what this depends on.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [existingTicket, options.firstClass, selectedListKey, selectedRawConnection, rawRecommended?.cheapest])

	return { selectedKey: selected ? connectionKey(selected) : null, selectedListKey, matchesSelected, stale }
}
