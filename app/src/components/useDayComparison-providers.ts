import { activeOperators, scanOperatorDays } from '../lib/operator-registry.js'
import { operatorTripMatchesFilters } from '../lib/filters.js'
import { operatorTripEndpointMatch, type OperatorTrip } from '../lib/operators.js'
import { hasDeutschlandTicket, type CalendarCell } from '../lib/types.js'
import type { LoadRun } from './useDayComparison-session.js'

const PROVIDER_ERROR = 'Einige Preise weiterer Bahnen konnten nicht geladen werden.'

/** DB already has a complete fare for that day that is no dearer than the trip. */
const dbAtLeastAsCheap = (db: CalendarCell | undefined, trip: OperatorTrip): boolean =>
	typeof db?.price === 'number' && !db.partial && db.price <= trip.price

const offerProviderTrip = (run: LoadRun, returned: Map<string, CalendarCell>, day: string, trip: OperatorTrip): void => {
	if (!run.valid()) {
		return
	}
	const db = returned.get(day) ?? run.input.directions[run.leg].cells.find(cell => cell.isoDay === day)
	if (dbAtLeastAsCheap(db, trip)) {
		return
	}
	run.input.onProvider(run.leg, day, trip)
}

/** Asks the other operators for the requested days; a failed day is kept for a retry. */
export const scanProviderDays = async (run: LoadRun, returned: Map<string, CalendarCell>): Promise<void> => {
	const { input, query, from, to, providerDays } = run
	if (hasDeutschlandTicket(query.options.travellers) || providerDays.length === 0) {
		return
	}
	const providers = activeOperators({
		providers: input.operators,
		origin: from,
		destination: to,
		options: query.options,
		hidden: input.filters.hiddenOperators,
		surface: 'calendar',
	})
	const failedDays = new Set<string>()
	try {
		await scanOperatorDays(providers, providerDays, query.options, {
			signal: run.signal,
			accept: trip => operatorTripEndpointMatch(trip, from, to).comparable &&
				operatorTripMatchesFilters(trip, input.filters),
			onFailure: day => {
				if (run.valid()) {
					failedDays.add(day)
				}
			},
			onDay: (day, trip) => offerProviderTrip(run, returned, day, trip),
		})
		if (failedDays.size) {
			run.patchStatus({ error: PROVIDER_ERROR, retryProviderDays: [...failedDays] })
		}
	} catch {
		if (run.valid()) {
			run.patchStatus({ error: PROVIDER_ERROR, retryProviderDays: providerDays })
		}
	}
}
