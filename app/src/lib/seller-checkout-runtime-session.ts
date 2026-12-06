import type { PluginListenerHandle } from '@capacitor/core'
import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import type { SellerCheckoutBrowserClient, SellerCheckoutFlow } from './seller-checkout-runtime.js'

export const READY_MESSAGE = 'bahnsparer-seller-ready'
export const ERROR_MESSAGE = 'bahnsparer-seller-error'

const CHECKOUT_FAILED = 'Anbieter-Checkout fehlgeschlagen'

const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : CHECKOUT_FAILED

type Timer = ReturnType<typeof setTimeout>

interface UrlEvent { id?: string, url: string }
interface LoadedEvent { id?: string, url?: string }
interface WebviewMessageEvent { id?: string, detail?: Record<string, unknown> }

export interface SellerCheckoutSessionOptions {
	client: SellerCheckoutBrowserClient
	flow: SellerCheckoutFlow
	state: AutomatedSellerCheckoutState
	entryUrl: string
	timeoutMs: number
}

/** One hidden provider WebView preparation, revealed only after the trusted flow reports readiness. */
export class SellerCheckoutSession {
	private readonly client: SellerCheckoutBrowserClient
	private readonly flow: SellerCheckoutFlow
	private readonly state: AutomatedSellerCheckoutState
	private readonly entryUrl: string
	private readonly timeoutMs: number
	private readonly pinsLoadedReadyUrl: boolean

	private activeId: string | null = null
	private lastUrl: string
	private pinnedReadyUrl: string | null = null
	private pinnedReadyInjected = false
	private settled = false
	private flowFinished = false
	private hasLoaded = false
	private timer: Timer | null = null
	private readonly handles: PluginListenerHandle[] = []
	private readonly queuedUrls: string[] = []
	private readonly queuedLoadedUrls: Array<string | null> = []
	private readonly injectionTimers = new Set<Timer>()

	private readonly done: Promise<void>
	private resolveOpen: () => void = () => undefined
	private rejectOpen: (reason: Error) => void = () => undefined

	constructor (options: SellerCheckoutSessionOptions) {
		this.client = options.client
		this.flow = options.flow
		this.state = options.state
		this.entryUrl = options.entryUrl
		this.timeoutMs = options.timeoutMs
		this.lastUrl = options.entryUrl
		this.pinsLoadedReadyUrl = this.flow.providerId === 'cd' || this.flow.providerId === 'cd-reservation'
		this.done = new Promise<void>((resolve, reject) => {
			this.resolveOpen = resolve
			this.rejectOpen = reject
		})
	}

	async run (): Promise<void> {
		try {
			await this.listen()
			await this.openHidden()
		} catch (error) {
			await this.fail(errorMessage(error))
		}
		await this.done
	}

	private async listen (): Promise<void> {
		// Register one at a time so cleanup removes every handle added before a failure.
		const registrations: Array<() => Promise<PluginListenerHandle>> = [
			() => this.client.addListener('urlChangeEvent', event => {
				this.onUrlChange(event)
			}),
			() => this.client.addListener('browserPageLoaded', event => {
				this.onPageLoaded(event)
			}),
			() => this.client.addListener('closeEvent', event => {
				this.onClose(event)
			}),
			() => this.client.addListener('messageFromWebview', event => {
				this.onMessage(event)
			}),
		]
		for (const register of registrations) {
			this.handles.push(await register())
		}
	}

	private async openHidden (): Promise<void> {
		const opened = await this.client.openWebView({
			url: this.entryUrl,
			title: this.flow.title ?? 'Anbieter',
			hidden: true,
			persistWebViewData: this.flow.persistWebViewData === true,
			openBlankTargetInWebView: true,
		})
		this.activeId = opened.id
		for (const url of this.queuedUrls.splice(0)) {
			await this.validateUrl(url)
		}
		for (const url of this.queuedLoadedUrls.splice(0)) {
			this.hasLoaded = true
			await this.runForUrl(url ?? this.lastUrl, this.pinsLoadedReadyUrl)
		}
		this.timer = setTimeout(() => {
			void this.fail('Der Anbieter-Checkout hat nicht rechtzeitig geantwortet')
		}, this.timeoutMs)
	}

	private ownsEvent (id: string | undefined): boolean {
		return id === undefined || id === this.activeId
	}

	private readyUrlIsPinned (): boolean {
		return Boolean(this.pinsLoadedReadyUrl && this.pinnedReadyUrl)
	}

	private readyUrl (): string {
		return this.readyUrlIsPinned() && this.pinnedReadyUrl ? this.pinnedReadyUrl : this.lastUrl
	}

	private isPinnedReadyUrl (url: string): boolean {
		return this.pinsLoadedReadyUrl && this.flow.isReadyUrl(url, this.state)
	}

