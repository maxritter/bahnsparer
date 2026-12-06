// The feeder fact the claim card lists and `shareClaimFacts` sends, worded
// once for both. UI and share only; the runner reads `journey-separate-claim.ts`.

import { delayLabel, formatClock } from './filters.js'
import { separateTicketDelay, type SeparateTicketDelay } from './journey-separate-claim.js'
import type { TrackedJourney } from './journeys.js'

/** "13:01 Uhr \u00b7 +25 min", or "nicht erfasst". */
export const feederArrivalText = (separate: SeparateTicketDelay): string => {
	const arrival = separate.feeder.actualArrival
	return arrival === null
		? 'nicht erfasst'
		: `${formatClock(arrival)} Uhr \u00b7 +${delayLabel(separate.feederDelayMin ?? 0)}`
}

/** "RE 4 an Nuernberg Hbf: 13:01 Uhr \u00b7 +25 min" for a separate-ticket trip, else null. */
export const separateFactLine = (journey: TrackedJourney): string | null => {
	const separate = separateTicketDelay(journey)
	return separate ? `${separate.feeder.line} an ${separate.feeder.to}: ${feederArrivalText(separate)}` : null
}
