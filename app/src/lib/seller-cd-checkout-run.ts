import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import type { CdFareEvidence } from './seller-cd-types.js'
import {
	CD_ENTRY_URL, type CdFareProof, type CdWebInput, type CdWebInputRejection,
} from './seller-cd-checkout-input.js'
import { cdEvidenceFrom, cdFareProofFrom, cdSelectionProofFrom } from './seller-cd-checkout-proof.js'
import { cdPageScript, exactCdPage } from './seller-cd-checkout-script.js'
import { CD_SELLER_ID } from './seller-cd-values.js'

export interface CdFareEvidenceDiagnostic {
	phase:
		| 'input-accepted' | 'input-rejected' | 'random-rejected'
		| 'listeners-ready' | 'browser-opening' | 'browser-opened' | 'setup-failed'
		| 'page-rejected' | 'script-failed' | 'browser-closed' | 'quote-error'
		| 'fare-proof-rejected' | 'selection-rejected' | 'success' | 'timeout'
	reason?: CdWebInputRejection
}

export type CdDiagnose = (diagnostic: CdFareEvidenceDiagnostic) => void

interface UrlEvent {
	id?: string
	url: string
}

interface LoadEvent {
	id?: string
	url?: string
}

interface WebviewMessageEvent {
	id?: string
	detail?: Record<string, unknown>
}

/** One hidden CD session that proves a fare, then closes; it settles exactly once. */
export class CdFareEvidenceRun {
	private readonly client: SellerCheckoutBrowserClient
	private readonly input: CdWebInput
	private readonly requestId: string
	private readonly diagnose: CdDiagnose
	private readonly handles: PluginListenerHandle[] = []
	private readonly queuedUrls: UrlEvent[] = []
	private readonly queuedLoads: LoadEvent[] = []
	private readonly result: Promise<CdFareEvidence | null>
	private resolveResult: (value: CdFareEvidence | null) => void = () => undefined
	private activeId: string | null = null
	private lastUrl = CD_ENTRY_URL
	private settled = false
	private timer: ReturnType<typeof setTimeout> | null = null
	private fareProof: CdFareProof | null = null

	constructor (client: SellerCheckoutBrowserClient, input: CdWebInput, requestId: string, diagnose: CdDiagnose) {
		this.client = client
		this.input = input
		this.requestId = requestId
		this.diagnose = diagnose
		this.result = new Promise<CdFareEvidence | null>(resolve => {
			this.resolveResult = resolve
		})
	}

	async run (timeoutMs: number): Promise<CdFareEvidence | null> {
		try {
			await this.listen()
			await this.open()
			this.timer = setTimeout(() => {
				this.diagnose({ phase: 'timeout' })
				void this.finish(null)
			}, timeoutMs)
		} catch {
			this.diagnose({ phase: 'setup-failed' })
			await this.finish(null)
		}
		return this.result
	}

	private async listen (): Promise<void> {
		const registrations = [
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
		// Register in order and keep each handle at once, so a failed later
		// registration still removes the earlier listeners on cleanup.
		for (const register of registrations) {
			this.handles.push(await register())
		}
		this.diagnose({ phase: 'listeners-ready' })
	}

	private async open (): Promise<void> {
		this.diagnose({ phase: 'browser-opening' })
		const opened = await this.client.openWebView({
			url: CD_ENTRY_URL,
			hidden: true,
			persistWebViewData: true,
			openBlankTargetInWebView: true,
		})
		this.activeId = opened.id
		this.diagnose({ phase: 'browser-opened' })
		for (const event of this.queuedUrls.splice(0)) {
			if (!this.otherWindow(event.id)) {
				await this.followUrl(event.url)
			}
		}
		for (const event of this.queuedLoads.splice(0)) {
			if (!this.otherWindow(event.id)) {
				this.rememberUrl(event.url)
				await this.inject()
			}
		}
	}

	private otherWindow (id: string | undefined): boolean {
		return id !== undefined && id !== this.activeId
	}

	private rememberUrl (url: string | undefined): void {
		if (url) {
			this.lastUrl = url
		}
	}

	private async followUrl (url: string): Promise<void> {
		this.lastUrl = url
		if (!exactCdPage(url)) {
			await this.finish(null)
		}
	}

	private onUrlChange (event: UrlEvent): void {
		if (this.activeId === null) {
			this.queuedUrls.push(event)
			return
		}
		if (!this.otherWindow(event.id)) {
			void this.followUrl(event.url)
		}
	}

	private onPageLoaded (event: LoadEvent): void {
		if (this.activeId === null) {
			this.queuedLoads.push(event)
			return
		}
		if (this.otherWindow(event.id)) {
			return
		}
		this.rememberUrl(event.url)
		void this.inject().catch(() => {
			this.diagnose({ phase: 'script-failed' })
			return this.finish(null)
		})
	}

	private onClose (event: UrlEvent): void {
		if (this.activeId !== null && this.otherWindow(event.id)) {
			return
		}
		this.diagnose({ phase: 'browser-closed' })
		void this.finish(null)
	}

	private acceptsMessage (event: WebviewMessageEvent): event is WebviewMessageEvent & { detail: Record<string, unknown> } {
		if (this.activeId === null || this.otherWindow(event.id) || this.settled) {
			return false
		}
		return event.detail?.providerId === CD_SELLER_ID && event.detail.requestId === this.requestId
	}

	private onMessage (event: WebviewMessageEvent): void {
		if (!this.acceptsMessage(event)) {
			return
		}
		const { detail } = event
		if (detail.kind === 'bahnsparer-cd-quote-error') {
			this.diagnose({ phase: 'quote-error' })
			void this.finish(null)
		} else if (detail.kind === 'bahnsparer-cd-fare-proof') {
			this.onFareProof(detail.proof)
		} else if (detail.kind === 'bahnsparer-cd-selection-ready') {
			this.onSelection(detail.proof)
		}
	}

	private onFareProof (proof: unknown): void {
		this.fareProof = cdFareProofFrom(proof, this.input)
		if (!this.fareProof) {
			this.diagnose({ phase: 'fare-proof-rejected' })
			void this.finish(null)
		}
	}

	private onSelection (proof: unknown): void {
		const fareProof = this.fareProof
		if (!fareProof) {
			return
		}
		const selection = cdSelectionProofFrom(proof, this.input, fareProof)
		this.diagnose({ phase: selection ? 'success' : 'selection-rejected' })
		void this.finish(selection ? cdEvidenceFrom(fareProof, selection) : null)
	}

	private async inject (): Promise<void> {
		if (!this.activeId || this.settled) {
			return
		}
		const page = exactCdPage(this.lastUrl)
		if (!page) {
			this.diagnose({ phase: 'page-rejected' })
			await this.finish(null)
			return
		}
		if (page === 'transition') {
			return
		}
		const code = cdPageScript(this.input, page, 'quote', this.requestId, this.fareProof)
		await this.client.executeScript({ id: this.activeId, code })
	}

	private async cleanup (): Promise<void> {
		if (this.timer !== null) {
			clearTimeout(this.timer)
		}
		await Promise.all(this.handles.map(handle => handle.remove()))
	}

	private async finish (result: CdFareEvidence | null): Promise<void> {
		if (this.settled) {
			return
		}
		this.settled = true
		await this.cleanup()
		if (this.activeId) {
			await this.client.close({ id: this.activeId }).catch(() => undefined)
		}
		this.resolveResult(result)
	}
}
