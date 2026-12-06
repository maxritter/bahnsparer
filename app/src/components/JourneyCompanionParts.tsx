// The delay chip shared by the companion's legs list (JourneyCompanionLegs.tsx)
// and the train map (JourneyTrainMapView.tsx).

import { delayLabel } from '../lib/filters.js'

export const DelayChip = ({ min }: { min: number }) => {
	if (min < 1) {
		return null
	}
	// Hours once the delay passes one (tester request, 2026-08-20).
	return <span className="jc-delay">+{delayLabel(min)}</span>
}
