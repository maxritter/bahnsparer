// The operator adapters the checkout smoke drives, one factory per provider.

import { createCdOperator } from '../src/lib/operator-cd.js'
import { createCdWebFareEvidenceResolver } from '../src/lib/seller-cd-checkout.js'
import { createEuropeanSleeperOperator } from '../src/lib/operator-european-sleeper.js'
import { createMavOperator } from '../src/lib/operator-mav.js'
import { createPkpOperator } from '../src/lib/operator-pkp.js'
import { createSnalltagetOperator } from '../src/lib/operator-snalltaget.js'
import type { OperatorProvider, OperatorTrip } from '../src/lib/operators.js'
import { parseAutomatedSellerCheckoutLink } from '../src/lib/seller-checkout-link.js'
import type { createProviderCheckoutInfrastructure } from '../src/lib/provider-checkout.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { Station, Transport } from '../src/lib/types.js'
import type { OperatorCheckoutSmokeProviderId } from './operator-checkout-smoke-lib.js'

export interface CheckoutSmokeSample {
	providerId: OperatorCheckoutSmokeProviderId
	providerName: string
	origin: Station
	destination: Station
	isoDay: string
}

export const required = <T>(value: T | null, name: string): T => {
	if (value === null) {
		throw new Error(`${name} is unavailable`)
	}
	return value
}

export type CheckoutInfrastructure = ReturnType<typeof createProviderCheckoutInfrastructure>

interface ProviderContext {
	transport: Transport
	rates: ReturnType<typeof createEcbRateProvider>
	browserClient: SellerCheckoutBrowserClient
	infrastructure: CheckoutInfrastructure
}

export const tracing = (): boolean => process.argv.includes('--trace')

export const ADULT_TRAVELLER = { type: 'ERWACHSENER', age: 30, bahncard: null } as const

const traceCdDiagnostic = (diagnostic: { phase: string, reason?: string | null }): void => {
	if (!tracing()) {
		return
	}
	const reason = diagnostic.reason ? ` ${diagnostic.reason}` : ''
	process.stdout.write(`[cd-fare-evidence] ${diagnostic.phase}${reason}\n`)
}

/**
 * The CD operator for one smoke sample: fare evidence comes from the web shop
 * until one answer is accepted. The route gate is the app's own: CD has
 * searched every route its shop sells since 2026-09-08, and the measured
 * seller gate accepts only a one-train itinerary, which a discovery has not
 * chosen yet.
 */
const createCdSmokeOperator = ({ transport, rates, browserClient, infrastructure }: ProviderContext): OperatorProvider => {
	let accepted = false
	const resolveWebFareEvidence = createCdWebFareEvidenceResolver({
		client: browserClient,
		timeoutMs: 90_000,
		onDiagnostic: traceCdDiagnostic,
	})
	return createCdOperator({
		transport,
		rates,
		resolveFareEvidence: async context => {
			if (accepted) {
				return null
			}
			const evidence = await resolveWebFareEvidence(context)
			if (evidence) {
				accepted = true
			}
			return evidence
		},
		resolveExactBooking: required(infrastructure.cdBooking, 'CD booking resolver'),
	})
}

const PROVIDER_FACTORIES: Readonly<Record<OperatorCheckoutSmokeProviderId, (context: ProviderContext) => OperatorProvider>> = {
	mav: ({ transport, infrastructure }) => createMavOperator({
		transport,
		resolveExactBooking: required(infrastructure.mavBooking, 'MAV booking resolver'),
	}),
	cd: createCdSmokeOperator,
	'european-sleeper': ({ transport, infrastructure }) => createEuropeanSleeperOperator({
		transport,
		resolveExactBooking: required(
			infrastructure.europeanSleeperBooking,
			'European Sleeper booking resolver',
		),
	}),
	snalltaget: ({ transport, rates, infrastructure }) => createSnalltagetOperator({
		transport,
		rates,
		resolveExactBooking: required(infrastructure.snalltagetBooking, 'Snalltaget booking resolver'),
	}),
	pkp: ({ transport, rates, infrastructure }) => createPkpOperator({
		transport,
		rates,
		resolveExactBooking: required(infrastructure.pkpBooking, 'PKP booking resolver'),
	}),
}

export const providerFor = async (
	sample: CheckoutSmokeSample,
	transport: Transport,
	browserClient: SellerCheckoutBrowserClient,
	infrastructure: CheckoutInfrastructure,
): Promise<OperatorProvider> => {
	if (!Object.hasOwn(PROVIDER_FACTORIES, sample.providerId)) {
		throw new Error(`Unsupported checkout smoke provider: ${sample.providerId}`)
	}
	const rates = createEcbRateProvider({ transport })
	return PROVIDER_FACTORIES[sample.providerId]({ transport, rates, browserClient, infrastructure })
}

const hasPositivePrice = (trip: OperatorTrip): boolean => Number.isFinite(trip.price) && trip.price > 0

const hasExactFareHandoff = (trip: OperatorTrip): boolean =>
	trip.booking?.precision === 'fare' &&
	parseAutomatedSellerCheckoutLink(trip.booking.href)?.providerId === trip.providerId

/** The earliest (then cheapest) trip, which must be priced and hand off its exact fare. */
export const selectedTrip = (trips: OperatorTrip[]): OperatorTrip => {
	const ordered = [...trips].sort((left, right) =>
		Date.parse(left.departure) - Date.parse(right.departure) || left.price - right.price)
	const selected = ordered[0]
	if (!selected || !hasPositivePrice(selected) || !hasExactFareHandoff(selected)) {
		throw new Error('Provider returned no complete trip with exact fare handoff')
	}
	return selected
}
