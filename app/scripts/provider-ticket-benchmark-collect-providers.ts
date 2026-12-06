import { createPkpSellerProvider } from '../src/lib/seller-pkp.js'
import {
	createPkpAutomatedBookingResolver, createPkpCheckoutHandoffStore,
} from '../src/lib/seller-pkp-checkout.js'
import { createMavSellerProvider } from '../src/lib/seller-mav.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
} from '../src/lib/seller-mav-checkout.js'
import { createEuropeanSleeperSellerProvider } from '../src/lib/seller-european-sleeper.js'
import {
	createEuropeanSleeperAutomatedBookingResolver, createEuropeanSleeperCheckoutHandoffStore,
} from '../src/lib/seller-european-sleeper-checkout.js'
import { createSnalltagetSellerProvider } from '../src/lib/seller-snalltaget.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
} from '../src/lib/seller-snalltaget-checkout.js'
import { createCdSellerProvider } from '../src/lib/seller-cd.js'
import {
	createCdAutomatedBookingResolver, createCdSellerCheckoutStore,
	createCdWebFareEvidenceResolver, type CdFareEvidenceDiagnostic,
} from '../src/lib/seller-cd-checkout.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { SellerQuoteProvider, SellerQuoteRequest } from '../src/lib/seller-quotes.js'
import {
	resolveMavRequestStation, resolvePkpRequestStation, resolvePkpReturnedStation,
	resolveEuropeanSleeperRequestStation, resolveSnalltagetRequestStation,
	resolveMeasuredCdRoute,
} from '../src/lib/seller-stations.js'
import type { Transport } from '../src/lib/types.js'

const CD_FARE_EVIDENCE_TIMEOUT_MS = 90_000
const MAX_QUOTE_ATTEMPTS = 3

export interface TicketProviderOptions {
	cdBrowser: SellerCheckoutBrowserClient | null
	trace: boolean
}

type TicketProviderFactory = (transport: Transport, options: TicketProviderOptions) => SellerQuoteProvider | null

const writeCdDiagnostic = (diagnostic: CdFareEvidenceDiagnostic): void => {
	const reason = diagnostic.reason ? ` ${diagnostic.reason}` : ''
	process.stdout.write(`[cd-fare-evidence] ${diagnostic.phase}${reason}\n`)
}

const cdProvider: TicketProviderFactory = (transport, { cdBrowser, trace }) => {
	if (!cdBrowser) {
		return null
	}
	const store = createCdSellerCheckoutStore()
	return createCdSellerProvider({
		transport,
		resolveRoute: resolveMeasuredCdRoute,
		resolveFareEvidence: createCdWebFareEvidenceResolver({
			client: cdBrowser,
			timeoutMs: CD_FARE_EVIDENCE_TIMEOUT_MS,
			onDiagnostic: diagnostic => {
				if (trace) {
					writeCdDiagnostic(diagnostic)
				}
			},
		}),
		resolveExactBooking: createCdAutomatedBookingResolver(store),
	})
}

const TICKET_PROVIDERS: Record<string, TicketProviderFactory> = {
	cd: cdProvider,
	pkp: transport => {
		const store = createPkpCheckoutHandoffStore()
		return createPkpSellerProvider({
			transport, resolveRequestStation: resolvePkpRequestStation,
			resolveReturnedStation: resolvePkpReturnedStation,
			resolveExactBooking: createPkpAutomatedBookingResolver(store),
		})
	},
	mav: transport => {
		const store = createMavCheckoutHandoffStore()
		return createMavSellerProvider({
			transport, resolveStation: resolveMavRequestStation,
			resolveExactBooking: createMavAutomatedBookingResolver(store),
		})
	},
	'european-sleeper': transport => {
		const store = createEuropeanSleeperCheckoutHandoffStore()
		return createEuropeanSleeperSellerProvider({
			transport, resolveStation: resolveEuropeanSleeperRequestStation,
			resolveExactBooking: createEuropeanSleeperAutomatedBookingResolver(store),
		})
	},
	snalltaget: transport => {
		const store = createSnalltagetCheckoutHandoffStore()
		return createSnalltagetSellerProvider({
			transport, resolveStation: resolveSnalltagetRequestStation,
			resolveExactBooking: createSnalltagetAutomatedBookingResolver(store),
		})
	},
}

/** Seller quote provider measured by the ticket benchmark; CD needs the Electron browser bridge. */
export const providerFor = (
	id: string,
	transport: Transport,
	options: TicketProviderOptions,
): SellerQuoteProvider => {
	const factory = Object.hasOwn(TICKET_PROVIDERS, id) ? TICKET_PROVIDERS[id] : undefined
	const provider = factory?.(transport, options) ?? null
	if (!provider) {
		throw new Error(`Ticket collector not implemented for provider ${id}`)
	}
	return provider
}

/** Retry retryable provider failures twice with a linear backoff. */
export const quoteWithRetries = async (
	provider: SellerQuoteProvider,
	request: SellerQuoteRequest,
): ReturnType<SellerQuoteProvider['quotes']> => {
	for (let attempt = 0; ; attempt += 1) {
		const result = await provider.quotes(request)
		if (result.kind !== 'failure' || !result.failure.retryable || attempt >= MAX_QUOTE_ATTEMPTS - 1) {
			return result
		}
		await new Promise(resolveDelay => setTimeout(resolveDelay, 1000 * (attempt + 1)))
	}
}
