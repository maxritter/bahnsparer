import { samePhysicalConnection } from '../lib/dticket.js'
import type { ExistingTicket } from '../lib/journeys.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { Connection, FareOffer, FareOptions, Station } from '../lib/types.js'
import {
	connectionKey, isCompleteSameTrain, loadedSeparately, repricedSelection, sameChoice, sameFare,
} from './ConnectionPickerChoice.js'
import { ladderFare, ladderTotal, type FareContext } from './ConnectionPickerLadderFare.js'
import { isInspectableFlix } from './ConnectionPickerFlix.js'
import { sameEndpoints, tripMatchesConnection } from './ConnectionPickerMatching.js'
import type { Recommendation } from './ConnectionPickerSearchPrice.js'

/** The comparison requests a separately loaded choice is checked against. */
export interface SeparateSources {
	options: FareOptions
	compareFirstClass: boolean
	alternative: { origin: Station, destination: Station } | undefined
	firstClass: { intervals: unknown, failed: boolean, candidates: Connection[] }
	paid: { intervals: unknown, failed: boolean, candidates: Connection[] | null }
	alternativeDay: { intervals: unknown, error: boolean, candidates: Connection[] | null }
}

/** A choice from the class the search did NOT ask for - the comparison row's. */
const inComparisonClass = (choice: Connection, options: FareOptions): boolean =>
	choice.firstClass === true && !options.firstClass

/** The choice's own request has not answered yet, so it cannot be ruled out. */
const separateSelectionPending = (choice: Connection, sources: SeparateSources): boolean => {
	if (inComparisonClass(choice, sources.options)) {
		return sources.compareFirstClass && sources.firstClass.intervals === null && !sources.firstClass.failed
	}
	if (choice.endpoints === undefined) {
		return sources.options.deutschlandTicketOnly && sources.paid.intervals === null && !sources.paid.failed
	}
	return sources.alternative !== undefined && sources.alternativeDay.intervals === null && !sources.alternativeDay.error
}

/** The choice's own request still offers it under the list's filters. */
const separateSelectionAvailable = (choice: Connection, sources: SeparateSources): boolean => {
	if (inComparisonClass(choice, sources.options)) {
		return sources.firstClass.candidates.some(candidate => samePhysicalConnection(candidate, choice))
	}
	if (choice.endpoints === undefined) {
		return sources.paid.candidates?.some(candidate => samePhysicalConnection(candidate, choice)) === true
	}
	const { alternative, alternativeDay } = sources
	return alternative !== undefined && alternativeDay.candidates !== null &&
		sameEndpoints(choice.endpoints, alternative) &&
		alternativeDay.candidates.some(candidate => isCompleteSameTrain(candidate, choice))
}

/** A first-class choice's fare as its ladder proves it, and whether that leaves it a price at all. */
const verifiedSelection = (
	selected: Connection | null,
	raw: Connection | null,
	existingTicket: ExistingTicket | undefined,
	fareContext: FareContext,
): { refreshed: Connection | null, fareCannotRemain: boolean } => {
	if (!raw || isInspectableFlix(raw)) {
		return { refreshed: null, fareCannotRemain: false }
	}
	const fare = ladderFare(raw, fareContext)
	const price = ladderTotal(fare, fare.verification === false ? raw.price ?? null : null)
	return { refreshed: repricedSelection(selected, raw, price), fareCannotRemain: !existingTicket && price === null }
}

/**
 * What the default choice should become, or undefined to leave it.
 *
 * The train the calendar was quoting is chosen for the traveller - and re-picked
 * when a filter, the outbound train or a verified fare rules the current choice
 * out.
 */
export const nextSelection = (state: {
	fareCannotRemain: boolean
	refreshed: Connection | null
	selected: Connection | null
	stale: boolean
	primaryNeedsReplacement: boolean
	tripChosen: boolean
	dayEmpty: boolean
	recommended: Connection | null
}): Connection | null | undefined => {
	if (state.fareCannotRemain) {
		return null
	}
	if (state.refreshed) {
		return state.refreshed
	}
	const settled = state.selected !== null && !state.stale && !state.primaryNeedsReplacement
	/*
	 * A chosen competing departure counts as a choice.
	 *
	 * Without this the two selections fight: picking an operator row clears
	 * the DB one, this effect sees "nothing chosen" and re-picks a DB train,
	 * and re-picking a DB train clears the operator row. The tap then appears
	 * to do nothing at all - which is exactly what it did before this line.
	 */
	if (settled || state.tripChosen || state.dayEmpty) {
		return undefined
	}
	// Nothing left to fall back on - better an empty choice the summary can
	// name than a train that is no longer on offer.
	return state.recommended ?? (state.stale ? null : undefined)
}

/** The search's top fare turned out an upgrade, and the chosen one is it at a total that changed. */
const primaryNeedsReplacement = (
	choice: Connection,
	search: { primary: Connection | null, upgradeOffer: FareOffer | null, recommended: Recommendation },
): boolean => {
	const { primary, upgradeOffer, recommended } = search
	if (choice.firstClass !== true || upgradeOffer === null || !primary || !recommended) {
		return false
	}
	return samePhysicalConnection(choice, primary) && !sameFare(choice, recommended.connection)
}

export interface SelectionState {
	matchesSelected: (candidate: Connection) => boolean
	selectedListKey: string | null
	selectedRawConnection: Connection | null
	stale: boolean
	refreshed: Connection | null
	fareCannotRemain: boolean
	primaryNeedsReplacement: boolean
	replacementTrip: OperatorTrip | null
}

export interface SelectionInput {
	selected: Connection | null
	existingTicket: ExistingTicket | undefined
	options: FareOptions
	all: Connection[]
	usable: (connection: { departure: string }) => boolean
	sources: SeparateSources
	fareContext: FareContext
	search: { primary: Connection | null, upgradeOffer: FareOffer | null, recommended: Recommendation }
	listedTrips: OperatorTrip[]
	operators: OperatorProvider[]
}

/**
 * Whether the choice can no longer stand: no longer offered, or leaving before
 * the cutoff.
 *
 * Selections from comparison requests do not belong in the searched-class
 * list. Validate each against the filtered result of its own request instead;
 * mixing it into `all` would rank, count and filter a first-class fare as if it
 * were second class.
 */
const isStale = (selected: Connection, listedSelection: Connection | null, input: SelectionInput): boolean => {
	const stillOffered = loadedSeparately(selected, input.options)
		? separateSelectionPending(selected, input.sources) || separateSelectionAvailable(selected, input.sources)
		: listedSelection !== null
	return !stillOffered || !input.usable(selected)
}

/** Where the choice stands in this day's list, and whether it has to change. */
export const selectionState = (input: SelectionInput): SelectionState => {
	const { selected } = input
	const matchesSelected = (candidate: Connection): boolean =>
		selected !== null && sameChoice(candidate, selected)
	const listedSelection = selected ? input.all.find(matchesSelected) ?? null : null
	const selectedRawConnection = !input.existingTicket && input.options.firstClass ? listedSelection : null
	return {
		matchesSelected,
		selectedListKey: selected ? connectionKey(listedSelection ?? selected) : null,
		selectedRawConnection,
		stale: selected !== null && isStale(selected, listedSelection, input),
		...verifiedSelection(selected, selectedRawConnection, input.existingTicket, input.fareContext),
		primaryNeedsReplacement: selected !== null && primaryNeedsReplacement(selected, input.search),
		replacementTrip: selected === null
			? null
			: input.listedTrips.find(trip => tripMatchesConnection(input.operators, trip, selected)) ?? null,
	}
}
