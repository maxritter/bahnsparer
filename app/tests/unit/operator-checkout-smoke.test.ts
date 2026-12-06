import { EventEmitter } from 'node:events'
import type { ElectronApplication } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import {
	installNetworkBoundary, networkMetrics, type SmokeGlobal,
} from '../../scripts/operator-checkout-smoke-electron-network.js'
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

describe('operator checkout smoke Electron network boundary', () => {
	type RequestListener = (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void

	const fakeDesktop = () => {
		const app = new EventEmitter()
		const steps: Array<{ sessionListeners: number, sessionHandlers: number }> = []
		const desktop = {
			evaluate: async (fn: (electron: unknown, argument?: unknown) => unknown, argument?: unknown) => {
				const result = await fn({ app }, argument)
				steps.push({
					sessionListeners: app.listenerCount('session-created'),
					sessionHandlers: (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke?.sessionHandlers.length ?? 0,
				})
				return result
			},
		}
		return { app, steps, desktop: desktop as unknown as ElectronApplication }
	}

	afterEach(() => {
		delete (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke
	})

	it('attaches the session dispatcher once, together with the purchase guard', async () => {
		const { app, steps, desktop } = fakeDesktop()
		await installNetworkBoundary(desktop)
		const firstAttached = steps.findIndex(step => step.sessionListeners > 0)
		expect(app.listenerCount('session-created')).toBe(1)
		expect(steps[firstAttached]?.sessionHandlers).toBe(3)
		expect(steps.slice(0, firstAttached).every(step => step.sessionListeners === 0)).toBe(true)
		expect(app.listenerCount('web-contents-created')).toBe(1)
	})

	it('registers the session handlers in order and cancels purchase-side requests', async () => {
		const { app, desktop } = fakeDesktop()
		await installNetworkBoundary(desktop)
		const registered: string[] = []
		let requestListener: RequestListener | undefined
		const record = (name: string) => (_filter: unknown, listener: unknown) => {
			registered.push(name)
			if (name === 'onBeforeRequest') {
				requestListener = listener as RequestListener
			}
		}
		app.emit('session-created', {
			webRequest: {
				onBeforeRedirect: record('onBeforeRedirect'),
				onErrorOccurred: record('onErrorOccurred'),
				onCompleted: record('onCompleted'),
				onBeforeRequest: record('onBeforeRequest'),
			},
		})
		expect(registered).toEqual(['onBeforeRedirect', 'onErrorOccurred', 'onCompleted', 'onBeforeRequest'])
		const decisions: boolean[] = []
		requestListener?.({ url: 'https://example.test/search' }, response => decisions.push(response.cancel))
		requestListener?.({ url: 'https://example.test/api/cart/add' }, response => decisions.push(response.cancel))
		requestListener?.({ url: 'not a url' }, response => decisions.push(response.cancel))
		expect(decisions).toEqual([false, true, true])
		expect(await networkMetrics(desktop)).toMatchObject({ networkRequests: 3, cartOrderPaymentRequests: 2 })
	})
})
