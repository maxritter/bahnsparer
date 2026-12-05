import { describe, expect, it } from 'vitest'
import {
	ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS,
	assertOperatorCheckoutSmokeArtifact,
	assertOperatorCheckoutSmokeBlockedArtifact,
	operatorCheckoutSmokeMarkdown,
	type OperatorCheckoutSmokeArtifact,
	type OperatorCheckoutSmokeBlockedArtifact,
} from '../../scripts/operator-checkout-smoke-lib.js'
import { operatorCheckoutEvidenceUrl } from '../../scripts/operator-checkout-smoke-electron.js'

const PROVIDERS = [
	['mav', 'M\u00c1V', 'login-fare'],
	['cd', '\u010cD', 'journey'],
	['european-sleeper', 'European Sleeper', 'fare-selection'],
	['snalltaget', 'Sn\u00e4llt\u00e5get', 'journey-fare'],
	['pkp', 'PKP Intercity', 'seat-selection'],
] as const

const artifact = (): OperatorCheckoutSmokeArtifact => ({
	schemaVersion: 1,
	benchmark: 'operator-checkout-smoke',
	collectedAt: '2026-08-25T14:30:00.000Z',
	completed: true,
	safety: {
		purchaseActions: 0,
		cartOrderPaymentRequests: 0,
		checkoutUrlsStored: 0,
		checkoutTokensStored: 0,
	},
	summary: {
		providers: PROVIDERS.length,
		ready: PROVIDERS.length,
		failed: 0,
		openedWebViews: PROVIDERS.length,
		shownWebViews: PROVIDERS.length,
		closedWebViews: PROVIDERS.length,
	},
	providers: PROVIDERS.map(([providerId, providerName, readyState]) => ({
		providerId,
		providerName,
		corridor: 'Origin - Destination',
		isoDay: '2026-09-18',
		discoveredTrips: 2,
		selectedTrip: {
			completePrice: true,
			priceCurrency: providerId === 'pkp' ? 'PLN' : 'EUR',
			exactFareHandoff: true,
		},
		checkout: {
			result: 'ready',
			oneUseHandoffConsumed: true,
			fareBoundReady: true,
			readyState,
			officialOriginBound: true,
			visibleAfterShow: true,
			openedWebViews: 1,
			shownWebViews: 1,
			closedWebViews: 1,
			activeAfterClose: 0,
			networkRequests: 12,
			cartOrderPaymentRequests: 0,
		},
		error: null,
	})),
})

const blockedArtifact = (): OperatorCheckoutSmokeBlockedArtifact => {
	const complete = artifact()
	const blockedProvider = complete.providers.splice(1, 1)[0]!
	return {
		schemaVersion: 1,
		benchmark: 'operator-checkout-smoke',
		collectedAt: complete.collectedAt,
		completed: false,
		safety: complete.safety,
		summary: { providers: PROVIDERS.length, ready: PROVIDERS.length - 1, blocked: 1 },
		providers: complete.providers,
		blockers: [{
			providerId: blockedProvider.providerId,
			stage: 'discovery-or-checkout',
			error: 'provider checkout challenge',
		}],
	}
}

describe('operator checkout smoke artifact', () => {
	it('keeps a loaded CD journey authoritative over a delayed stale history event', () => {
		expect(operatorCheckoutEvidenceUrl(
			'cd',
			'https://www.cd.cz/en/spojeni-a-jizdenka/spojeni-tam/stale',
			'https://www.cd.cz/en/spojeni-a-jizdenka/cesta/772e9880-61bf-4487-9d76-7fff0a3ea66a',
		)).toContain('/cesta/')
	})

	it('accepts exactly one successful, closed checkout per provider', () => {
		expect(() => assertOperatorCheckoutSmokeArtifact(artifact())).not.toThrow()
	})

	it('rejects a missing provider or a checkout that was not closed', () => {
		const missing = artifact()
		missing.providers.pop()
		expect(() => assertOperatorCheckoutSmokeArtifact(missing)).toThrow(/provider/)

		const leaked = artifact()
		leaked.providers[0]!.checkout.activeAfterClose = 1
		expect(() => assertOperatorCheckoutSmokeArtifact(leaked)).toThrow(/closed/)
	})

	it('rejects purchase-side network activity', () => {
		const unsafe = artifact()
		unsafe.providers[2]!.checkout.cartOrderPaymentRequests = 1
		expect(() => assertOperatorCheckoutSmokeArtifact(unsafe)).toThrow(/purchase-side/)
	})

	it('accepts a secret-free blocked run that still partitions every active provider', () => {
		expect(() => assertOperatorCheckoutSmokeBlockedArtifact(blockedArtifact())).not.toThrow()

		const missing = blockedArtifact()
		missing.blockers = []
		expect(() => assertOperatorCheckoutSmokeBlockedArtifact(missing)).toThrow(/partition|blocked/i)

		const secretBearing = blockedArtifact()
		secretBearing.blockers[0]!.error = 'challenge at https://example.invalid'
		expect(() => assertOperatorCheckoutSmokeBlockedArtifact(secretBearing)).toThrow(/URL or secret/)
	})

	it('renders a concise report without checkout URLs or tokens', () => {
		const report = operatorCheckoutSmokeMarkdown(artifact())
		expect(report).toContain('5 von 5 Anbieter-Checkouts bereit')
		expect(report).toContain('| PKP Intercity | bereit | Sitzplatzauswahl |')
		expect(report).not.toMatch(/https?:\/\//)
		expect(report).not.toMatch(/token/i)
	})

	it('keeps the SNCF diagnostic probe outside the active 5/5 contract', () => {
		expect(ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS).not.toContain('sncf')
	})
})
