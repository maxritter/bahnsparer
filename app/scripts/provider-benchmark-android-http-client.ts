import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { Transport } from '../src/lib/types.js'
import { CdpClient, evaluatedString } from './provider-benchmark-android-http-client-cdp.js'
import {
	DEV_PACKAGE, SAFE_SERIAL, forwardWebView, launchDevPackage, plainObject, removeForward, sdkAdbPath,
	webViewSocket,
} from './provider-benchmark-android-http-client-device.js'
import { transportThrough } from './provider-benchmark-android-http-client-pkp.js'
import { AndroidSncfBrowserClient } from './provider-benchmark-android-http-client-sncf.js'
import { pageTarget } from './provider-benchmark-android-http-client-targets.js'

export { validAndroidSncfWarmBrowserOptions } from './provider-benchmark-android-http-client-sncf.js'

interface AndroidHttpClientOptions {
	serial: string
	adbPath?: string
	trace?: boolean
}

export interface AndroidHttpTransportBridge {
	transport: Transport
	close (): Promise<void>
}

export interface AndroidSncfBrowserBridge {
	client: SellerCheckoutBrowserClient
	close (): Promise<void>
}

interface DevWebView {
	client: CdpClient
	port: number
	/** Close the debugger connection and remove the adb port forward. */
	release (): Promise<void>
}

/**
 * Launch the development app, connect to its WebView debugger and run `setup`.
 * Any failure up to and including `setup` releases the debugger and the port forward.
 */
const withDevWebView = async <T>(
	adbPath: string,
	serial: string,
	setup: (webView: DevWebView) => Promise<T>,
): Promise<T> => {
	if (!SAFE_SERIAL.test(serial)) {
		throw new Error('Invalid Android device serial')
	}
	let port: number | null = null
	let client: CdpClient | null = null
	const release = async (): Promise<void> => {
		await client?.close().catch(() => undefined)
		if (port !== null) {
			await removeForward(adbPath, serial, port)
		}
	}
	try {
		const pid = await launchDevPackage(adbPath, serial)
		const socket = await webViewSocket(adbPath, serial, pid)
		port = await forwardWebView(adbPath, serial, socket)
		client = await CdpClient.connect(await pageTarget(port))
		return await setup({ client, port, release })
	} catch (error) {
		await release()
		throw error
	}
}

/** Run `close` once; later calls resolve immediately. */
const once = (close: () => Promise<void>): (() => Promise<void>) => {
	let closed = false
	return async () => {
		if (closed) {
			return
		}
		closed = true
		await close()
	}
}

const assertCapacitorHttp = async (client: CdpClient): Promise<void> => {
	const platform = await client.command('Runtime.evaluate', {
		expression: `JSON.stringify({package:'${DEV_PACKAGE}',platform:globalThis.Capacitor?.getPlatform?.(),` +
			`http:typeof globalThis.Capacitor?.Plugins?.CapacitorHttp?.request})`,
		returnByValue: true,
	})
	const remote = plainObject(platform.result) ? platform.result : null
	const expected = JSON.stringify({ package: DEV_PACKAGE, platform: 'android', http: 'function' })
	if (remote?.type !== 'string' || remote.value !== expected) {
		throw new Error('Bahnsparer development CapacitorHttp bridge is unavailable')
	}
}

/** Run exact PKP provider requests through CapacitorHttp in one selected development WebView. */
export const createAndroidCapacitorHttpTransport = async ({
	serial,
	adbPath = sdkAdbPath(),
	trace = false,
}: AndroidHttpClientOptions): Promise<AndroidHttpTransportBridge> =>
	withDevWebView(adbPath, serial, async ({ client, release }) => {
		await assertCapacitorHttp(client)
		return {
			transport: transportThrough(client, trace),
			close: once(release),
		}
	})

const assertCapgoBrowser = async (client: CdpClient): Promise<void> => {
	const capabilities = await evaluatedString(client,
		`JSON.stringify({platform:globalThis.Capacitor?.getPlatform?.(),` +
		`open:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.openWebView,` +
		`execute:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.executeScript,` +
		`close:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.close})`)
	const expected = JSON.stringify({
		platform: 'android', open: 'function', execute: 'function', close: 'function',
	})
	if (capabilities !== expected) {
		throw new Error('Bahnsparer development SNCF browser bridge is unavailable')
	}
}

/** Hidden official-site browser used only by SNCF's existing same-origin BFF fallback. */
export const createAndroidSncfSameOriginBrowserBridge = async ({
	serial,
	adbPath = sdkAdbPath(),
	trace = false,
}: AndroidHttpClientOptions): Promise<AndroidSncfBrowserBridge> =>
	withDevWebView(adbPath, serial, async ({ client, port, release }) => {
		await assertCapgoBrowser(client)
		const browser = new AndroidSncfBrowserClient(client, port, trace)
		return {
			client: browser,
			close: once(async () => {
				await browser.shutdown().catch(() => undefined)
				await release()
			}),
		}
	})
