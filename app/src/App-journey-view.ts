import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Tab } from './components/NavBar.js'
import {
	isCancelledDbBooking, journeyStatus, trackedJourneyLegs, travelDayCompanionJourney, type TrackedJourney,
} from './lib/journeys.js'

interface CompanionGate {
	activeJourneyId: string | null
	journeyFocusId: string | null
	companionDismissedId: string | null
}

/** Whether Fahrten may open the travel day's companion by itself right now. */
const mayAutoOpenCompanion = ({ activeJourneyId, journeyFocusId, companionDismissedId }: CompanionGate): boolean =>
	// A tapped claim notification owns the tab until the traveller moves on, and
	// closing a notification's journey must not open another ride underneath.
	activeJourneyId === null && journeyFocusId === null && companionDismissedId === null

type LiveArrivals = Record<string, { arrival: string, delayMin: number | null }>

/** The map with one journey's latest live arrival, unchanged when nothing moved. */
const withLiveArrival = (current: LiveArrivals, id: string, arrival: string, delayMin: number | null): LiveArrivals => (
	current[id]?.arrival === arrival && current[id]?.delayMin === delayMin
		? current
		: { ...current, [id]: { arrival, delayMin } })

/** The travel day's journey Fahrten should open by itself, or null to leave it closed. */
const companionToOpen = (tab: Tab, gate: CompanionGate, journeys: TrackedJourney[]): string | null => {
	if (tab !== 'journeys' || !mayAutoOpenCompanion(gate)) {
		return null
	}
	return travelDayCompanionJourney(journeys, Date.now())?.id ?? null
}

/** Which journey Fahrten opens, focuses or edits, and the live companion's state. */
export const useJourneyView = (journeys: TrackedJourney[], tab: Tab) => {
	const visibleJourneys = useMemo(() => journeys.filter(journey => !isCancelledDbBooking(journey)), [journeys])
	const [activeJourneyId, setActiveJourneyId] = useState<string | null>(null)
	const [ticketJourneyId, setTicketJourneyId] = useState<string | null>(null)
	const activeJourney = useMemo(
		() => journeys.find(journey => journey.id === activeJourneyId) ?? null,
		[journeys, activeJourneyId],
	)
	const ticketJourney = useMemo(
		() => journeys.find(journey => journey.id === ticketJourneyId) ?? null,
		[journeys, ticketJourneyId],
	)
	/*
	 * An explicit Einklappen/X must win over the travel-day auto-open below, or
	 * closing the companion would reopen it on the next render. The dismissal is
	 * forgotten when the traveller leaves Fahrten, so the rule stays one
	 * sentence: on the travel day, opening Fahrten opens the journey.
	 */
	const [journeyFocusId, setJourneyFocusId] = useState<string | null>(null)
	const [companionDismissedId, setCompanionDismissedId] = useState<string | null>(null)
	const companionBackRef = useRef<(() => boolean) | null>(null)
	const registerCompanionBack = useCallback((handler: (() => boolean) | null) => {
		companionBackRef.current = handler
	}, [])
	const closeCompanion = useCallback(() => {
		setCompanionDismissedId(activeJourneyId)
		setActiveJourneyId(null)
	}, [activeJourneyId])
	/** Per journey, the companion's last loaded live arrival for the collapsed card (3a). */
	const [liveArrivals, setLiveArrivals] = useState<LiveArrivals>({})
	/*
	 * 2a (2026-09 design): on the travel day, opening Fahrten opens the live
	 * companion of the day's journey by itself. The card's promise line replaces
	 * the old "Begleiten" button, so no tap may be required here.
	 */
	useEffect(() => {
		if (tab !== 'journeys') {
			setCompanionDismissedId(null)
		}
		const candidate = companionToOpen(tab, { activeJourneyId, journeyFocusId, companionDismissedId }, journeys)
		if (candidate !== null) {
			setActiveJourneyId(candidate)
		}
	}, [tab, journeys, activeJourneyId, companionDismissedId, journeyFocusId])
	/*
	 * \u26d4 Memoised, and it is not a micro-optimisation. `trackedJourneyLegs` maps
	 * the stored legs into fresh objects, so calling it inline in the JSX handed
	 * the companion a NEW array on every App render - which changed its `refresh`
	 * callback identity, tore down and restarted the 30 s poll, and fired another
	 * `resolveJourneyLive` (one Vendo request per leg) each time. It also defeated
	 * the transfer-probability memo that exists precisely so the live poll does
	 * not re-walk the delay table.
	 */
	const activeJourneyLegs = useMemo(
		() => (activeJourney ? trackedJourneyLegs(activeJourney) : []),
		[activeJourney],
	)
	// The booked route once the journey follows an adopted alternative, so the
	// companion can show the booked arrival and re-open the original change.
	const activeJourneyBookedLegs = useMemo(
		() => (activeJourney?.bookedLegs
			? trackedJourneyLegs({ ...activeJourney, legs: activeJourney.bookedLegs })
			: undefined),
		[activeJourney],
	)
	/** Records the companion's latest live arrival, keeping the map when nothing changed. */
	const recordLiveArrival = useCallback((id: string, arrival: string, delayMin: number | null) => {
		setLiveArrivals(current => withLiveArrival(current, id, arrival, delayMin))
	}, [])
	return {
		visibleJourneys, activeJourney, activeJourneyLegs, activeJourneyBookedLegs, setActiveJourneyId,
		ticketJourney, ticketJourneyId, setTicketJourneyId, journeyFocusId, setJourneyFocusId,
		setCompanionDismissedId, companionBackRef, registerCompanionBack, closeCompanion,
		liveArrivals, recordLiveArrival,
	}
}

export type JourneyView = ReturnType<typeof useJourneyView>

/** The journeys the Fahrten tab badge counts: booked or running, not cancelled. */
export const upcomingJourneyCount = (journeys: TrackedJourney[], now: number): number =>
	journeys.filter(journey =>
		!isCancelledDbBooking(journey) &&
		['gebucht', 'laeuft'].includes(journeyStatus(journey, now))).length
