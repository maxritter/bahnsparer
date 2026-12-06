import { canRetainDeutschlandTicketCoverage } from '../lib/dticket.js'
import { formatEuro } from '../lib/filters.js'
import { operatorTripEndpointMatch, type OperatorTrip } from '../lib/operators.js'
import { operatorTripConnection } from '../lib/operator-trip-connection.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import { withDeadline } from '../lib/request-policy.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { Connection, FareOptions, Station } from '../lib/types.js'
import { errorOf, type Async } from './TripPanels.js'

/** One leg as this step needs it: where it goes, when, and on which train. */
export interface SummaryLeg {
	key: 'outbound' | 'inbound'
	origin: Station
	destination: Station
	isoDay: string
	/** The chosen DB train, or null when none was chosen for this leg. */
	connection: Connection | null
	/**
	 * The chosen competing departure, when the traveller picked one instead.
	 *
	 * Never set alongside `connection` - a leg is bought from one vendor, and
	 * holding both would let this step show a total nobody can pay in one
	 * checkout.
	 */
	operatorTrip?: OperatorTrip
	/** The day's own price, so a leg without a chosen train still shows one. */
	dayPrice: number | null
}

export const LABELS = { outbound: 'Hinfahrt', inbound: 'R\u00fcckfahrt' } as const

/*
 * The last guarantee that no Sparcheck row stays on "wird gepr\u00fcft". Every
 * request already has a deadline and paced retries (request-policy.ts), which
 * bounds one request at about 64 s; a check still open after 90 s is waiting on
 * something else and settles as "konnte nicht gepr\u00fcft werden". Split-Tickets
 * is exempt: it shows its own progress and may wait for pool tokens legitimately.
 */
export const CHECK_DEADLINE_MS = 90_000
/** DB's Deutschlandticket page: price, validity and cancellation. Checked 2026-09-29. */
export const DEUTSCHLANDTICKET_URL = 'https://www.bahn.de/angebot/regio/deutschland-ticket'
export const withinCheckDeadline = <T,>(work: Promise<T>): Promise<T> =>
	withDeadline(work, CHECK_DEADLINE_MS, () => new Error(`Sparcheck still open after ${CHECK_DEADLINE_MS / 1000} s`))

/** The scheme of an in-app provider checkout, as opposed to a plain web link. */
export const SELLER_CHECKOUT_SCHEME = 'bahnsparer-seller:'
export const RETRY_LABEL = 'Erneut pr\u00fcfen'
export const FAILED_RESULT = 'konnte nicht gepr\u00fcft werden'

export const EMPTY_RESERVATION_REGISTRY: ReservationProviderRegistry = {
	providers: [],
	currencyConverter: { toEuro: async () => null },
}
export const EMPTY_SELLER_REGISTRY: SellerQuoteRegistry = {
	providers: [],
	aliases: () => [],
	rates: {
		rates: async () => ({ kind: 'failure', failure: { code: 'network', retryable: true } }),
		toApproximateEur: async () => null,
		savingAgainstEuro: async () => null,
	},
	checkout: null,
}

/** A check that has not answered yet. */
export const isPending = (state: { kind: string }): boolean =>
	state.kind === 'idle' || state.kind === 'loading'

/** An amount as the provider states it: whole numbers bare, cents with a comma. */
export const plainAmount = (amount: number): string => Number.isInteger(amount)
	? String(amount)
	: amount.toFixed(2).replace('.', ',')

/** Euro in the app's format, any other currency as the provider states it. */
export const moneyIn = (amount: number, currency: string): string => currency === 'EUR'
	? `${formatEuro(amount)} \u20ac`
	: `${plainAmount(amount)} ${currency}`

/**
 * Run one check and settle its state: ready with a value, none without one,
 * error when it threw. Returns the value for a caller that chains on it.
 */
export const settle = async <T,>(
	work: () => Promise<T | null>,
	set: (state: Async<T>) => void,
): Promise<T | null> => {
	try {
		const value = await work()
		set(value ? { kind: 'ready', value } : { kind: 'none' })
		return value
	} catch (error) {
		set({ kind: 'error', message: errorOf(error) })
		return null
	}
}

export const safeDeutschlandTicketConnection = (connection: Connection | null): Connection | null => {
	if (!connection?.deutschlandTicketCovered || canRetainDeutschlandTicketCoverage(connection)) {
		return connection
	}
	return {
		...connection,
		price: connection.deutschlandTicketReferencePrice ?? null,
		deutschlandTicketCovered: false,
	}
}

export const trackingConnection = (leg: SummaryLeg): Connection | null => {
	if (leg.connection) {
		return leg.connection
	}
	if (!leg.operatorTrip ||
		!operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination).comparable) {
		return null
	}
	return operatorTripConnection(leg.operatorTrip)
}

/** The options in the given class; the D-Ticket-only filter exists in second class alone. */
export const withFirstClass = (options: FareOptions, firstClass: boolean): FareOptions => {
	if (firstClass === options.firstClass) {
		return options
	}
	return {
		...options,
		firstClass,
		deutschlandTicketOnly: firstClass ? false : options.deutschlandTicketOnly,
	}
}

export const connectionFareOptions = (
	options: FareOptions,
	connection: Connection | null,
): FareOptions => withFirstClass(options, connection?.firstClass ?? options.firstClass)

/** Train legs only: a walk between platforms is not a train. */
export const trainCount = (connection: Connection): number =>
	connection.legs.filter(one => one.product !== 'WALK').length

/** Whether an operator trip runs between the leg's own stations. */
export const operatorTripComparable = (leg: SummaryLeg): boolean => leg.operatorTrip !== undefined &&
	operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination).comparable
