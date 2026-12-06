import { useState, type Dispatch, type SetStateAction } from 'react'
import { defaultWatchThreshold, limitFor, type WatchDay, type WatchLeg } from './WatchCta-model.js'

export interface NamedDayWatchState {
	limits: Record<string, string>
	setLimit: (leg: WatchLeg, value: string) => void
	busy: WatchLeg | null
	setBusy: Dispatch<SetStateAction<WatchLeg | null>>
	added: Set<WatchLeg>
	setAdded: Dispatch<SetStateAction<Set<WatchLeg>>>
	editing: boolean
	setEditing: Dispatch<SetStateAction<boolean>>
	/** Lays the alarm for one day at its current limit; a missing limit does nothing. */
	add: (day: WatchDay) => Promise<void>
}

/** The limits, progress and laid alarms one `NamedDayWatch` keeps for its days. */
export const useNamedDayWatchState = (
	days: WatchDay[],
	onWatch: (day: WatchDay, threshold: number) => Promise<void> | void,
): NamedDayWatchState => {
	const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(
		days.map(day => [day.leg, defaultWatchThreshold(day.price)]),
	))
	const [busy, setBusy] = useState<WatchLeg | null>(null)
	const [added, setAdded] = useState<Set<WatchLeg>>(() => new Set())
	const [editing, setEditing] = useState(false)

	const setLimit = (leg: WatchLeg, value: string): void => {
		setLimits(current => ({ ...current, [leg]: value }))
	}

	const add = async (day: WatchDay): Promise<void> => {
		const threshold = limitFor(limits, day.leg)
		if (threshold === null) {
			return
		}
		setBusy(day.leg)
		try {
			await onWatch(day, threshold)
			setAdded(current => new Set(current).add(day.leg))
		} finally {
			setBusy(null)
		}
	}

	return { limits, setLimit, busy, setBusy, added, setAdded, editing, setEditing, add }
}
