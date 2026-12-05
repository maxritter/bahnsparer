import type { PluginListenerHandle } from '@capacitor/core'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'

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

const READY_MESSAGE = 'bahnsparer-seller-ready'
const ERROR_MESSAGE = 'bahnsparer-seller-error'

/** Open a provider page only after a trusted local flow has prepared the exact fare. */
export const createSellerCheckoutRuntime = ({
	client, flows, timeoutMs = 45_000,
}: SellerCheckoutRuntimeOptions): SellerCheckoutRuntime => ({
	async open (href) {
		const state = parseAutomatedSellerCheckoutLink(href)
		if (!state) throw new Error('Ung\u00fcltiger Anbieter-Checkout')
		const flow = flows.find(candidate => candidate.providerId === state.providerId)
		if (!flow) throw new Error('Dieser Anbieter-Checkout ist nicht verf\u00fcgbar')
		const pinsLoadedReadyUrl = flow.providerId === 'cd' || flow.providerId === 'cd-reservation'
		const entryUrl = flow.entryUrl(state)
		if (!flow.allowsUrl(entryUrl, state)) throw new Error('Ung\u00fcltiges Anbieterziel')

		let activeId: string | null = null
		let lastUrl = entryUrl
		let lastLoadedUrl: string | null = null
		let pinnedReadyUrl: string | null = null
		let pinnedReadyInjected = false
		let settled = false
		let flowFinished = false
		let hasLoaded = false
		let timer: ReturnType<typeof setTimeout> | null = null
		const handles: PluginListenerHandle[] = []
		const queuedUrls: string[] = []
		const queuedLoadedUrls: Array<string | null> = []
		const injectionTimers = new Set<ReturnType<typeof setTimeout>>()

		const cleanup = async (): Promise<void> => {
			if (timer !== null) clearTimeout(timer)
			for (const injectionTimer of injectionTimers) clearTimeout(injectionTimer)
			injectionTimers.clear()
			await Promise.all(handles.map(handle => handle.remove()))
		}
		const finishFlow = (outcome: 'ready' | 'failed'): void => {
			if (flowFinished) return
			flowFinished = true
			try {
				flow.finish?.(state, outcome)
			} catch {
				// Checkout cleanup must not strand an otherwise closable native WebView.
			}
		}

		let resolveOpen!: () => void
		let rejectOpen!: (reason: Error) => void
		const openPromise = new Promise<void>((resolve, reject) => {
			resolveOpen = resolve
			rejectOpen = reject
		})
		const fail = async (message: string): Promise<void> => {
			if (settled) { return }
			settled = true
			finishFlow('failed')
			await cleanup()
			if (activeId) { await client.close({ id: activeId }).catch(() => undefined) }
			rejectOpen(new Error(message))
		}

		const validateUrl = async (url: string): Promise<boolean> => {
			if (!activeId || settled) { return false }
			lastUrl = url
			if (!flow.allowsUrl(url, state)) {
				await fail('Der Anbieter hat den vorbereiteten Buchungsweg verlassen')
				return false
			}
			return true
		}

		const runForUrl = async (url: string, verifiedLoaded = false): Promise<void> => {
			if (!await validateUrl(url)) { return }
			const id = activeId
			if (!id || (!verifiedLoaded && lastUrl !== url)) { return }
			const code = flow.scriptFor(url, state)
			if (code) { await client.executeScript({ id, code }) }
		}

		const scheduleForUrl = (url: string): void => {
			const injectionTimer = setTimeout(() => {
				injectionTimers.delete(injectionTimer)
				if (!hasLoaded || settled || lastUrl !== url) { return }
				// SPA history changes have no page-load event. A simultaneous full
				// navigation may destroy this provisional context, so its load event retries.
				void runForUrl(url).catch(() => undefined)
			}, 0)
			injectionTimers.add(injectionTimer)
		}

		try {
			handles.push(await client.addListener('urlChangeEvent', event => {
					if (activeId === null) { queuedUrls.push(event.url); return }
					if (event.id !== undefined && event.id !== activeId) return
					if (pinsLoadedReadyUrl && pinnedReadyUrl) return
					void validateUrl(event.url).then(valid => {
						if (valid && !(pinsLoadedReadyUrl && flow.isReadyUrl(event.url, state))) {
							scheduleForUrl(event.url)
						}
					}).catch(error => void fail(
						error instanceof Error ? error.message : 'Anbieter-Checkout fehlgeschlagen',
					))
				}))
				handles.push(await client.addListener('browserPageLoaded', event => {
					if (activeId === null) { queuedLoadedUrls.push(event.url ?? null); return }
					if (event.id !== undefined && event.id !== activeId) return
					hasLoaded = true
					lastLoadedUrl = event.url ?? lastUrl
					if (pinsLoadedReadyUrl && flow.isReadyUrl(lastLoadedUrl, state)) {
						pinnedReadyUrl = lastLoadedUrl
						if (pinnedReadyInjected) return
						pinnedReadyInjected = true
					}
					void runForUrl(lastLoadedUrl, pinsLoadedReadyUrl).catch(error => void fail(
						error instanceof Error ? error.message : 'Anbieter-Checkout fehlgeschlagen',
					))
				}))
				handles.push(await client.addListener('closeEvent', event => {
					if (activeId !== null && event.id !== undefined && event.id !== activeId) return
					void fail('Anbieter-Checkout geschlossen')
				}))
				handles.push(await client.addListener('messageFromWebview', event => {
					if (activeId === null || (event.id !== undefined && event.id !== activeId) || settled) return
					if (event.detail?.providerId !== state.providerId) return
					if (event.detail?.kind === ERROR_MESSAGE) {
						void fail(typeof event.detail.message === 'string'
							? event.detail.message : 'Anbieter-Checkout fehlgeschlagen')
						return
					}
					const readyUrl = pinsLoadedReadyUrl && pinnedReadyUrl ? pinnedReadyUrl : lastUrl
					if (event.detail?.kind !== READY_MESSAGE || !flow.isReadyUrl(readyUrl, state)) return
					settled = true
					void (async () => {
						await cleanup()
						try {
							await client.show({ id: activeId as string })
							finishFlow('ready')
							resolveOpen()
						} catch (error) {
							finishFlow('failed')
							if (activeId) { await client.close({ id: activeId }).catch(() => undefined) }
							rejectOpen(error instanceof Error ? error : new Error('Anbieter-Checkout fehlgeschlagen'))
						}
					})()
				}))

				const opened = await client.openWebView({
					url: entryUrl,
					title: flow.title ?? 'Anbieter',
					hidden: true,
					persistWebViewData: flow.persistWebViewData === true,
					openBlankTargetInWebView: true,
				})
				activeId = opened.id
				for (const url of queuedUrls.splice(0)) await validateUrl(url)
				for (const url of queuedLoadedUrls.splice(0)) {
					hasLoaded = true
					lastLoadedUrl = url ?? lastUrl
					await runForUrl(lastLoadedUrl, pinsLoadedReadyUrl)
				}
				timer = setTimeout(() => {
					void fail('Der Anbieter-Checkout hat nicht rechtzeitig geantwortet')
				}, timeoutMs)
		} catch (error) {
			await fail(error instanceof Error ? error.message : 'Anbieter-Checkout fehlgeschlagen')
		}
		await openPromise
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
