import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import type { PluginListenerHandle } from '@capacitor/core'
import {
	createDesktopSellerCheckoutBrowserClient,
	desktopCheckoutIsReadyUrl,
	type DesktopCheckoutProviderId,
} from '../src/lib/seller-checkout-desktop.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type {
	CheckoutSmokeProviderId, OperatorCheckoutReadyState,
} from './operator-checkout-smoke-lib.js'

interface RendererCheckoutBridge {
	openWebView (options: {
		url: string
		hidden: true
		persistWebViewData: boolean
		openBlankTargetInWebView: true
	}): Promise<{ id: string }>
	executeScript (options: { id: string, code: string }): Promise<void>
	show (options: { id: string }): Promise<void>
	close (options: { id: string }): Promise<unknown>
	onEvent (listener: (event: unknown) => void): void
}

interface MainSmokeMetrics {
	networkRequests: number
	cartOrderPaymentRequests: number
	diagnostic: string | null
}

interface VisibleWindowProof {
	url: string
	visible: boolean
}

const TRACE = process.argv.includes('--trace') || process.env.CHECKOUT_SMOKE_TRACE === '1'

const safeUrl = (value: string | undefined): string => {
	if (!value) return ''
	try {
		const url = new URL(value)
		return `${url.origin}${url.pathname}${url.search ? `?${[...url.searchParams.keys()].sort().join('&')}` : ''}`
	} catch {
		return 'invalid-url'
	}
}

const diagnosticCode = (code: string): string => {
	if (!TRACE) return code
	return code.replace(
		/} catch \(_\) \{ fail\('([^']+)'\); \}/g,
		"} catch (error) { fail('$1 [' + String(error && error.message || error).slice(0,180) + ']'); }",
	).replace(
		/catch\(_\)\{fail\('([^']+)'\);\}/g,
		"catch(error){fail('$1 ['+String(error&&error.message||error).slice(0,180)+']');}",
	).replace(
		"fail('European Sleeper hat den exakten Tarif nicht angezeigt');return;",
		"fail('European Sleeper hat den exakten Tarif nicht angezeigt ['+normalized.slice(0,120)+']');return;",
	).replace(
		"if(!card||!routeMatches(card)){if(Date.now()>=deadline)throw new Error('connection');",
		`if(!card||!routeMatches(card)){if(Date.now()>=deadline){const cardText=card?normalized(card.textContent):'';` +
			`throw new Error('connection:'+[` +
			`Boolean(card),cardText.includes(normalized(expected.originName)),` +
			`cardText.includes(normalized(expected.destinationName)),` +
			`expected.legs.every(leg=>cardText.includes(normalized(String(leg.trainNumber)))),` +
			`expected.legs.every(leg=>cardText.includes(normalized(leg.departureLocal.slice(11,16)))),` +
			`expected.legs.every(leg=>cardText.includes(normalized(leg.arrivalLocal.slice(11,16))))` +
			`].map(value=>value?'1':'0').join(''));}`,
	).replace(
		"if(candidates.length!==1)throw new Error('trip');",
		`if(candidates.length!==1){const nearby=groups.flatMap(group=>object(group)&&` +
			`Array.isArray(group.searchResultOutward)?group.searchResultOutward:[])` +
			`.find(result=>object(result)&&object(result.trip)&&text(result.trip.travelDate)===expected.travelDate);` +
			`const trip=object(nearby)&&object(nearby.trip);const detour=object(trip&&trip.detourInfo);` +
			`throw new Error('trip:'+[` +
			`object(nearby),text(nearby&&nearby.routeId)===expected.routeId,` +
			`text(trip&&trip.trainNumber)===expected.trainNumber,text(trip&&trip.travelDate)===expected.travelDate,` +
			`text(nearby&&nearby.departureDateTime)===expected.departureTime,` +
			`text(trip&&trip.arrivalTime)===expected.arrivalTime,` +
			`text(trip&&trip.fromLocationId)===expected.searchRequest.fromLocationId,` +
			`text(trip&&trip.toLocationId)===expected.searchRequest.toLocationId,trip&&trip.bookable===true,` +
			`Array.isArray(trip&&trip.passengerTypes)&&trip.passengerTypes.length===1&&trip.passengerTypes[0]===72,` +
			`number(trip&&trip.bicycleCount)===0,` +
			`(text(detour&&detour.alternativeFromId)||text(trip&&trip.fromLocationId))===expected.actualFromLocationId,` +
			`(text(detour&&detour.alternativeToId)||text(trip&&trip.toLocationId))===expected.actualToLocationId` +
			`].map(value=>value?'1':'0').join('')+':'+text(trip&&trip.trainNumber)+'/'+expected.trainNumber+` +
			`':'+text(trip&&trip.travelDate)+'/'+expected.travelDate+':'+typeof(nearby&&nearby.trip)+` +
			`':'+String(nearby&&nearby.trip===null));}`,
	).replace(
		"if(cartButtons.length!==1||!emptyCart)throw new Error('cart-boundary');",
		"if(cartButtons.length!==1||!emptyCart)throw new Error('cart-boundary:'+cartButtons.length+':' +" +
			"cartLinks.length+':'+cartCounters.join(',')+':'+String(emptyCart)+':'+cartCounters.map(value=>" +
			"Array.from(value).map(char=>char.codePointAt(0).toString(16)).join('.')).join('|'));",
	)
}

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

