// The provider side of operator-discovery-benchmark-collect.ts: the measured
// read-only transport, the adapters with counted handoffs, and one observation.

import type { OperatorProvider, OperatorTrip } from '../src/lib/operators.js'
import { createEuropeanSleeperOperator } from '../src/lib/operator-european-sleeper.js'
import { createMavOperator } from '../src/lib/operator-mav.js'
import { createSnalltagetOperator } from '../src/lib/operator-snalltaget.js'
import { parseAutomatedSellerCheckoutLink } from '../src/lib/seller-checkout-link.js'
import {
	createEuropeanSleeperAutomatedBookingResolver, createEuropeanSleeperCheckoutHandoffStore,
} from '../src/lib/seller-european-sleeper-checkout.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
} from '../src/lib/seller-mav-checkout.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
} from '../src/lib/seller-snalltaget-checkout.js'
import type { defaultFareOptions, Station, Transport } from '../src/lib/types.js'
import type {
	OperatorDiscoveryObservation, OperatorDiscoveryTripEvidence,
} from './operator-discovery-benchmark-lib.js'
import { cleanError } from './operator-checkout-smoke-live.js'
import type { DiscoverySample } from './operator-discovery-benchmark-collect-config.js'

export interface RequestMetrics {
	totalTransport: number
	browserSessions: number
	handoffPreparations: number
	cartOrderPaymentCalls: number
	byHostAndMethod: Record<string, number>
}

const purchaseSidePath = (url: URL): boolean =>
	/(?:^|\/)(?:cart|order|payment|purchase|preorder)(?:\/|$)/i.test(url.pathname)

export const measuredTransport = (
	base: Transport,
	metrics: RequestMetrics,
	trace: boolean,
): Transport => async request => {
	const url = new URL(request.url)
	if (purchaseSidePath(url)) {
		metrics.cartOrderPaymentCalls += 1
		throw new Error(`Purchase-side benchmark request blocked: ${url.hostname}${url.pathname}`)
	}
	metrics.totalTransport += 1
	const key = `${request.method} ${url.hostname}`
	metrics.byHostAndMethod[key] = (metrics.byHostAndMethod[key] ?? 0) + 1
	if (trace) {
		process.stdout.write(`[request] ${key} ${url.pathname}\n`)
	}
	return base(request)
}

/** Counts each exact-fare handoff the adapter prepares before delegating to the real resolver. */
const countingResolver = <Context, Result>(
	base: (context: Context) => Promise<Result>,
	metrics: RequestMetrics,
): (context: Context) => Promise<Result> => async context => {
	metrics.handoffPreparations += 1
	return base(context)
}

export const operatorFor = async (
	id: string,
	transport: Transport,
	metrics: RequestMetrics,
): Promise<OperatorProvider> => {
	const rates = createEcbRateProvider({ transport })
	if (id === 'european-sleeper') {
		return createEuropeanSleeperOperator({
			transport,
			resolveExactBooking: countingResolver(
				createEuropeanSleeperAutomatedBookingResolver(createEuropeanSleeperCheckoutHandoffStore()),
				metrics,
			),
		})
	}
	if (id === 'snalltaget') {
		return createSnalltagetOperator({
			transport,
			rates,
			resolveExactBooking: countingResolver(
				createSnalltagetAutomatedBookingResolver(createSnalltagetCheckoutHandoffStore()),
				metrics,
			),
		})
	}
	if (id === 'mav') {
		return createMavOperator({
			transport,
			resolveExactBooking: countingResolver(
				createMavAutomatedBookingResolver(createMavCheckoutHandoffStore()),
				metrics,
			),
		})
	}
	throw new Error(`Discovery benchmark not implemented for ${id}`)
}

const safeTrip = (provider: OperatorProvider, trip: OperatorTrip): OperatorDiscoveryTripEvidence => {
	const booking = trip.booking
	const state = booking ? parseAutomatedSellerCheckoutLink(booking.href) : null
	const exactFareHandoff = booking?.precision === 'fare' && state?.providerId === provider.id
	const original = trip.originalPrice ?? null
	const approximation = trip.priceApproximation ?? null
	return {
		id: trip.id,
		operator: trip.operator,
		departure: trip.departure,
		arrival: trip.arrival,
		durationMs: trip.durationMs,
		changes: trip.changes,
		fareName: trip.className ?? null,
		price: original && approximation ? {
			eur: trip.price,
			kind: 'ecb-approximation',
			original: { ...original },
			ecb: { ...approximation },
		} : {
			eur: trip.price,
			kind: 'exact-eur',
			original: null,
			ecb: null,
		},
		exactFareHandoff,
	}
}

export interface SampleContext {
	providerId: string
	provider: OperatorProvider
	metrics: RequestMetrics
	options: ReturnType<typeof defaultFareOptions>
	hydrateStation: (configured: Station) => Promise<Station>
}

/** Discovers one sample day; a failure or an unserved route becomes an error observation. */
export const observeSample = async (
	{ providerId, provider, metrics, options, hydrateStation }: SampleContext,
	sample: DiscoverySample,
	id: string,
): Promise<OperatorDiscoveryObservation> => {
	const before = { ...metrics }
	const counts = () => ({
		transportRequestCount: metrics.totalTransport - before.totalTransport,
		browserSessionCount: metrics.browserSessions - before.browserSessions,
		handoffPreparationCount: metrics.handoffPreparations - before.handoffPreparations,
	})
	const identity = { id, providerId, corridor: sample.corridor, isoDay: sample.isoDay }
	const [origin, destination] = await Promise.all([
		hydrateStation(sample.route.origin), hydrateStation(sample.route.destination),
	])
	const route = provider.serves(origin, destination)
	if (!route) {
		return {
			...identity,
			result: 'error', transportRequestCount: 0, browserSessionCount: 0,
			handoffPreparationCount: 0, error: 'Measured route was not served by runtime adapter', trips: [],
		}
	}
	try {
		const trips: OperatorTrip[] = await provider.day(route, sample.isoDay, options)
		const evidence = trips.map(trip => safeTrip(provider, trip))
		return {
			...identity,
			result: evidence.length > 0 ? 'discovered' : 'unavailable',
			...counts(),
			error: null,
			trips: evidence,
		}
	} catch (error) {
		return {
			...identity,
			result: 'error',
			...counts(),
			error: cleanError(error),
			trips: [],
		}
	}
}
