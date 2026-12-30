import { activeOperators, scanOperatorDays } from './lib/operator-registry.js'
import { operatorTripMatchesFilters } from './lib/filters.js'
import { cheapestTrip, operatorTripEndpointMatch } from './lib/operators.js'
import { hasDeutschlandTicket, type CalendarCell, type FareOptions } from './lib/types.js'
import { userErrorMessage } from './lib/user-error.js'
import { dbFareWins, noPriceStatus, providerFareStatus, withOperatorFares } from './App-search.js'
import type { CompletedLeg, SearchContext } from './App-search-runner.js'

type OperatorDirection = CompletedLeg & { active: ReturnType<typeof activeOperators> }

/** Each scanned direction with the operators that may price it; none with a Deutschlandticket. */
export const operatorDirectionsOf = (
	completed: CompletedLeg[], searchOptions: FareOptions, { operators, search }: SearchContext,
): OperatorDirection[] => {
	if (searchOptions.deutschlandTicketOnly || hasDeutschlandTicket(searchOptions.travellers)) {
		return []
	}
	return completed.map(direction => ({
		...direction,
		active: activeOperators({
			providers: operators,
			origin: direction.from,
			destination: direction.to,
			options: searchOptions,
			hidden: search.filters.hiddenOperators,
			surface: 'calendar',
		}),
	})).filter(direction => direction.active.length > 0)
}

/** What the operator pass needs once the DB scan is done. */
interface OperatorPass {
	directions: OperatorDirection[]
	searchOptions: FareOptions
	signal: { aborted: boolean }
	priced: number
	errors: unknown[]
	context: SearchContext
}

const scanOperatorDirection = async (pass: OperatorPass, direction: OperatorDirection, providerDays: Set<string>): Promise<void> => {
	const { signal } = pass
	const cells = new Map(direction.cells.map((cell: CalendarCell) => [cell.isoDay, cell]))
	const days = direction.cells
		.filter((cell: CalendarCell) => !cell.past && !cell.skipped)
		.map((cell: CalendarCell) => cell.isoDay)
	try {
		await scanOperatorDays(direction.active, days, pass.searchOptions, {
			signal,
			accept: trip => operatorTripEndpointMatch(trip, direction.from, direction.to).comparable,
			onDayTrips: (isoDay, trips, providerId) => {
				if (signal.aborted) {
					return
				}
				pass.context.search.setOperatorFares(withOperatorFares(direction.key, isoDay, trips, providerId))
				const activeFilters = pass.context.search.filtersRef.current
				const best = cheapestTrip(trips.filter(trip =>
					!activeFilters.hiddenOperators.includes(trip.providerId) &&
					operatorTripMatchesFilters(trip, activeFilters)))
				// A complete DB fare wins ties. A partial or absent DB fare
				// cannot hide a complete provider-only journey.
				if (best && !dbFareWins(cells.get(isoDay), best)) {
					providerDays.add(`${direction.key}:${isoDay}`)
				}
			},
		})
	} catch {
		// Markers stay off. The calendar is unaffected.
	}
}

/*
 * Other railways, after DB but also on days DB did not price.
 *
 * Deliberately not awaited by the search: the fare calendar is the answer the
 * traveller asked for, and it must not wait on a second API - nor go down
 * with it, which is why every direction sits inside a catch that simply
 * leaves the markers off.
 */
export const runOperatorPass = async (pass: OperatorPass): Promise<void> => {
	const providerDays = new Set<string>()
	for (const direction of pass.directions) {
		await scanOperatorDirection(pass, direction, providerDays)
	}
	if (pass.signal.aborted || pass.priced > 0) {
		return
	}
	const { setError, setStatus, search } = pass.context
	if (providerDays.size > 0) {
		setError(null)
		setStatus(providerFareStatus(providerDays.size))
		return
	}
	setStatus(noPriceStatus(search.outboundWindow))
	if (pass.errors.length > 0) {
		setError(userErrorMessage(pass.errors[0]))
	}
}
