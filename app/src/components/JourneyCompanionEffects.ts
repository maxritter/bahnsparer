// Small screen-level effects of the journey companion: resetting per-legs
// state, reporting the live arrival, sharing it and Android Back.

import { useCallback, useEffect, useState } from 'react'
import { openShareSheet, shareArrival, type ShareOutcome } from '../lib/share.js'
import type { Leg } from '../lib/types.js'
import type { FinalFacts } from './JourneyCompanionModel.js'

/**
 * Live state belongs to the legs it was resolved for. When the journey
 * adopts an alternative the legs change under the same screen - the reminder
 * must survive that (it follows the new arrival by itself), the runs,
 * delays and rescue results must not.
 */
export const useLegsReset = (legs: Leg[], reset: () => void): void => {
	const [liveFor, setLiveFor] = useState(legs)
	if (liveFor !== legs) {
		setLiveFor(legs)
		reset()
	}
}

/** Reports the current live arrival, so the collapsed card can keep it (3a). */
export const useLiveArrivalReport = (
	onLiveArrival: ((arrival: string, delayMin: number | null) => void) | undefined,
	facts: FinalFacts,
): void => {
	const { finalArrival, hasLiveArrival, finalCancelled, destinationDelay } = facts
	useEffect(() => {
		if (!onLiveArrival || !finalArrival || !hasLiveArrival || finalCancelled) {
			return
		}
		onLiveArrival(finalArrival, destinationDelay)
	}, [onLiveArrival, finalArrival, hasLiveArrival, finalCancelled, destinationDelay])
}

/** Shares the expected arrival, remembering how the last share went for the label. */
export const useArrivalShare = (legs: Leg[], facts: FinalFacts) => {
	const [outcome, setOutcome] = useState<ShareOutcome | null>(null)
	const { finalLeg, finalArrival } = facts
	const finalRunLine = facts.finalRun?.line
	const sendArrival = useCallback(async () => {
		const firstLeg = legs[0]
		if (!firstLeg || !finalLeg || !finalArrival) {
			return
		}
		const next = await openShareSheet(
			shareArrival(firstLeg.from, finalLeg.to, finalArrival, finalRunLine ?? finalLeg.line),
		)
		setOutcome(next)
	}, [legs, finalLeg, finalArrival, finalRunLine])
	return { outcome, sendArrival }
}

/** Lets Android Back close the reminder sheet, then the map, before the journey. */
export const useCompanionBack = ({ onRegisterBack, sheetOpen, closeSheet, mapOpen, closeMap }: {
	onRegisterBack: ((handler: (() => boolean) | null) => void) | undefined
	sheetOpen: boolean
	closeSheet: () => void
	mapOpen: boolean
	closeMap: () => void
}): void => {
	useEffect(() => {
		onRegisterBack?.(() => {
			if (sheetOpen) {
				closeSheet()
				return true
			}
			if (mapOpen) {
				closeMap()
				return true
			}
			return false
		})
		return () => onRegisterBack?.(null)
	}, [sheetOpen, mapOpen, onRegisterBack])
}
