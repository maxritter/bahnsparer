import { activeOperators, scanOperatorDays } from '../lib/operator-registry.js'
import { operatorTripEndpointMatch } from '../lib/operators.js'
import { hasDeutschlandTicket, type CalendarCell } from '../lib/types.js'
import type { LoadRun } from './useDayComparison-session.js'

const PROVIDER_ERROR = 'Einige Preise weiterer Bahnen konnten nicht geladen werden.'

/** Asks the other operators for the requested days; a failed day is kept for a retry. */
export const scanProviderDays = async (run: LoadRun, _returned: Map<string, CalendarCell>): Promise<void> => {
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
			accept: trip => operatorTripEndpointMatch(trip, from, to).comparable,
			onFailure: day => {
				if (run.valid()) {
					failedDays.add(day)
				}
			},
			onDayTrips: (day, trips, providerId) => {
				if (run.valid()) {
					run.input.onProvider(run.leg, day, trips, providerId)
				}
			},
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
