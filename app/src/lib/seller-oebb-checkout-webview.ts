import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import type { OebbExactFareContext, OebbExactFareResolution } from './seller-oebb.js'
import { failedResolution, resolutionFrom } from './seller-oebb-checkout-fares.js'
import { OEBB_ORIGIN } from './seller-oebb-checkout-proof.js'
import type { OebbPage } from './seller-oebb-checkout-scripts.js'
import type { OebbCheckoutHandoffStore } from './seller-oebb-checkout-store.js'
import { OEBB_SELLER_ID } from './seller-oebb-values.js'

export const OEBB_ENTRY_URL = `${OEBB_ORIGIN}/en/ticket`

/** Each checkout path and the page it names. */
const PAGE_BY_PATH: ReadonlyMap<string, OebbPage> = new Map([
	['/en/ticket', 'entry'],
	['/en/ticket/timetable', 'timetable'],
	['/en/ticket/offer', 'offer'],
	['/en/ticket/offer/reservation', 'reservation'],
])

/** Everything one hidden quote page needs. */
interface QuotePage {
	client: SellerCheckoutBrowserClient
	store: OebbCheckoutHandoffStore
	timeoutMs: number
	context: OebbExactFareContext
	requestId: string
	script: string
}

type PageMessage = Record<string, unknown> | undefined

const exactOebbUrl = (url: URL): boolean =>
	url.protocol === 'https:' && url.origin === OEBB_ORIGIN && !url.search && !url.hash

/** The official OEBB checkout page a URL names exactly, or null. */
export const exactOebbPage = (rawUrl: string): OebbPage | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	return exactOebbUrl(url) ? PAGE_BY_PATH.get(url.pathname) ?? null : null
}

/** The resolution a page message settles, or null when it is not this quote's final answer. */
const messageResolution = (detail: PageMessage, page: QuotePage): OebbExactFareResolution | null => {
	if (detail?.providerId !== OEBB_SELLER_ID || detail.requestId !== page.requestId) {
		return null
	}
	if (detail.kind === 'bahnsparer-oebb-quote-error') {
		return failedResolution(detail.code)
	}
	return detail.kind === 'bahnsparer-oebb-quote-ready'
		? resolutionFrom(detail.fares, page.context, page.store)
		: null
}

/** One hidden official page: the proof is injected once it loads and the run settles exactly once. */
class QuoteRun {
	readonly result: Promise<OebbExactFareResolution>
	private activeId: string | null = null
	private settled = false
	private timer: ReturnType<typeof setTimeout> | null = null
	private queuedLoad = false
	private readonly handles: PluginListenerHandle[] = []
	private resolveResult: (value: OebbExactFareResolution) => void = () => undefined

	constructor (private readonly page: QuotePage) {
		this.result = new Promise(resolve => {
			this.resolveResult = resolve
		})
	}

	async start (): Promise<void> {
		try {
			await this.listen()
			await this.open()
		} catch {
			await this.failNetwork()
		}
	}

	private fromOtherPage (id: string | undefined): boolean {
		return this.activeId !== null && id !== undefined && id !== this.activeId
	}

	private async keep (handle: Promise<PluginListenerHandle>): Promise<void> {
		this.handles.push(await handle)
	}

	private async listen (): Promise<void> {
		const { client } = this.page
		await this.keep(client.addListener('urlChangeEvent', event => {
			if (!this.fromOtherPage(event.id) && exactOebbPage(event.url) !== 'entry') {
				void this.finish(failedResolution('blocked'))
			}
		}))
		await this.keep(client.addListener('browserPageLoaded', event => {
			this.pageLoaded(event.id)
		}))
		await this.keep(client.addListener('closeEvent', event => {
			if (!this.fromOtherPage(event.id)) {
				void this.failNetwork()
			}
		}))
		await this.keep(client.addListener('messageFromWebview', event => {
			this.message(event.id, event.detail)
		}))
	}

	private pageLoaded (id: string | undefined): void {
		if (this.activeId === null) {
			this.queuedLoad = true
			return
		}
		if (!this.fromOtherPage(id)) {
			void this.inject().catch(() => this.failNetwork())
		}
	}

	private message (id: string | undefined, detail: PageMessage): void {
		if (this.activeId === null || this.fromOtherPage(id) || this.settled) {
			return
		}
		const result = messageResolution(detail, this.page)
		if (result) {
			void this.finish(result)
		}
	}

	private async open (): Promise<void> {
		const opened = await this.page.client.openWebView({
			url: OEBB_ENTRY_URL,
			hidden: true,
			persistWebViewData: false,
			openBlankTargetInWebView: true,
		})
		this.activeId = opened.id
		if (this.queuedLoad) {
			await this.inject()
		}
		this.timer = setTimeout(() => {
			void this.failNetwork()
		}, this.page.timeoutMs)
	}

	private async inject (): Promise<void> {
		if (!this.activeId || this.settled) {
			return
		}
		await this.page.client.executeScript({ id: this.activeId, code: this.page.script })
	}

	private failNetwork (): Promise<void> {
		return this.finish(failedResolution('network'))
	}

	private async cleanup (): Promise<void> {
		if (this.timer !== null) {
			clearTimeout(this.timer)
		}
		await Promise.all(this.handles.map(handle => handle.remove()))
	}

	private async finish (result: OebbExactFareResolution): Promise<void> {
		if (this.settled) {
			return
		}
		this.settled = true
		await this.cleanup()
		if (this.activeId) {
			await this.page.client.close({ id: this.activeId }).catch(() => undefined)
		}
		this.resolveResult(result)
	}
}

/** Open the hidden official page, inject the proof once it loads and settle exactly once. */
export const runQuotePage = async (page: QuotePage): Promise<OebbExactFareResolution> => {
	const run = new QuoteRun(page)
	await run.start()
	return run.result
}
