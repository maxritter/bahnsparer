import { useEffect } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { peekFareLadder } from '../lib/first-class-fares.js'
import type { ExistingTicket } from '../lib/journeys.js'
import { foregroundPool } from '../lib/throttle.js'
import type { Connection, FareInterval, FareOptions } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { deferredFareKey, hasCheckedQuote } from './ConnectionPickerDays.js'
import {
	cheapestCompleteFare, includedSecondClassFare, pricedState, upgradeOnlyFrom,
} from './ConnectionPickerFares.js'
import type { BaseFares, FareLadders, FareStates, SetFareStates } from './ConnectionPickerLadders.js'
import { errorOf } from './TripPanels.js'

/*
 * Ask DB for the fares it withheld from the day response - one recon per
 * unpriced journey, for the opened day only, through the session pool like
 * every other foreground request (`bahnsparer-db-api.md`). The ladder recon
 * returns is the one the row's "Alle Tarife" and the booking step would ask
 * for again, so it is kept under the row's priced key.
 */
export const useDeferredFareRequests = ({
	api, options, hasBahnCard, existingTicket, baseIntervals, usable, deferredFares, setDeferredFares, ladders,
}: {
	api: DbApi
	options: FareOptions
	hasBahnCard: boolean
	existingTicket: ExistingTicket | undefined
	baseIntervals: FareInterval[]
	usable: (connection: { departure: string }) => boolean
	deferredFares: FareStates
	setDeferredFares: SetFareStates
	ladders: FareLadders
}): void => {
	const { inFlight, setLadders } = ladders
	const requestDeferredFare = (connection: Connection, key: string, token: string): void => {
		inFlight.current[`deferred:${key}`] = true
		setDeferredFares(current => ({ ...current, [key]: { kind: 'loading' } }))
		const firstClass = connection.firstClass ?? options.firstClass
		void foregroundPool().run(() => api.fareLadder(
			token,
			connection.departure,
			{ ...options, firstClass, deutschlandTicketOnly: false },
		))
			.then(offers => {
				const price = cheapestCompleteFare(offers, firstClass, hasBahnCard)
				setDeferredFares(current => ({ ...current, [key]: pricedState(price) }))
				if (price !== null) {
					setLadders(current => ({
						...current,
						[connectionKey({ ...connection, price })]: { kind: 'ready', value: offers },
					}))
				}
			})
			.catch(error => {
				setDeferredFares(current => ({ ...current, [key]: { kind: 'error', message: errorOf(error) } }))
			})
			.finally(() => {
				delete inFlight.current[`deferred:${key}`]
			})
	}
	const deferredFareAsked = (key: string): boolean =>
		deferredFares[key] !== undefined || inFlight.current[`deferred:${key}`] === true
	useEffect(() => {
		if (existingTicket || options.deutschlandTicketOnly) {
			return
		}
		for (const connection of baseIntervals.flatMap(interval => interval.connections)) {
			const key = deferredFareKey(connection)
			const token = connection.refreshToken
			if (key !== null && token && usable(connection) && !deferredFareAsked(key)) {
				requestDeferredFare(connection, key, token)
			}
		}
		// `requestDeferredFare` is recreated each render and only issues the request.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [api, baseIntervals, deferredFares, existingTicket, hasBahnCard, options, usable])
}

/** Adopts the regional proof another view already cached for this day's rows. */
export const useCachedLadderAdoption = (
	api: DbApi,
	listIntervals: FareInterval[],
	options: FareOptions,
	all: Connection[],
	loadLadder: (connection: Connection) => Promise<void>,
): void => {
	useEffect(() => {
		if (!options.firstClass) {
			return
		}
		for (const connection of all) {
			if (hasCachedLadder(api, connection, options)) {
				void loadLadder(connection)
			}
		}
		// Only already cached regional proof is adopted; this effect never asks for another tariff.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [api, listIntervals, options])
}

/** A checked quote whose ladder the shared cache already holds. */
const hasCachedLadder = (api: DbApi, connection: Connection, options: FareOptions): boolean => {
	const token = connection.refreshToken
	if (!token || !hasCheckedQuote(connection)) {
		return false
	}
	const query = { ...options, firstClass: connection.firstClass ?? options.firstClass }
	return peekFareLadder(api, token, connection.departure, query) !== null
}

/*
 * Under the Flexpreis order every visible DB row needs its ladder - one
 * recon request per row, through the session pool, cached by refresh token
 * for the rest of this day view. Foreground only; the calendar and the
 * background runner never ask for it.
 */
export const useFlexpreisLadders = (
	sort: string,
	rows: Connection[],
	loadLadder: (connection: Connection) => Promise<void>,
): void => {
	useEffect(() => {
		if (sort !== 'flexpreis') {
			return
		}
		for (const connection of rows) {
			void loadLadder(connection)
		}
		// `loadLadder` guards against repeats itself and is recreated every render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sort, rows])
}

/** Asks again for a row's missing price: its second-class base when it is an upgrade, its ladder otherwise. */
export const rowPriceRetry = (
	fareLadders: FareLadders,
	baseFares: BaseFares,
	hasBahnCard: boolean,
) => (connection: Connection): void => {
	const key = connectionKey(connection)
	const ladder = fareLadders.ladders[key]
	const upgradeOnly = upgradeOnlyFrom(ladder, connection, hasBahnCard)
	if (upgradeOnly === true && includedSecondClassFare(ladder, hasBahnCard) === null) {
		baseFares.retryBaseFare(connection, key, `upgrade-base:${key}`, baseFares.setUpgradeBaseFares)
		return
	}
	fareLadders.retryLadder(connection)
}
