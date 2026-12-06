import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication } from 'playwright'
import type { PluginListenerHandle } from '@capacitor/core'
import {
	createDesktopSellerCheckoutBrowserClient,
	desktopCheckoutIsReadyUrl,
	type DesktopCheckoutProviderId,
} from '../src/lib/seller-checkout-desktop.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { Transport } from '../src/lib/types.js'
import type {
	CheckoutSmokeProviderId, OperatorCheckoutReadyState,
} from './operator-checkout-smoke-lib.js'
import {
	closeOwnedElectron, desktopDbTransport, rendererBridge, visibleWindows,
} from './operator-checkout-smoke-electron-bridge.js'
import {
	installNetworkBoundary, networkMetrics, resetNetworkMetrics,
} from './operator-checkout-smoke-electron-network.js'
import {
	TRACE, checkoutPageDiagnostic, diagnosticCode, safeUrl,
} from './operator-checkout-smoke-electron-trace.js'

export interface CheckoutSmokeEvidence {
	oneUseHandoffConsumed: boolean
	fareBoundReady: boolean
	readyState: OperatorCheckoutReadyState | null
	officialOriginBound: boolean
	visibleAfterShow: boolean
	openedWebViews: number
	shownWebViews: number
	closedWebViews: number
	activeAfterClose: number
	networkRequests: number
	cartOrderPaymentRequests: number
}

const READY_STATES: Readonly<Record<CheckoutSmokeProviderId, OperatorCheckoutReadyState>> = {
	mav: 'login-fare',
	cd: 'journey',
	'european-sleeper': 'fare-selection',
	snalltaget: 'journey-fare',
	pkp: 'seat-selection',
	'cd-reservation': 'reservation',
	'mav-reservation': 'reservation',
	'oebb-reservation': 'reservation',
}

/** Reservation smokes run in their operator's own desktop checkout. */
const desktopProviderId = (providerId: CheckoutSmokeProviderId): DesktopCheckoutProviderId => {
	switch (providerId) {
		case 'cd-reservation':
			return 'cd'
		case 'mav-reservation':
			return 'mav'
		case 'oebb-reservation':
			return 'oebb'
		default:
			return providerId
	}
}

/** Prefer a provider-ready loaded document over a later stale history event. */
export const operatorCheckoutEvidenceUrl = (
	providerId: CheckoutSmokeProviderId,
	lastUrl: string,
	lastLoadedUrl: string | null,
): string => lastLoadedUrl && desktopCheckoutIsReadyUrl(
	desktopProviderId(providerId),
	lastLoadedUrl,
) ? lastLoadedUrl : lastUrl

/** Trace output for one message a checkout page posted back. */
const traceWebviewMessage = (detail: Record<string, unknown> | undefined): void => {
	const fields = ['providerId', 'kind', 'message', 'status', 'stage'].map(key => String(detail?.[key] ?? ''))
	process.stdout.write(`[checkout] message ${fields.join(' ')}\n`)
	if (detail?.kind === 'bahnsparer-sncf-session-response' && typeof detail.body === 'string') {
		process.stdout.write(`[checkout] sncf-body ${detail.body.replaceAll(/\s+/g, ' ').slice(0, 180)}\n`)
	}
}

class TrackedCheckoutClient {
	readonly client: SellerCheckoutBrowserClient
	readonly #base: SellerCheckoutBrowserClient
	readonly #desktop: ElectronApplication
	readonly #handles: PluginListenerHandle[] = []
	readonly #active = new Set<string>()
	readonly #lastUrl = new Map<string, string>()
	readonly #lastLoadedUrl = new Map<string, string>()
	#provider: CheckoutSmokeProviderId | null = null
	#openedId: string | null = null
	#opened = 0
	#shown = 0
	#closed = 0
	#fareBoundReady = false
	#officialOriginBound = false
	#visibleAfterShow = false
	#traceUrlCount = 0

	private constructor (base: SellerCheckoutBrowserClient, desktop: ElectronApplication) {
		this.#base = base
		this.#desktop = desktop
		this.client = {
			openWebView: options => this.#openWebView(options),
			executeScript: options => this.#executeScript(options),
			show: options => this.#show(options),
			close: options => this.#close(options),
			addListener: this.#base.addListener.bind(this.#base),
		}
	}

