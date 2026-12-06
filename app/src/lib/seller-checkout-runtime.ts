import type { PluginListenerHandle } from '@capacitor/core'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import { ERROR_MESSAGE, READY_MESSAGE, SellerCheckoutSession } from './seller-checkout-runtime-session.js'

export interface SellerCheckoutBrowserClient {
	openWebView (options: {
		url: string
		title?: string
		hidden: boolean
		persistWebViewData: boolean
		openBlankTargetInWebView: boolean
	}): Promise<{ id: string }>
	executeScript (options: { id: string, code: string }): Promise<void>
	show (options: { id: string }): Promise<void>
	close (options: { id: string }): Promise<unknown>
	addListener (
		eventName: 'urlChangeEvent' | 'closeEvent',
		listener: (event: { id?: string, url: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'browserPageLoaded',
		listener: (event: { id?: string, url?: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'messageFromWebview',
		listener: (event: { id?: string, detail?: Record<string, unknown> }) => void,
	): Promise<PluginListenerHandle>
}

export interface SellerCheckoutFlow {
	providerId: string
	/** Provider name for the native checkout toolbar while the official page is open. */
	title?: string
	/** Android disables sessionStorage when false; opt in only for flows that require it. */
	persistWebViewData?: boolean
	entryUrl (state: AutomatedSellerCheckoutState): string
	/** Reject redirects before readiness unless the flow explicitly owns them. */
	allowsUrl (url: string, state: AutomatedSellerCheckoutState): boolean
	/** Local trusted code for this official page state; remote content never supplies it. */
	scriptFor (url: string, state: AutomatedSellerCheckoutState): string | null
	/** Both URL and signed local message must prove that user-controlled checkout can begin. */
	isReadyUrl (url: string, state: AutomatedSellerCheckoutState): boolean
	/** Drop any claimed opaque state after the hidden preparation ends. */
	finish? (state: AutomatedSellerCheckoutState, outcome: 'ready' | 'failed'): void
}

export interface SellerCheckoutRuntime {
	open (href: string): Promise<void>
}

export interface SellerCheckoutRuntimeOptions {
	client: SellerCheckoutBrowserClient
	flows: readonly SellerCheckoutFlow[]
	timeoutMs?: number
}

/** Open a provider page only after a trusted local flow has prepared the exact fare. */
export const createSellerCheckoutRuntime = ({
	client, flows, timeoutMs = 45_000,
}: SellerCheckoutRuntimeOptions): SellerCheckoutRuntime => ({
	async open (href) {
		const state = parseAutomatedSellerCheckoutLink(href)
		if (!state) {
			throw new Error('Ung\u00fcltiger Anbieter-Checkout')
		}
		const flow = flows.find(candidate => candidate.providerId === state.providerId)
		if (!flow) {
			throw new Error('Dieser Anbieter-Checkout ist nicht verf\u00fcgbar')
		}
		const entryUrl = flow.entryUrl(state)
		if (!flow.allowsUrl(entryUrl, state)) {
			throw new Error('Ung\u00fcltiges Anbieterziel')
		}
		await new SellerCheckoutSession({ client, flow, state, entryUrl, timeoutMs }).run()
	},
})

/** Message snippet used only by trusted local flow scripts after exact-state checks. */
export const sellerCheckoutReadyScript = (providerId: string): string =>
	`window.mobileApp.postMessage({detail:{kind:${JSON.stringify(READY_MESSAGE)},` +
	`providerId:${JSON.stringify(providerId)}}});`

/** Error snippet used only by trusted local flow scripts. */
export const sellerCheckoutErrorScript = (providerId: string, message: string): string =>
	`window.mobileApp.postMessage({detail:{kind:${JSON.stringify(ERROR_MESSAGE)},` +
	`providerId:${JSON.stringify(providerId)},message:${JSON.stringify(message)}}});`
