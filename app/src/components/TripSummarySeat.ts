import type { DbApi } from '../lib/db-api.js'
import {
	compareReservationPrices, quoteReservationProviders,
	type DbReservationReference, type ReservationBooking, type ReservationComparison,
	type ReservationProviderResult, type ReservationTrainQuote,
} from '../lib/reservation-providers.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { seatReservationRequests } from '../lib/seat-reservation.js'
import type { RequestPool } from '../lib/throttle.js'
import type { Connection, FareOptions } from '../lib/types.js'
import { errorOf } from './TripPanels.js'
import { moneyIn, withinCheckDeadline } from './TripSummaryShared.js'

export type AvailableReservation = Extract<ReservationProviderResult, { kind: 'available' }>
export type SeatRequests = ReturnType<typeof seatReservationRequests>

export const availableReservations = (providers: ReservationProviderResult[]): AvailableReservation[] =>
	providers.filter((result): result is AvailableReservation => result.kind === 'available')

/**
 * No seat price because its sources failed, not because none exists: DB had no
 * fee and a provider answered with an error (or DB's own lookup failed). This
 * is an unchecked seat, never "kein Preis" (Pixel 7a, 2026-09-18).
 */
export const seatComparisonFailed = (value: ReservationComparison): boolean =>
	value.reference.kind !== 'available' &&
	!value.providers.some(result => result.kind === 'available') &&
	(value.reference.kind === 'error' || value.providers.some(result => result.kind === 'error'))

/**
 * The offer the seat row and its panel lead with: the saving against DB's fee,
 * or - when DB has no fee - the cheapest provider seat as plain coverage.
 */
export const selectedReservationOffer = (value: ReservationComparison): AvailableReservation | null => {
	if (value.best) {
		return value.best
	}
	if (value.reference.kind === 'available') {
		return null
	}
	const available = availableReservations(value.providers)
	const normalized = available.filter(result => result.priceEur !== null)
		.sort((left, right) => (left.priceEur ?? Infinity) - (right.priceEur ?? Infinity))
	if (normalized.length > 0) {
		return normalized[0]
	}
	return available.length === 1 ? available[0] : null
}

export const providerMoney = (result: AvailableReservation): string =>
	moneyIn(result.price.amount, result.price.currency)

export const isCdReservationProvider = (result: AvailableReservation): boolean =>
	result.providerId === 'cd' || result.providerName === '\u010cD' ||
	result.price.currency === 'CZK' || result.trains.some(train => train.providerId === 'cd')

export const reservationProviderNames = (result: AvailableReservation): string =>
	result.providerId === 'mixed'
		? [...new Set(result.trains.map(train => train.providerName).filter(Boolean))].join(' + ')
		: result.providerName

const nextFrame = (): Promise<void> => new Promise(resolve => {
	requestAnimationFrame(() => resolve())
})

/** Commit the visible loading state before native WebView work can occupy iOS. */
export const waitForCheckoutFeedbackPaint = async (): Promise<void> => {
	if (typeof requestAnimationFrame !== 'function') {
		await new Promise<void>(resolve => {
			setTimeout(resolve, 0)
		})
		return
	}
	let fallback: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<void>(resolve => {
		fallback = setTimeout(resolve, 150)
	})
	await Promise.race([nextFrame().then(nextFrame), timeout])
	clearTimeout(fallback)
}

const dbReservationReference = async (
	api: DbApi,
	pool: RequestPool,
	connection: Connection,
	options: FareOptions,
): Promise<DbReservationReference> => {
	const reservationPrice = api.reservationPrice?.bind(api)
	if (!reservationPrice) {
		return { kind: 'unavailable' }
	}
	try {
		const price = await pool.run(() => reservationPrice(connection, options))
		return price === null
			? { kind: 'unavailable' }
			: { kind: 'available', priceEur: price }
	} catch (error) {
		return { kind: 'error', message: errorOf(error) }
	}
}

/** DB's own seat fee against every reservation provider, under the check deadline. */
export const loadReservationComparison = async ({ api, pool, connection, options, registry, requests }: {
	api: DbApi
	pool: RequestPool
	connection: Connection
	options: FareOptions
	registry: ReservationProviderRegistry
	requests: SeatRequests
}): Promise<ReservationComparison> => {
	const referencePromise = dbReservationReference(api, pool, connection, options)
	const providersPromise = quoteReservationProviders(
		registry.providers,
		requests,
		registry.currencyConverter,
	)
	const [reference, providers] = await withinCheckDeadline(Promise.all([referencePromise, providersPromise]))
	return compareReservationPrices(reference, providers)
}

const TRAIN_FIELDS = ['number', 'fromExtId', 'toExtId', 'departure', 'arrival'] as const

const sameTrain = (request: SeatRequests[number], selectedTrain: ReservationTrainQuote): boolean =>
	TRAIN_FIELDS.every(field => request.train[field] === selectedTrain.train[field])

const samePrice = (
	refreshed: { price: { currency: string, amount: number } },
	selectedTrain: ReservationTrainQuote,
): boolean => refreshed.price.currency === selectedTrain.price.currency &&
	Math.abs(refreshed.price.amount - selectedTrain.price.amount) <= 0.005

/**
 * Re-quote one train at its provider. A changed price fails closed: null, and
 * the panel keeps its "Preis erneut pr\u00fcfen" recovery.
 */
export const requoteReservationTrain = async (
	registry: ReservationProviderRegistry,
	requests: SeatRequests,
	providerId: string,
	selectedTrain: ReservationTrainQuote,
): Promise<ReservationBooking | null> => {
	const provider = registry.providers.find(candidate => candidate.id === providerId)
	const request = requests.find(candidate => sameTrain(candidate, selectedTrain))
	if (!provider || !request) {
		return null
	}
	try {
		const refreshed = await provider.quote(request)
		if (refreshed.kind !== 'available' || !samePrice(refreshed, selectedTrain)) {
			return null
		}
		return refreshed.booking
	} catch {
		return null
	}
}
