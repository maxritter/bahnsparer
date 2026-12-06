// The Electron side of the checkout smoke harness: the renderer's own checkout
// bridge, the visible-window proof and a bounded shutdown of the smoke's app.

import { randomBytes } from 'node:crypto'
import type { ElectronApplication, Page } from 'playwright'
import type { Transport, TransportRequest, TransportResponse } from '../src/lib/types.js'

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

export interface VisibleWindowProof {
	url: string
	visible: boolean
}

type BridgeMethod = 'openWebView' | 'executeScript' | 'show' | 'close'

/** Calls one method of the renderer's own checkout bridge, as the app itself would. */
const invokeBridge = (page: Page, method: BridgeMethod, value: unknown): Promise<unknown> =>
	page.evaluate(async ({ method: name, value: options }) => {
		const checkout = (globalThis as unknown as {
			bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
		}).bahnsparerDesktop?.sellerCheckout
		if (!checkout) {
			throw new Error('Electron checkout bridge unavailable')
		}
		const call = checkout[name] as (argument: unknown) => Promise<unknown>
		return call.call(checkout, options)
	}, { method, value })

export const rendererBridge = async (page: Page): Promise<RendererCheckoutBridge> => {
	let eventListener: ((event: unknown) => void) | null = null
	const binding = `__bahnsparerOperatorSmoke${randomBytes(8).toString('hex')}`
	await page.exposeFunction(binding, (event: unknown) => {
		eventListener?.(event)
	})
	await page.evaluate(name => {
		const root = globalThis as unknown as {
			bahnsparerDesktop?: { sellerCheckout?: RendererCheckoutBridge }
			[key: string]: unknown
		}
		const checkout = root.bahnsparerDesktop?.sellerCheckout
		const callback = root[name]
		if (!checkout || typeof callback !== 'function') {
			throw new Error('Electron checkout bridge unavailable')
		}
		checkout.onEvent(event => {
			void (callback as (value: unknown) => Promise<void>)(event)
		})
	}, binding)
	return {
		async openWebView (options) {
			return await invokeBridge(page, 'openWebView', options) as { id: string }
		},
		async executeScript (options) {
			await invokeBridge(page, 'executeScript', options)
		},
		async show (options) {
			await invokeBridge(page, 'show', options)
		},
		async close (options) {
			return invokeBridge(page, 'close', options)
		},
		onEvent (listener) {
			eventListener = listener
		},
	}
}

/**
 * DB requests through the renderer's own preload bridge, as the desktop app
 * sends them. DB's bot manager answers curl with 403 OPS_BLOCKED from some
 * networks while Electron's network stack is let through.
 */
export const desktopDbTransport = (page: Page): Transport => request =>
	page.evaluate(async (value: TransportRequest) => {
		const desktop = (globalThis as unknown as {
			bahnsparerDesktop?: { request?: (request: TransportRequest) => Promise<TransportResponse> }
		}).bahnsparerDesktop
		if (!desktop?.request) {
			throw new Error('Electron DB bridge unavailable')
		}
		return desktop.request(value)
	}, request)

export const visibleWindows = (desktop: ElectronApplication): Promise<VisibleWindowProof[]> =>
	desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
		.map(window => ({ url: window.webContents.getURL(), visible: window.isVisible() }))
		.filter(window => window.url.startsWith('https://')))

export const closeOwnedElectron = async (desktop: ElectronApplication): Promise<void> => {
	const child = desktop.process()
	const waitForExit = (timeoutMs: number): Promise<void> => {
		if (child.exitCode !== null) {
			return Promise.resolve()
		}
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
		new Promise<void>(resolveClose => setTimeout(resolveClose, 5000)),
	])
	if (child.exitCode !== null) {
		return
	}
	child.kill('SIGTERM')
	await waitForExit(5000)
	if (child.exitCode !== null) {
		return
	}
	child.kill('SIGKILL')
	await waitForExit(2000)
	if (child.exitCode === null) {
		throw new Error('Smoke-owned Electron process did not exit')
	}
}