	async #openWebView (options: Parameters<SellerCheckoutBrowserClient['openWebView']>[0]) {
		const opened = await this.#base.openWebView(options)
		this.#active.add(opened.id)
		if (this.#provider) {
			if (this.#openedId) {
				throw new Error('Checkout smoke opened more than one WebView')
			}
			this.#openedId = opened.id
			this.#opened += 1
		}
		return opened
	}

	#executeScript (options: Parameters<SellerCheckoutBrowserClient['executeScript']>[0]) {
		if (TRACE) {
			// The stage is only ever reported as cd-unknown or other.
			const staged = /const expectedPage\s*=\s*"([^"]+)"/.exec(options.code)?.[1] ??
				options.code.includes('__bahnsparerCdSellerStage')
			const stage = staged ? 'cd-unknown' : 'other'
			process.stdout.write(`[checkout] execute ${stage}\n`)
		}
		return this.#base.executeScript({ ...options, code: diagnosticCode(options.code) })
	}

	async #show (options: Parameters<SellerCheckoutBrowserClient['show']>[0]) {
		await this.#base.show(options)
		const provider = this.#provider
		if (!provider || options.id !== this.#openedId) {
			throw new Error('Checkout smoke showed an unowned WebView')
		}
		this.#shown += 1
		const desktopProvider = desktopProviderId(provider)
		const url = operatorCheckoutEvidenceUrl(
			provider,
			this.#lastUrl.get(options.id) ?? '',
			this.#lastLoadedUrl.get(options.id) ?? null,
		)
		this.#fareBoundReady = desktopCheckoutIsReadyUrl(desktopProvider, url)
		const windows = await visibleWindows(this.#desktop)
		const ready = windows.filter(window => desktopCheckoutIsReadyUrl(desktopProvider, window.url))
		this.#officialOriginBound = ready.length === 1
		this.#visibleAfterShow = ready.length === 1 && ready[0]?.visible === true
	}

	async #close (options: Parameters<SellerCheckoutBrowserClient['close']>[0]) {
		const result = await this.#base.close(options)
		if (this.#provider && options.id === this.#openedId) {
			this.#closed += 1
		}
		this.#active.delete(options.id)
		return result
	}

	/** A URL change counts unless the provider's ready page has already loaded in that WebView. */
	#recordUrlChange (id: string | undefined, url: string): void {
		if (!id) {
			return
		}
		const loaded = this.#lastLoadedUrl.get(id) ?? null
		const readyLoaded = this.#provider !== null && loaded !== null &&
			desktopCheckoutIsReadyUrl(desktopProviderId(this.#provider), loaded)
		if (!readyLoaded) {
			this.#lastUrl.set(id, url)
		}
	}

	#traceUrlChange (url: string): void {
		if (TRACE && this.#traceUrlCount < 12) {
			this.#traceUrlCount += 1
			process.stdout.write(`[checkout] url ${safeUrl(url)}\n`)
		}
	}

	#recordPageLoaded (id: string | undefined, url: string | undefined): void {
		if (id && url) {
			this.#lastUrl.set(id, url)
			this.#lastLoadedUrl.set(id, url)
		}
		if (!TRACE) {
			return
		}
		process.stdout.write(`[checkout] loaded ${safeUrl(url)}\n`)
		const writePage = (label: string): void => {
			void checkoutPageDiagnostic(this.#desktop).then(value => {
				process.stdout.write(`[checkout] ${label} ${value}\n`)
			}).catch(() => undefined)
		}
		writePage('page')
		setTimeout(() => {
			writePage('page-settled')
		}, 5000)
	}

	#recordClosed (id: string | undefined, url: string | undefined): void {
		if (id) {
			this.#active.delete(id)
		}
		if (TRACE) {
			process.stdout.write(`[checkout] closed ${safeUrl(url)}\n`)
		}
	}

	static async create (
		base: SellerCheckoutBrowserClient,
		desktop: ElectronApplication,
	): Promise<TrackedCheckoutClient> {
		const tracked = new TrackedCheckoutClient(base, desktop)
		const urlChange = await base.addListener('urlChangeEvent', event => {
			tracked.#recordUrlChange(event.id, event.url)
			tracked.#traceUrlChange(event.url)
		})
		const pageLoaded = await base.addListener('browserPageLoaded', event => {
			tracked.#recordPageLoaded(event.id, event.url)
		})
		const closed = await base.addListener('closeEvent', event => {
			tracked.#recordClosed(event.id, event.url)
		})
		const message = await base.addListener('messageFromWebview', event => {
			if (TRACE) {
				traceWebviewMessage(event.detail)
			}
		})
		tracked.#handles.push(urlChange, pageLoaded, closed, message)
		return tracked
	}

	async begin (providerId: CheckoutSmokeProviderId): Promise<void> {
		if (this.#active.size !== 0) {
			throw new Error('Discovery left a checkout WebView open')
		}
		this.#provider = providerId
		this.#openedId = null
		this.#opened = 0
		this.#shown = 0
		this.#closed = 0
		this.#fareBoundReady = false
		this.#officialOriginBound = false
		this.#visibleAfterShow = false
		this.#traceUrlCount = 0
		await resetNetworkMetrics(this.#desktop)
	}

	suspend (): void {
		if (this.#active.size !== 0) {
			throw new Error('Checkout WebView is still active')
		}
		this.#provider = null
		this.#openedId = null
	}

	activeCheckoutId (): string | null {
		return this.#openedId && this.#active.has(this.#openedId) ? this.#openedId : null
	}

	async evidence (oneUseHandoffConsumed: boolean): Promise<CheckoutSmokeEvidence> {
		const metrics = await networkMetrics(this.#desktop)
		if (TRACE && metrics.diagnostic) {
			process.stdout.write(`[checkout] diagnostic ${metrics.diagnostic}\n`)
		}
		const checkoutWindows = await visibleWindows(this.#desktop)
		return {
			oneUseHandoffConsumed,
			fareBoundReady: this.#fareBoundReady,
			readyState: this.#provider && this.#fareBoundReady ? READY_STATES[this.#provider] : null,
			officialOriginBound: this.#officialOriginBound,
			visibleAfterShow: this.#visibleAfterShow,
			openedWebViews: this.#opened,
			shownWebViews: this.#shown,
			closedWebViews: this.#closed,
			activeAfterClose: checkoutWindows.length,
			networkRequests: metrics.networkRequests,
			cartOrderPaymentRequests: metrics.cartOrderPaymentRequests,
		}
	}

	async close (): Promise<void> {
		await Promise.all(this.#handles.map(handle => handle.remove()))
	}
}

export interface OperatorCheckoutElectronHarness {
	client: SellerCheckoutBrowserClient
	tracker: TrackedCheckoutClient
	/** The desktop app's own DB transport, through its validated IPC bridge. */
	dbTransport: Transport
	close (): Promise<void>
}

/** Launch the exact production Electron checkout bridge with isolated temporary app data. */
export const createOperatorCheckoutElectronHarness = async (
	appRoot: string,
): Promise<OperatorCheckoutElectronHarness> => {
	const profile = await mkdtemp(join(tmpdir(), 'bahnsparer-operator-checkout-smoke-'))
	let desktop: ElectronApplication | null = null
	try {
		desktop = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: appRoot })
		const page = await desktop.firstWindow()
		await page.waitForLoadState('domcontentloaded')
		await desktop.evaluate(() => {
			Reflect.set(globalThis, '__name', new Function('value', 'return value'))
		})
		await installNetworkBoundary(desktop)
		const bridge = await rendererBridge(page)
		const base = createDesktopSellerCheckoutBrowserClient(bridge)
		if (!base) {
			throw new Error('Electron checkout client unavailable')
		}
		const tracker = await TrackedCheckoutClient.create(base, desktop)
		return {
			client: tracker.client,
			tracker,
			dbTransport: desktopDbTransport(page),
			close: async () => {
				await tracker.close()
				if (desktop) {
					await closeOwnedElectron(desktop)
				}
				await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
			},
		}
	} catch (error) {
		if (desktop) {
			await closeOwnedElectron(desktop).catch(() => undefined)
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
		throw error
	}
}
