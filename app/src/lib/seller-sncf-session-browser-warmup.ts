import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import {
	handleBrowserMessage, isForeignBrowser, warmUrl, type BrowserSessionState,
} from './seller-sncf-session-browser-state.js'
import { SNCF_ORIGIN } from './seller-sncf-session-bff.js'
import { safeText } from './seller-sncf-session-telemetry.js'

export const SNCF_WARM_URL = `${SNCF_ORIGIN}/en-en`

const LEFT_WARM_PAGE = 'SNCF browser left its warm page'
const MAX_BROWSER_ID_LENGTH = 200

type UrlEvent = { id?: string, url: string }
type LoadEvent = { id?: string, url?: string }

export interface BrowserSessionContext {
	state: BrowserSessionState
	client: SellerCheckoutBrowserClient
	channel: string
	destroy (closeView: boolean): Promise<void>
}

/** Handle queued events that arrived before the browser id was known. */
const replay = <E extends { id?: string }>(queue: E[], activeId: string, handle: (event: E) => void): void => {
	for (const event of queue.splice(0)) {
		if (event.id === activeId) {
			handle(event)
		}
	}
}

/**
 * Opens the hidden warm page and settles once it has loaded. Its listeners stay registered
 * for the whole session: a later navigation away or a closed view ends the session.
 */
class BrowserWarmup {
	private settled = false
	private readonly timer: ReturnType<typeof setTimeout>
	private readonly queuedUrls: UrlEvent[] = []
	private readonly queuedLoads: LoadEvent[] = []
	private readonly queuedCloses: UrlEvent[] = []
	private readonly context: BrowserSessionContext
	private readonly resolve: () => void
	private readonly reject: (error: Error) => void

	constructor (
		context: BrowserSessionContext,
		resolve: () => void,
		reject: (error: Error) => void,
		timeoutMs: number,
	) {
		this.context = context
		this.resolve = resolve
		this.reject = reject
		this.timer = setTimeout(() => {
			this.fail('SNCF browser warmup timed out')
		}, timeoutMs)
	}

	start (): void {
		void this.open().catch((error: unknown) => {
			this.fail(error instanceof Error ? error.message : 'SNCF browser warmup failed')
		})
	}

	private get state (): BrowserSessionState {
		return this.context.state
	}

	private async open (): Promise<void> {
		const { client, channel } = this.context
		await this.track(client.addListener('urlChangeEvent', event => {
			this.deliver(event, this.queuedUrls, queued => this.handleUrl(queued))
		}))
		await this.track(client.addListener('browserPageLoaded', event => {
			this.deliver(event, this.queuedLoads, queued => this.handleLoaded(queued))
		}))
		await this.track(client.addListener('closeEvent', event => {
			this.deliver(event, this.queuedCloses, queued => this.handleClose(queued))
		}))
		await this.track(client.addListener('messageFromWebview', event => {
			handleBrowserMessage(this.state, channel, event)
		}))
		const opened = await client.openWebView({
			url: SNCF_WARM_URL,
			hidden: true,
			persistWebViewData: true,
			openBlankTargetInWebView: true,
		})
		this.state.activeId = opened.id
		if (!safeText(opened.id, MAX_BROWSER_ID_LENGTH)) {
			this.fail('Invalid SNCF browser id')
			return
		}
		replay(this.queuedUrls, opened.id, event => this.handleUrl(event))
		replay(this.queuedLoads, opened.id, event => this.handleLoaded(event))
		replay(this.queuedCloses, opened.id, event => this.handleClose(event))
	}

	/** Keep each listener handle as soon as it exists so a later failure still removes it. */
	private async track (listener: Promise<PluginListenerHandle>): Promise<void> {
		this.state.handles.push(await listener)
	}

	/** Queue events until the browser id is known, then handle them directly. */
	private deliver<E> (event: E, queue: E[], handle: (event: E) => void): void {
		if (this.state.activeId === null) {
			queue.push(event)
			return
		}
		handle(event)
	}

	private ignores (id: string | undefined): boolean {
		return (this.settled && this.state.closed) || isForeignBrowser(this.state, id)
	}

	private leaveWarmPage (): void {
		if (this.settled) {
			void this.context.destroy(true)
		} else {
			this.fail(LEFT_WARM_PAGE)
		}
	}

	private handleUrl (event: UrlEvent): void {
		if (this.ignores(event.id)) {
			return
		}
		if (!warmUrl(event.url)) {
			this.leaveWarmPage()
			return
		}
		this.state.currentUrl = event.url
	}

	private handleLoaded (event: LoadEvent): void {
		if (this.ignores(event.id)) {
			return
		}
		const loadedUrl = event.url ?? this.state.currentUrl
		if (!warmUrl(loadedUrl)) {
			this.leaveWarmPage()
			return
		}
		this.state.currentUrl = loadedUrl
		this.ready()
	}

	private handleClose (event: UrlEvent): void {
		if (isForeignBrowser(this.state, event.id)) {
			return
		}
		if (this.settled) {
			void this.context.destroy(false)
		} else {
			this.fail('SNCF browser session closed during warmup')
		}
	}

	private ready (): void {
		if (this.settled || !this.state.activeId || !warmUrl(this.state.currentUrl)) {
			return
		}
		this.settled = true
		clearTimeout(this.timer)
		this.resolve()
	}

	private fail (message: string): void {
		if (this.settled) {
			return
		}
		this.settled = true
		clearTimeout(this.timer)
		void this.context.destroy(true).then(() => {
			this.reject(new Error(message))
		})
	}
}

/** Open the hidden warm SNCF page; rejects after closing it on timeout, navigation away or close. */
export const warmUpBrowserSession = (context: BrowserSessionContext, timeoutMs: number): Promise<void> =>
	new Promise<void>((resolve, reject) => {
		new BrowserWarmup(context, resolve, reject, timeoutMs).start()
	})
