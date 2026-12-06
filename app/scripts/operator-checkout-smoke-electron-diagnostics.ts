// Diagnostic notes the checkout smoke collects inside the Electron main
// process: redirects, failed loads, noteworthy responses and navigation.
// Like every installer handed to `desktop.evaluate`, each runs serialized and
// reaches the shared state only through `globalThis`.

import type { ElectronApplication } from 'playwright'
import type { InstallArgument, SmokeGlobal } from './operator-checkout-smoke-electron-network.js'

/** Redirects and failed main-frame loads, by origin and path only. */
export const installRedirectDiagnostics = (desktop: ElectronApplication, argument: InstallArgument): Promise<void> => desktop.evaluate((_electron, { filter, missingState }: InstallArgument) => {
	const state = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke
	if (!state) {
		throw new Error(missingState)
	}
	state.sessionHandlers.push(checkoutSession => {
		checkoutSession.webRequest.onBeforeRedirect(filter, details => {
			try {
				const redirect = new URL(details.redirectURL)
				state.diagnostic(`redirect:${redirect.origin}${redirect.pathname}`)
			} catch {
				state.diagnostic('redirect:invalid')
			}
		})
		checkoutSession.webRequest.onErrorOccurred(filter, details => {
			if (details.resourceType === 'mainFrame') {
				state.diagnostic(`request-error:${details.error.slice(0, 80)}`)
			}
		})
	})
}, argument)

/** Completed responses worth a note: the itinerary API, bot checks and every error status. */
export const installResponseDiagnostics = (desktop: ElectronApplication, argument: InstallArgument): Promise<void> => desktop.evaluate((_electron, { filter, missingState }: InstallArgument) => {
	const state = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke
	if (!state) {
		throw new Error(missingState)
	}
	const noteworthyHost = (hostname: string): boolean =>
		hostname === 'api-js.datadome.co' || hostname.endsWith('azurewebsites.net')
	state.sessionHandlers.push(checkoutSession => {
		checkoutSession.webRequest.onCompleted(filter, details => {
			try {
				const url = new URL(details.url)
				const itineraries = url.pathname === '/bff/api/v1/itineraries'
				if (itineraries || noteworthyHost(url.hostname) || details.statusCode >= 400) {
					state.diagnostic(`response:${url.hostname}${url.pathname}:${details.statusCode}`)
				}
			} catch {
				// Ignore malformed diagnostics; request policy already handles them.
			}
		})
	})
}, argument)

/** Navigation, crash and load-failure notes for every web contents. */
export const installNavigationDiagnostics = (desktop: ElectronApplication, argument: InstallArgument): Promise<void> => desktop.evaluate(({ app }, { missingState }: InstallArgument) => {
	const state = (globalThis as SmokeGlobal).__bahnsparerOperatorCheckoutSmoke
	if (!state) {
		throw new Error(missingState)
	}
	const navigationDiagnostic = (kind: string, value: string): void => {
		try {
			const url = new URL(value)
			state.diagnostic(`${kind}:${url.origin}${url.pathname}`)
		} catch {
			state.diagnostic(`${kind}:invalid`)
		}
	}
	app.on('web-contents-created', (_event, contents) => {
		contents.on('will-navigate', (_navigationEvent, url) => {
			navigationDiagnostic('will-navigate', url)
		})
		contents.on('will-redirect', (_navigationEvent, url) => {
			navigationDiagnostic('will-redirect', url)
		})
		contents.on('render-process-gone', (_goneEvent, details) => {
			state.diagnostic(`render-process-gone:${details.reason}`)
		})
		contents.on('unresponsive', () => {
			state.diagnostic('unresponsive')
		})
		contents.on('did-fail-load', (_loadEvent, code, description, _url, isMainFrame) => {
			if (isMainFrame) {
				state.diagnostic(`did-fail-load:${code}:${description.slice(0, 80)}`)
			}
		})
	})
}, argument)
