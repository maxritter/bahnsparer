import { useEffect } from 'react'
import type { FlowStepRef } from './TripFlowTypes.js'

/**
 * Side by side, one leg's Tag and Zug are one screen (2026-08 design, D1).
 * The DAY step is that screen; a Zug step that follows a day step folds
 * back onto it. Only ever backwards, so Android Back never bounces forward.
 */
export const useWideFold = ({ wide, current, previous, step, onStep }: {
	wide: boolean
	current: FlowStepRef
	previous: FlowStepRef | undefined
	step: number
	onStep: (step: number) => void
}): void => {
	useEffect(() => {
		if (!wide || current.kind !== 'zug' || previous?.kind !== 'day') {
			return
		}
		if (previous.legIndex === current.legIndex) {
			onStep(step - 1)
		}
	}, [wide, current, previous, step, onStep])
}

/** Counts a completed, reviewable summary once per search run. */
export const useReviewMilestone = ({ active, id, onReviewMilestone }: {
	active: boolean
	id: number | undefined
	onReviewMilestone: ((id: number) => void) | undefined
}): void => {
	useEffect(() => {
		if (!active || id === undefined || !onReviewMilestone) {
			return
		}
		const timer = setTimeout(() => {
			// A dialog opened during the pause owns attention; a later completed
			// search is a better rating moment than competing with it.
			if (document.querySelector('dialog[open]')) {
				return
			}
			onReviewMilestone(id)
		}, 2000)
		return () => clearTimeout(timer)
	}, [active, onReviewMilestone, id])
}
