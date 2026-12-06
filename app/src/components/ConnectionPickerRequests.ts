import { useEffect, useState, type DependencyList } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { peekFareLadder } from '../lib/first-class-fares.js'
import { foregroundPool } from '../lib/throttle.js'
import type { FareInterval, FareOffer, FareOptions } from '../lib/types.js'

export interface DayRequest {
	intervals: FareInterval[] | null
	loading: boolean
	failed: boolean
}

/**
 * Hands a request's outcome to its handlers unless the returned cancel ran
 * first - a newer run or an unmount then owns the state.
 */
export const settleWhileCurrent = <T>(request: Promise<T>, handlers: {
	answer: (value: T) => void
	failure: (error: unknown) => void
	done: () => void
}): (() => void) => {
	let cancelled = false
	const unlessCancelled = (apply: () => void): void => {
		if (!cancelled) {
			apply()
		}
	}
	void request
		.then(value => unlessCancelled(() => handlers.answer(value)))
		.catch((error: unknown) => unlessCancelled(() => handlers.failure(error)))
		.finally(() => unlessCancelled(handlers.done))
	return () => {
		cancelled = true
	}
}

/**
 * One optional day request of the opened day - the first-class comparison,
 * the paid alternative, the D-Ticket probe.
 *
 * Every run starts from no answer; a run the next one replaces, or an unmount,
 * drops its late answer. A failure is either its own state or, with
 * `emptyOnFailure`, simply a day without rows.
 */
export const useDayRequest = (
	enabled: boolean,
	load: () => Promise<FareInterval[]>,
	deps: DependencyList,
	{ initialLoading = false, emptyOnFailure = false }: { initialLoading?: boolean, emptyOnFailure?: boolean } = {},
): DayRequest => {
	const [intervals, setIntervals] = useState<FareInterval[] | null>(null)
	const [loading, setLoading] = useState(initialLoading)
	const [failed, setFailed] = useState(false)

	useEffect(() => {
		setIntervals(null)
		setFailed(false)
		if (!enabled) {
			setLoading(false)
			return
		}
		setLoading(true)
		return settleWhileCurrent(load(), {
			answer: setIntervals,
			failure: () => (emptyOnFailure ? setIntervals([]) : setFailed(true)),
			done: () => setLoading(false),
		})
		// The caller names what the request depends on; `load` is rebuilt each render.
	}, deps)

	return { intervals, loading, failed }
}

/** A fare ladder from the shared cache, or one pooled recon request for it. */
export const cachedFareLadder = (
	api: DbApi,
	token: string,
	departure: string,
	query: FareOptions,
): Promise<FareOffer[]> =>
	peekFareLadder(api, token, departure, query) ?? foregroundPool().run(() => api.fareLadder(token, departure, query))

/** The search, asked in second class without the D-Ticket restriction. */
export const secondClassQuery = (options: FareOptions): FareOptions =>
	({ ...options, firstClass: false, deutschlandTicketOnly: false })