	private onUrlChange (event: UrlEvent): void {
		if (this.activeId === null) {
			this.queuedUrls.push(event.url)
			return
		}
		if (!this.ownsEvent(event.id) || this.readyUrlIsPinned()) {
			return
		}
		void this.validateUrl(event.url)
			.then(valid => {
				if (valid && !this.isPinnedReadyUrl(event.url)) {
					this.scheduleForUrl(event.url)
				}
			})
			.catch(error => this.failWith(error))
	}

	/** Pin the first loaded ready page; a repeated load of it must not inject again. */
	private skipsPinnedReinjection (loadedUrl: string): boolean {
		if (!this.isPinnedReadyUrl(loadedUrl)) {
			return false
		}
		this.pinnedReadyUrl = loadedUrl
		if (this.pinnedReadyInjected) {
			return true
		}
		this.pinnedReadyInjected = true
		return false
	}

	private onPageLoaded (event: LoadedEvent): void {
		if (this.activeId === null) {
			this.queuedLoadedUrls.push(event.url ?? null)
			return
		}
		if (!this.ownsEvent(event.id)) {
			return
		}
		this.hasLoaded = true
		const loadedUrl = event.url ?? this.lastUrl
		if (this.skipsPinnedReinjection(loadedUrl)) {
			return
		}
		void this.runForUrl(loadedUrl, this.pinsLoadedReadyUrl).catch(error => this.failWith(error))
	}

	private onClose (event: UrlEvent): void {
		if (this.activeId !== null && !this.ownsEvent(event.id)) {
			return
		}
		void this.fail('Anbieter-Checkout geschlossen')
	}

	private acceptsMessage (event: WebviewMessageEvent): boolean {
		return this.ownsEvent(event.id) && !this.settled
	}

	private onMessage (event: WebviewMessageEvent): void {
		const id = this.activeId
		const detail = event.detail
		if (id === null || !this.acceptsMessage(event) || detail?.providerId !== this.state.providerId) {
			return
		}
		if (detail.kind === ERROR_MESSAGE) {
			void this.fail(typeof detail.message === 'string' ? detail.message : CHECKOUT_FAILED)
			return
		}
		if (detail.kind !== READY_MESSAGE || !this.flow.isReadyUrl(this.readyUrl(), this.state)) {
			return
		}
		this.settled = true
		void this.reveal(id)
	}

	private async reveal (id: string): Promise<void> {
		await this.cleanup()
		try {
			await this.client.show({ id })
			this.finishFlow('ready')
			this.resolveOpen()
		} catch (error) {
			this.finishFlow('failed')
			await this.closeActive()
			this.rejectOpen(error instanceof Error ? error : new Error(CHECKOUT_FAILED))
		}
	}

	private async cleanup (): Promise<void> {
		if (this.timer !== null) {
			clearTimeout(this.timer)
		}
		for (const injectionTimer of this.injectionTimers) {
			clearTimeout(injectionTimer)
		}
		this.injectionTimers.clear()
		await Promise.all(this.handles.map(handle => handle.remove()))
	}

	private finishFlow (outcome: 'ready' | 'failed'): void {
		if (this.flowFinished) {
			return
		}
		this.flowFinished = true
		try {
			this.flow.finish?.(this.state, outcome)
		} catch {
			// Checkout cleanup must not strand an otherwise closable native WebView.
		}
	}

	private async closeActive (): Promise<void> {
		if (this.activeId) {
			await this.client.close({ id: this.activeId }).catch(() => undefined)
		}
	}

	private failWith (error: unknown): void {
		void this.fail(errorMessage(error))
	}

	private async fail (message: string): Promise<void> {
		if (this.settled) {
			return
		}
		this.settled = true
		this.finishFlow('failed')
		await this.cleanup()
		await this.closeActive()
		this.rejectOpen(new Error(message))
	}

	private async validateUrl (url: string): Promise<boolean> {
		if (!this.activeId || this.settled) {
			return false
		}
		this.lastUrl = url
		if (!this.flow.allowsUrl(url, this.state)) {
			await this.fail('Der Anbieter hat den vorbereiteten Buchungsweg verlassen')
			return false
		}
		return true
	}

	private async runForUrl (url: string, verifiedLoaded = false): Promise<void> {
		if (!await this.validateUrl(url)) {
			return
		}
		const id = this.activeId
		if (!id || (!verifiedLoaded && this.lastUrl !== url)) {
			return
		}
		const code = this.flow.scriptFor(url, this.state)
		if (code) {
			await this.client.executeScript({ id, code })
		}
	}

	private scheduleForUrl (url: string): void {
		const injectionTimer = setTimeout(() => {
			this.injectionTimers.delete(injectionTimer)
			if (!this.hasLoaded || this.settled || this.lastUrl !== url) {
				return
			}
			// SPA history changes have no page-load event. A simultaneous full
			// navigation may destroy this provisional context, so its load event retries.
			void this.runForUrl(url).catch(() => undefined)
		}, 0)
		this.injectionTimers.add(injectionTimer)
	}
}
