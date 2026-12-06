import { useMemo, type ReactNode } from 'react'
import { JourneyWatchContext, type JourneyWatchContextValue } from './components/JourneyWatchOffer.js'
import { todayInBerlin } from './lib/calendar.js'
import type { JourneyWatchProfile } from './lib/journey-watch.js'
import type { Watch } from './lib/types.js'
import { native } from './App-platform.js'
import { watchAddedStatus } from './App-status.js'
import type { AppUi } from './App-ui.js'
import type { WatchList } from './App-watches.js'

export interface JourneyWatchSource {
	ui: AppUi
	watchList: WatchList
	watches: Watch[]
	profile: JourneyWatchProfile
	queueReview: () => void
}

/**
 * Lets the Fahrten cards create a weekly alert from a travelled journey.
 *
 * The watch is saved like any other and Preise opens on it. No check runs on
 * creation: the alert spends requests only in the background run, the same
 * budget as a weekday alert made by hand.
 */
export const JourneyWatchProvider = ({ source, children }: { source?: JourneyWatchSource, children: ReactNode }) => {
	const value = useMemo<JourneyWatchContextValue | null>(() => {
		if (!source) {
			return null
		}
		const { ui, watchList, watches, profile, queueReview } = source
		return {
			profile,
			native,
			today: todayInBerlin(),
			onCreate: async (watch: Watch) => {
				await ui.askForNotifications(ui.permission)
				await watchList.persistWatches([...watches, watch])
				ui.leaveTo('alerts')
				ui.focusWatch(watch.id, '', 'card')
				ui.setStatus(watchAddedStatus(1, false))
				queueReview()
			},
		}
	}, [source])
	return <JourneyWatchContext.Provider value={value}>{children}</JourneyWatchContext.Provider>
}
