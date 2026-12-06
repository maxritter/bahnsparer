import type { DbApi } from './db-api.js'
import type { Connection, FareOffer, FareOptions } from './types.js'
import { cachedFareLadder, hasFreshFareLadder } from './first-class-fares-quotes.js'

export type FareQuery = (connection: Connection, firstClass: boolean) => Promise<FareOffer[] | null>

export type QueryControls = {
	active: () => boolean
	budget: { remaining: number }
	schedule?: <T>(request: () => Promise<T>) => Promise<T>
	pace?: () => Promise<void>
}

const isRateLimitError = (error: unknown): boolean => error instanceof Error && error.name === 'RateLimitError'

/** Spend one budget token unless the quote is already cached. */
const claimRequest = (fresh: boolean, budget: { remaining: number }): boolean => {
	if (fresh) {
		return true
	}
	if (budget.remaining <= 0) {
		return false
	}
	budget.remaining--
	return true
}

const requestUncachedQuote = async (
	request: () => Promise<FareOffer[]>,
	{ active, schedule, pace }: QueryControls,
): Promise<FareOffer[] | null> => {
	if (schedule) {
		return schedule(request)
	}
	if (pace) {
		await pace()
	}
	return active() ? request() : null
}

export const createFareQuery = (api: DbApi, options: FareOptions, controls: QueryControls): FareQuery =>
	async (connection, firstClass) => {
		const token = connection.refreshToken
		if (!token || !controls.active()) {
			return null
		}
		const config = { ...options, firstClass, deutschlandTicketOnly: false }
		const fresh = hasFreshFareLadder(api, token, connection.departure, config)
		if (!claimRequest(fresh, controls.budget)) {
			return null
		}
		const request = () => cachedFareLadder(api, token, connection.departure, config)
		try {
			return await (fresh ? request() : requestUncachedQuote(request, controls))
		}
		catch (error) {
			if (isRateLimitError(error)) {
				throw error
			}
			return null
		}
	}
