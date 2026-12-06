// The checkout smoke's network boundary inside the Electron main process.
//
// Every function handed to `desktop.evaluate` is serialized and runs in the
// main process, so it cannot call helpers from this module. The boundary is
// therefore installed in small steps that share one state object on
// `globalThis`: the metrics, a diagnostic log and the per-session handlers
// that run for every checkout session Electron creates. The session-created
// dispatcher is attached only in the same call that adds the purchase block,
// after every session handler is in place, so no checkout session can start
// with a partial set or without the guard.

import type { Session } from 'electron'
import type { ElectronApplication } from 'playwright'
import {
	installNavigationDiagnostics, installRedirectDiagnostics, installResponseDiagnostics,
} from './operator-checkout-smoke-electron-diagnostics.js'

export interface MainSmokeMetrics {
	networkRequests: number
	cartOrderPaymentRequests: number
	diagnostic: string | null
}

export interface MainSmokeState {
	metrics: MainSmokeMetrics
	sessionHandlers: Array<(checkoutSession: Session) => void>
	handler: (checkoutSession: Session) => void
	diagnostic: (message: string) => void
}

export type SmokeGlobal = typeof globalThis & { __bahnsparerOperatorCheckoutSmoke?: MainSmokeState }

/** Data the serialized installers receive as their argument; they cannot read module constants. */
const INSTALL_ARGUMENT = {
	filter: { urls: ['<all_urls>'] },
	missingState: 'Checkout smoke state unavailable',
}
export type InstallArgument = typeof INSTALL_ARGUMENT

/** The shared state, the diagnostic log and the (not yet attached) session-created dispatcher. */
const installSmokeState = (desktop: ElectronApplication): Promise<void> => desktop.evaluate(() => {
	const state: MainSmokeState = {
		metrics: { networkRequests: 0, cartOrderPaymentRequests: 0, diagnostic: null },
		sessionHandlers: [],
		handler: checkoutSession => {
			for (const sessionHandler of state.sessionHandlers) {
				sessionHandler(checkoutSession)
			}
		},
		diagnostic: message => {
			const previous = state.metrics.diagnostic ? state.metrics.diagnostic + '|' : ''
			state.metrics.diagnostic = (previous + message).slice(-480)
		},
	}
	const root = globalThis as SmokeGlobal
	root.__bahnsparerOperatorCheckoutSmoke = state
})

/**
 * Counts every checkout request and cancels any that reaches a cart, order or
 * payment path, then attaches the session-created dispatcher in the same call.
 */
const installPurchaseBlock = (desktop: ElectronApplication): Promise<void> => desktop.evaluate(({ app }, { filter, missingState }: InstallArgument) => {
	const state = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke
	if (!state) {
		throw new Error(missingState)
	}
	const purchaseSide = (value: string): boolean => {
		try {
			return /\/(?:cart|basket|kosik|checkout|orders?|payments?|pay|purchases?|preorders?|holds?)(?:\/|$)/i
				.test(new URL(value).pathname)
		} catch {
			return true
		}
	}
	state.sessionHandlers.push(checkoutSession => {
		checkoutSession.webRequest.onBeforeRequest(filter, (details, callback) => {
			state.metrics.networkRequests += 1
			const blocked = purchaseSide(details.url)
			if (blocked) {
				state.metrics.cartOrderPaymentRequests += 1
			}
			callback({ cancel: blocked })
		})
	})
	app.on('session-created', state.handler)
}, INSTALL_ARGUMENT)

/**
 * Session handlers run in HEAD's order (redirect, error, completed, request
 * guard); the purchase block goes live with them in one call, followed by the
 * web-contents navigation notes.
 */
export const installNetworkBoundary = async (desktop: ElectronApplication): Promise<void> => {
	await installSmokeState(desktop)
	await installRedirectDiagnostics(desktop, INSTALL_ARGUMENT)
	await installResponseDiagnostics(desktop, INSTALL_ARGUMENT)
	await installPurchaseBlock(desktop)
	await installNavigationDiagnostics(desktop, INSTALL_ARGUMENT)
}

export const resetNetworkMetrics = async (desktop: ElectronApplication): Promise<void> => {
	await desktop.evaluate(() => {
		const metrics = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke?.metrics
		if (!metrics) {
			throw new Error('Checkout smoke metrics unavailable')
		}
		metrics.networkRequests = 0
		metrics.cartOrderPaymentRequests = 0
		metrics.diagnostic = null
	})
}

export const networkMetrics = (desktop: ElectronApplication): Promise<MainSmokeMetrics> =>
	desktop.evaluate(() => {
		const metrics = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke?.metrics
		if (!metrics) {
			throw new Error('Checkout smoke metrics unavailable')
		}
		return { ...metrics }
	})