const desktopProviderId = (providerId: CheckoutSmokeProviderId): DesktopCheckoutProviderId =>
	providerId === 'cd-reservation' ? 'cd' :
		providerId === 'mav-reservation' ? 'mav' :
			providerId === 'oebb-reservation' ? 'oebb' : providerId

/** Prefer a provider-ready loaded document over a later stale history event. */
export const operatorCheckoutEvidenceUrl = (
	providerId: CheckoutSmokeProviderId,
	lastUrl: string,
	lastLoadedUrl: string | null,
): string => lastLoadedUrl && desktopCheckoutIsReadyUrl(
	desktopProviderId(providerId),
	lastLoadedUrl,
) ? lastLoadedUrl : lastUrl

const rendererBridge = async (page: Page): Promise<RendererCheckoutBridge> => {
	let eventListener: ((event: unknown) => void) | null = null
	const binding = `__bahnsparerOperatorSmoke${randomBytes(8).toString('hex')}`
	await page.exposeFunction(binding, (event: unknown) => { eventListener?.(event) })
	await page.evaluate(name => {
		const root = window as unknown as {
			bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
			[key: string]: unknown
		}
		const checkout = root.bahnsparerDesktop?.sellerCheckout
		const callback = root[name]
		if (!checkout || typeof callback !== 'function') throw new Error('Electron checkout bridge unavailable')
		checkout.onEvent(event => { void (callback as (value: unknown) => Promise<void>)(event) })
	}, binding)
	return {
		async openWebView (options) {
			return page.evaluate(async value => {
				const checkout = (window as unknown as {
					bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
				}).bahnsparerDesktop?.sellerCheckout
				if (!checkout) throw new Error('Electron checkout bridge unavailable')
				return checkout.openWebView(value)
			}, options)
		},
		async executeScript (options) {
			await page.evaluate(async value => {
				const checkout = (window as unknown as {
					bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
				}).bahnsparerDesktop?.sellerCheckout
				if (!checkout) throw new Error('Electron checkout bridge unavailable')
				await checkout.executeScript(value)
			}, options)
		},
		async show (options) {
			await page.evaluate(async value => {
				const checkout = (window as unknown as {
					bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
				}).bahnsparerDesktop?.sellerCheckout
				if (!checkout) throw new Error('Electron checkout bridge unavailable')
				await checkout.show(value)
			}, options)
		},
		async close (options) {
			return page.evaluate(async value => {
				const checkout = (window as unknown as {
					bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
				}).bahnsparerDesktop?.sellerCheckout
				if (!checkout) throw new Error('Electron checkout bridge unavailable')
				return checkout.close(value)
			}, options)
		},
		onEvent (listener) { eventListener = listener },
	}
}

