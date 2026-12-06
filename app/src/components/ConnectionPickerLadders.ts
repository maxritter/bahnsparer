import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { invalidateFareLadder } from '../lib/first-class-fares.js'
import type { Connection, FareOffer, FareOptions } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { cheapestCompleteSecondClassFare, pricedState, withoutKey } from './ConnectionPickerFares.js'
import { cachedFareLadder, secondClassQuery } from './ConnectionPickerRequests.js'
import { errorOf, type Async } from './TripPanels.js'

export type FareStates = Record<string, Async<number>>
export type SetFareStates = Dispatch<SetStateAction<FareStates>>
export type Ladders = Record<string, Async<FareOffer[]>>
/** Requests already on their way, by request key; mutated synchronously, unlike state. */
export type InFlight = RefObject<Record<string, true>>

export interface FareLadders {
	ladders: Ladders
	setLadders: Dispatch<SetStateAction<Ladders>>
	inFlight: InFlight
	loadLadder: (connection: Connection, force?: boolean) => Promise<void>
	retryLadder: (connection: Connection) => void
}

/** The fare ladders the opened day has asked recon for, by connection key. */
export const useFareLadders = (api: DbApi, options: FareOptions): FareLadders => {
	const [ladders, setLadders] = useState<Ladders>({})
	// Two fast taps both read the same state snapshot, so a state check cannot
	// stop the second request. A ref is mutated synchronously and can.
	const inFlight = useRef<Record<string, true>>({})

	const loadLadder = async (connection: Connection, force = false): Promise<void> => {
		const key = connectionKey(connection)
		const requestKey = `ladder:${key}`
		const token = connection.refreshToken
		if (!token || inFlight.current[requestKey] || (!force && ladders[key])) {
			return
		}
		// The class the connection was PRICED in, which is not always the class
		// the search asked for: the first-class comparison row lives in a
		// second-class list, and asking recon for its second-class fares would
		// return a ladder that has nothing to do with the price on the row.
		const query = { ...options, firstClass: connection.firstClass ?? options.firstClass }
		if (force) {
			invalidateFareLadder(api, token, connection.departure, query)
		}
		inFlight.current[requestKey] = true
		setLadders(current => ({ ...current, [key]: { kind: 'loading' } }))
		try {
			const offers = await cachedFareLadder(api, token, connection.departure, query)
			setLadders(current => ({
				...current,
				[key]: offers.length ? { kind: 'ready', value: offers } : { kind: 'none' },
			}))
		} catch (error) {
			setLadders(current => ({ ...current, [key]: { kind: 'error', message: errorOf(error) } }))
		}
	}
	const retryLadder = (connection: Connection): void => {
		delete inFlight.current[`ladder:${connectionKey(connection)}`]
		void loadLadder(connection, true)
	}

	return { ladders, setLadders, inFlight, loadLadder, retryLadder }
}

export interface BaseFares {
	firstClassBaseFares: FareStates
	setFirstClassBaseFares: SetFareStates
	upgradeBaseFares: FareStates
	setUpgradeBaseFares: SetFareStates
	baseFareAttempt: number
	requestBaseFare: (connection: Connection, token: string, key: string, requestKey: string, setFares: SetFareStates) => void
	retryBaseFare: (connection: Connection, key: string, requestKey: string, setFares: SetFareStates) => void
}

/** The whole second-class tickets that first-class upgrades need, asked for and retried. */
export const useBaseFares = (api: DbApi, options: FareOptions, hasBahnCard: boolean, inFlight: InFlight): BaseFares => {
	const [firstClassBaseFares, setFirstClassBaseFares] = useState<FareStates>({})
	const [upgradeBaseFares, setUpgradeBaseFares] = useState<FareStates>({})
	const [baseFareAttempt, setBaseFareAttempt] = useState(0)

	/** The cheapest whole second-class ticket an upgrade's train needs, kept under `key`. */
	const requestBaseFare = (
		connection: Connection,
		token: string,
		key: string,
		requestKey: string,
		setFares: SetFareStates,
	): void => {
		inFlight.current[requestKey] = true
		setFares(current => ({ ...current, [key]: { kind: 'loading' } }))
		void cachedFareLadder(api, token, connection.departure, secondClassQuery(options))
			.then(offers => {
				setFares(current => ({ ...current, [key]: pricedState(cheapestCompleteSecondClassFare(offers, hasBahnCard)) }))
			})
			.catch(error => {
				setFares(current => ({ ...current, [key]: { kind: 'error', message: errorOf(error) } }))
			})
			.finally(() => {
				delete inFlight.current[requestKey]
			})
	}

	/** Forgets a failed or missing second-class base fare and asks for it again. */
	const retryBaseFare = (
		connection: Connection,
		key: string,
		requestKey: string,
		setFares: SetFareStates,
	): void => {
		if (connection.refreshToken) {
			invalidateFareLadder(api, connection.refreshToken, connection.departure, secondClassQuery(options))
		}
		delete inFlight.current[requestKey]
		setFares(current => withoutKey(current, key))
		setBaseFareAttempt(current => current + 1)
	}

	return {
		firstClassBaseFares,
		setFirstClassBaseFares,
		upgradeBaseFares,
		setUpgradeBaseFares,
		baseFareAttempt,
		requestBaseFare,
		retryBaseFare,
	}
}