const installNetworkBoundary = async (desktop: ElectronApplication): Promise<void> => {
	await desktop.evaluate(({ app }) => {
		type SmokeGlobal = typeof globalThis & {
			__bahnsparerOperatorCheckoutSmoke?: {
				metrics: MainSmokeMetrics
				handler: (checkoutSession: Session) => void
			}
		}
		const root = globalThis as SmokeGlobal
		const diagnostic = (message: string): void => {
			state.metrics.diagnostic = `${state.metrics.diagnostic ? `${state.metrics.diagnostic}|` : ''}${message}`.slice(-480)
		}
		const state: {
			metrics: MainSmokeMetrics
			handler: (checkoutSession: Session) => void
		} = {
			metrics: { networkRequests: 0, cartOrderPaymentRequests: 0, diagnostic: null },
			handler: (checkoutSession: Session) => {
				checkoutSession.webRequest.onBeforeRedirect({ urls: ['<all_urls>'] }, details => {
					try {
						const redirect = new URL(details.redirectURL)
						diagnostic(`redirect:${redirect.origin}${redirect.pathname}`)
					} catch {
						diagnostic('redirect:invalid')
					}
				})
				checkoutSession.webRequest.onErrorOccurred({ urls: ['<all_urls>'] }, details => {
					if (details.resourceType === 'mainFrame') {
						diagnostic(`request-error:${details.error.slice(0, 80)}`)
					}
				})
				checkoutSession.webRequest.onCompleted({ urls: ['<all_urls>'] }, details => {
					try {
						const url = new URL(details.url)
						if (url.pathname === '/bff/api/v1/itineraries' || url.hostname === 'api-js.datadome.co' ||
							url.hostname.endsWith('azurewebsites.net') || details.statusCode >= 400) {
							diagnostic(`response:${url.hostname}${url.pathname}:${details.statusCode}`)
						}
					} catch {
						// Ignore malformed diagnostics; request policy already handles them.
					}
				})
				checkoutSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
					state.metrics.networkRequests += 1
					let purchaseSide = false
					try {
						const url = new URL(details.url)
						purchaseSide = /\/(?:cart|basket|kosik|checkout|orders?|payments?|pay|purchases?|preorders?|holds?)(?:\/|$)/i
							.test(url.pathname)
					} catch {
						purchaseSide = true
					}
					if (purchaseSide) state.metrics.cartOrderPaymentRequests += 1
					callback({ cancel: purchaseSide })
				})
			},
		}
		root.__bahnsparerOperatorCheckoutSmoke = state
		app.on('session-created', state.handler)
		app.on('web-contents-created', (_event, contents) => {
			const navigationDiagnostic = (kind: string, value: string): void => {
				try {
					const url = new URL(value)
					diagnostic(`${kind}:${url.origin}${url.pathname}`)
				} catch {
					diagnostic(`${kind}:invalid`)
				}
			}
			contents.on('will-navigate', (_navigationEvent, url) => {
				navigationDiagnostic('will-navigate', url)
			})
			contents.on('will-redirect', (_navigationEvent, url) => {
				navigationDiagnostic('will-redirect', url)
			})
			contents.on('render-process-gone', (_goneEvent, details) => {
				diagnostic(`render-process-gone:${details.reason}`)
			})
			contents.on('unresponsive', () => { diagnostic('unresponsive') })
			contents.on('did-fail-load', (_loadEvent, code, description, _url, isMainFrame) => {
				if (isMainFrame) diagnostic(`did-fail-load:${code}:${description.slice(0, 80)}`)
			})
		})
	})
}

const resetNetworkMetrics = async (desktop: ElectronApplication): Promise<void> => {
	await desktop.evaluate(() => {
		const root = globalThis as typeof globalThis & {
			__bahnsparerOperatorCheckoutSmoke?: { metrics: MainSmokeMetrics }
		}
		const metrics = root.__bahnsparerOperatorCheckoutSmoke?.metrics
		if (!metrics) throw new Error('Checkout smoke metrics unavailable')
		metrics.networkRequests = 0
		metrics.cartOrderPaymentRequests = 0
		metrics.diagnostic = null
	})
}

const networkMetrics = (desktop: ElectronApplication): Promise<MainSmokeMetrics> =>
	desktop.evaluate(() => {
		const root = globalThis as typeof globalThis & {
			__bahnsparerOperatorCheckoutSmoke?: { metrics: MainSmokeMetrics }
		}
		const metrics = root.__bahnsparerOperatorCheckoutSmoke?.metrics
		if (!metrics) throw new Error('Checkout smoke metrics unavailable')
		return { ...metrics }
	})

const visibleWindows = (desktop: ElectronApplication): Promise<VisibleWindowProof[]> =>
	desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
		.map(window => ({ url: window.webContents.getURL(), visible: window.isVisible() }))
		.filter(window => window.url.startsWith('https://')))

const closeOwnedElectron = async (desktop: ElectronApplication): Promise<void> => {
	const child = desktop.process()
	const waitForExit = (timeoutMs: number): Promise<void> => {
		if (child.exitCode !== null) return Promise.resolve()
		return new Promise(resolveExit => {
			const timer = setTimeout(resolveExit, timeoutMs)
			child.once('exit', () => {
				clearTimeout(timer)
				resolveExit()
			})
		})
	}
	await Promise.race([
		desktop.close().catch(() => undefined),
		new Promise<void>(resolveClose => setTimeout(resolveClose, 5_000)),
	])
	if (child.exitCode !== null) return
	child.kill('SIGTERM')
	await waitForExit(5_000)
	if (child.exitCode !== null) return
	child.kill('SIGKILL')
	await waitForExit(2_000)
	if (child.exitCode === null) throw new Error('Smoke-owned Electron process did not exit')
}

const checkoutPageDiagnostic = (desktop: ElectronApplication): Promise<string> =>
	desktop.evaluate(async ({ BrowserWindow }) => {
		const checkout = BrowserWindow.getAllWindows().find(window =>
			window.webContents.getURL().startsWith('https://'))
		if (!checkout) return 'no-checkout-window'
		return checkout.webContents.executeJavaScript(`(()=>{const text=String(document.body&&document.body.innerText||'')
			.replace(/\\s+/g,' ').trim();const prices=text.match(/(?:€\\s*\\d+(?:[.,]\\d{1,2})?|` +
			`\\d+(?:[.,]\\d{1,2})?\\s*€)/g)||[];const consent=Array.from(document.querySelectorAll('*'))` +
			`.filter(node=>String(node.textContent||'').replace(/\\s+/g,' ').trim()==='Necessary cookies only')` +
			`.map(node=>({tag:node.tagName,role:node.getAttribute&&node.getAttribute('role'),` +
			`cls:String(node.className||'').slice(0,80)})).slice(0,8);return JSON.stringify({` +
			`text:text.slice(0,180),length:text.length,prices:prices.slice(0,12),consent,` +
			`iframes:document.querySelectorAll('iframe').length,tail:text.slice(-320),` +
			`cdStage:String(globalThis.__bahnsparerCdSellerStage||''),` +
			`datedIds:Array.from(document.querySelectorAll('[id]')).map(node=>node.id)` +
			`.filter(id=>/^2026-/.test(id)).slice(0,12),datedCards:Array.from(document.querySelectorAll('[id]'))` +
			`.filter(node=>/^2026-/.test(node.id)).slice(0,3).map(node=>String(node.textContent||'')` +
			`.replace(/\\s+/g,' ').trim().slice(0,220)),buttons:Array.from(document.querySelectorAll('button'))` +
			`.map(button=>String(button.innerText||button.textContent||'').replace(/\\s+/g,' ').trim())` +
			`.filter(Boolean).slice(-24),procure:Array.from(document.querySelectorAll('*')).filter(node=>` +
			`/procure for/i.test(String(node.innerText||node.textContent||'')))` +
			`.slice(-12).map(node=>({tag:node.tagName,role:node.getAttribute&&node.getAttribute('role'),` +
			`type:node.getAttribute&&node.getAttribute('type'),cls:String(node.className||'').slice(0,80),` +
			`text:String(node.innerText||node.textContent||'').replace(/\\s+/g,' ').trim().slice(0,100)}))});})()`, true)
	})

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
			openWebView: async options => {
				const opened = await this.#base.openWebView(options)
				this.#active.add(opened.id)
				if (this.#provider) {
					if (this.#openedId) throw new Error('Checkout smoke opened more than one WebView')
					this.#openedId = opened.id
					this.#opened += 1
				}
				return opened
			},
			executeScript: options => {
				if (TRACE) {
					const stage = /const expectedPage\s*=\s*"([^"]+)"/.exec(options.code)?.[1] ??
						options.code.includes('__bahnsparerCdSellerStage') ? 'cd-unknown' : 'other'
					process.stdout.write(`[checkout] execute ${stage}\n`)
				}
				return this.#base.executeScript({ ...options, code: diagnosticCode(options.code) })
			},
			show: async options => {
				await this.#base.show(options)
				const provider = this.#provider
				if (!provider || options.id !== this.#openedId) {
					throw new Error('Checkout smoke showed an unowned WebView')
				}
				this.#shown += 1
				const url = operatorCheckoutEvidenceUrl(
					provider,
					this.#lastUrl.get(options.id) ?? '',
					this.#lastLoadedUrl.get(options.id) ?? null,
				)
				this.#fareBoundReady = desktopCheckoutIsReadyUrl(
					desktopProviderId(provider),
					url,
				)
				const windows = await visibleWindows(this.#desktop)
				const ready = windows.filter(window => desktopCheckoutIsReadyUrl(
					desktopProviderId(provider),
					window.url,
				))
				this.#officialOriginBound = ready.length === 1
				this.#visibleAfterShow = ready.length === 1 && ready[0]?.visible === true
			},
			close: async options => {
				const result = await this.#base.close(options)
				if (this.#provider && options.id === this.#openedId) this.#closed += 1
				this.#active.delete(options.id)
				return result
			},
			addListener: this.#base.addListener.bind(this.#base),
		}
	}

	static async create (
		base: SellerCheckoutBrowserClient,
		desktop: ElectronApplication,
	): Promise<TrackedCheckoutClient> {
		const tracked = new TrackedCheckoutClient(base, desktop)
		tracked.#handles.push(await base.addListener('urlChangeEvent', event => {
			if (event.id) {
				const loaded = tracked.#lastLoadedUrl.get(event.id) ?? null
				if (!tracked.#provider || !loaded || !desktopCheckoutIsReadyUrl(
					desktopProviderId(tracked.#provider),
					loaded,
				)) tracked.#lastUrl.set(event.id, event.url)
			}
			if (TRACE && tracked.#traceUrlCount < 12) {
				tracked.#traceUrlCount += 1
				process.stdout.write(`[checkout] url ${safeUrl(event.url)}\n`)
			}
		}))
		tracked.#handles.push(await base.addListener('browserPageLoaded', event => {
			if (event.id && event.url) {
				tracked.#lastUrl.set(event.id, event.url)
				tracked.#lastLoadedUrl.set(event.id, event.url)
			}
			if (TRACE) process.stdout.write(`[checkout] loaded ${safeUrl(event.url)}\n`)
			if (TRACE) void checkoutPageDiagnostic(desktop).then(value => {
				process.stdout.write(`[checkout] page ${value}\n`)
			}).catch(() => undefined)
			if (TRACE) setTimeout(() => {
				void checkoutPageDiagnostic(desktop).then(value => {
					process.stdout.write(`[checkout] page-settled ${value}\n`)
				}).catch(() => undefined)
			}, 5_000)
		}))
		tracked.#handles.push(await base.addListener('closeEvent', event => {
			if (event.id) tracked.#active.delete(event.id)
			if (TRACE) process.stdout.write(`[checkout] closed ${safeUrl(event.url)}\n`)
		}))
		tracked.#handles.push(await base.addListener('messageFromWebview', event => {
			if (TRACE) process.stdout.write(`[checkout] message ${String(event.detail?.providerId ?? '')} ` +
				`${String(event.detail?.kind ?? '')} ${String(event.detail?.message ?? '')} ` +
				`${String(event.detail?.status ?? '')} ${String(event.detail?.stage ?? '')}\n`)
			if (TRACE && event.detail?.kind === 'bahnsparer-sncf-session-response' &&
				typeof event.detail.body === 'string') {
				process.stdout.write(`[checkout] sncf-body ${event.detail.body.replace(/\s+/g, ' ').slice(0, 180)}\n`)
			}
		}))
		return tracked
	}

	async begin (providerId: CheckoutSmokeProviderId): Promise<void> {
		if (this.#active.size !== 0) throw new Error('Discovery left a checkout WebView open')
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
		if (this.#active.size !== 0) throw new Error('Checkout WebView is still active')
		this.#provider = null
		this.#openedId = null
	}

	activeCheckoutId (): string | null {
		return this.#openedId && this.#active.has(this.#openedId) ? this.#openedId : null
	}

	async evidence (oneUseHandoffConsumed: boolean): Promise<CheckoutSmokeEvidence> {
		const metrics = await networkMetrics(this.#desktop)
		if (TRACE && metrics.diagnostic) process.stdout.write(`[checkout] diagnostic ${metrics.diagnostic}\n`)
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
			Reflect.set(globalThis, '__name', Function('value', 'return value'))
		})
		await installNetworkBoundary(desktop)
		const bridge = await rendererBridge(page)
		const base = createDesktopSellerCheckoutBrowserClient(bridge)
		if (!base) throw new Error('Electron checkout client unavailable')
		const tracker = await TrackedCheckoutClient.create(base, desktop)
		return {
			client: tracker.client,
			tracker,
			close: async () => {
				await tracker.close()
				if (desktop) await closeOwnedElectron(desktop)
				await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
			},
		}
	} catch (error) {
		if (desktop) await closeOwnedElectron(desktop).catch(() => undefined)
		await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
		throw error
	}
}
