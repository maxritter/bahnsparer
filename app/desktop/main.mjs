import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, powerMonitor, protocol, session, shell } from 'electron'
import electronUpdater from 'electron-updater'
import {
	DESKTOP_CHECKOUT_IPC, desktopCheckoutAllowsNavigation, desktopCheckoutCanSettleAbortedLoad,
	desktopCheckoutIsReadyUrl,
	desktopCheckoutMessageMatchesProvider, desktopCheckoutProviderForEntry,
	validateDesktopCheckoutChildMessage, validateDesktopCheckoutExecuteOptions,
	validateDesktopCheckoutIdOptions, validateDesktopCheckoutOpenOptions, wrapDesktopCheckoutScript,
} from '../src/lib/seller-checkout-desktop.ts'
import {
	DB_COOKIE_DOMAIN, isTrustedAppUrl, resolveAppAsset, safeExternalUrl,
	validateDbRequest,
} from './security.mjs'
import { isDbOfferUrl, requestDbOffer } from './bahn-request.mjs'
import { startDesktopUpdater } from './updater.mjs'

const APP_URL = 'app://bahnsparer/'
const IPC_REQUEST = 'bahnsparer:db-request'
const IPC_CLEAR_COOKIES = 'bahnsparer:db-clear-cookies'
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
// Matches the renderer's per-attempt deadline (src/lib/request-policy.ts), so a
// request the renderer has given up on is also cancelled here.
const REQUEST_TIMEOUT_MS = 20_000
const MAX_ACTIVE_CHECKOUTS = 4
const appWindowBackground = () => nativeTheme.shouldUseDarkColors ? '#0e1116' : '#f5f4f1'
const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data:",
	"font-src 'self'",
	"connect-src 'self' https://global.api.flixbus.com https://api.betterplace.org/de/api_v4/fundraising_events/58225.json",
	"frame-src https://bahnsparer.de",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
].join('; ')

const MIME_TYPES = new Map([
	['.css', 'text/css; charset=utf-8'],
	['.html', 'text/html; charset=utf-8'],
	['.ico', 'image/x-icon'],
	['.js', 'text/javascript; charset=utf-8'],
	['.json', 'application/json; charset=utf-8'],
	['.png', 'image/png'],
	['.svg', 'image/svg+xml'],
	['.webp', 'image/webp'],
	['.woff2', 'font/woff2'],
])

protocol.registerSchemesAsPrivileged([{
	scheme: 'app',
	privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])
app.enableSandbox()
app.setName('Bahnsparer')

let mainWindow = null
let stopDesktopUpdater = () => {}
const sellerCheckouts = new Map()

const openExternal = async value => {
	const url = safeExternalUrl(value)
	if (!url) return
	try {
		await shell.openExternal(url)
	} catch (error) {
		console.warn('[desktop] could not open external URL', error)
	}
}

const registerAppProtocol = async () => {
	const rendererRoot = join(app.getAppPath(), 'dist')
	await protocol.handle('app', async request => {
		try {
			const asset = resolveAppAsset(rendererRoot, request.url)
			const body = await readFile(asset)
			const headers = {
				'Content-Security-Policy': CONTENT_SECURITY_POLICY,
				'Content-Type': MIME_TYPES.get(extname(asset).toLowerCase()) ?? 'application/octet-stream',
				'X-Content-Type-Options': 'nosniff',
			}
			return new Response(body, { status: 200, headers })
		} catch {
			return new Response('Not found', { status: 404 })
		}
	})
}

const trustedIpcSender = event =>
	event.senderFrame !== null &&
	event.senderFrame === event.sender.mainFrame &&
	isTrustedAppUrl(event.senderFrame.url)

const trustedCheckoutSender = event =>
	trustedIpcSender(event) && mainWindow !== null && !mainWindow.isDestroyed() &&
	event.sender === mainWindow.webContents

const registerDbTransport = () => {
	ipcMain.handle(IPC_REQUEST, async (event, value) => {
		if (!trustedIpcSender(event)) throw new Error('untrusted desktop IPC sender')
		const request = validateDbRequest(value)
		if (isDbOfferUrl(request.url)) {
			const response = await requestDbOffer(request, REQUEST_TIMEOUT_MS)
			if (Buffer.byteLength(response.body) > MAX_RESPONSE_BYTES) throw new Error('DB response is too large')
			return response
		}
		const response = await session.defaultSession.fetch(request.url, {
			method: request.method,
			headers: request.headers,
			body: request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null
				? request.body : undefined,
			redirect: 'error',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		})
		const body = await response.text()
		if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error('DB response is too large')
		return { status: response.status, body }
	})
}

/*
 * DB sits behind Akamai Bot Manager, which stores its verdict in `_abck`
 * (Domain=.bahn.de, Max-Age one year). Chromium keeps that jar on disk, so a
 * blocked desktop app re-sent the verdict on every request and stayed blocked
 * across restarts. The renderer asks for this after a 403 OPS_BLOCKED, once per
 * session. Scoped to DB's own domain rather than clearing everything, because
 * here the jar is queryable and precision is free.
 */
const registerCookieReset = () => {
	ipcMain.handle(IPC_CLEAR_COOKIES, async event => {
		if (!trustedIpcSender(event)) throw new Error('untrusted desktop IPC sender')
		const jar = session.defaultSession.cookies
		const cookies = await jar.get({ domain: DB_COOKIE_DOMAIN })
		for (const cookie of cookies) {
			const host = cookie.domain?.replace(/^\./, '') ?? DB_COOKIE_DOMAIN
			const url = `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path ?? '/'}`
			await jar.remove(url, cookie.name)
		}
	})
}

const checkoutEvent = (record, type, value = {}) => {
	if (record.owner.isDestroyed()) return
	record.owner.send(DESKTOP_CHECKOUT_IPC.event, { type, id: record.id, ...value })
}

const cleanupSellerCheckout = (record, notify = true) => {
	if (record.cleanupStarted) return record.cleanupPromise ?? Promise.resolve()
	record.cleanupStarted = true
	sellerCheckouts.delete(record.id)
	record.capabilities.clear()
	const lastUrl = record.window.isDestroyed()
		? record.lastUrl
		: record.window.webContents.getURL() || record.lastUrl
	if (!record.window.isDestroyed()) record.window.destroy()
	if (notify && !record.closeNotified) {
		record.closeNotified = true
		checkoutEvent(record, 'closeEvent', { url: lastUrl })
	}
	record.checkoutSession.setPermissionRequestHandler(null)
	record.checkoutSession.setPermissionCheckHandler(null)
	record.cleanupPromise = Promise.allSettled([
		record.checkoutSession.clearStorageData(),
		record.checkoutSession.clearCache(),
		record.checkoutSession.clearAuthCache(),
	]).then(() => undefined)
	return record.cleanupPromise
}

const sellerCheckoutFor = (event, value) => {
	if (!trustedCheckoutSender(event)) throw new Error('untrusted seller checkout IPC sender')
	const { id } = validateDesktopCheckoutIdOptions(value)
	const record = sellerCheckouts.get(id)
	if (!record || record.owner !== event.sender) throw new Error('seller checkout is not available')
	return record
}

const allowedCheckoutAfterAbortedLoad = async (record, error) => {
	if (record.cleanupStarted || record.window.isDestroyed()) return false
	const currentUrl = record.window.webContents.getURL()
	if (!desktopCheckoutCanSettleAbortedLoad(record.providerId, error, currentUrl)) return false
	await new Promise(resolve => setTimeout(resolve, 250))
	if (record.cleanupStarted || record.window.isDestroyed()) return false
	const settledUrl = record.window.webContents.getURL()
	return desktopCheckoutCanSettleAbortedLoad(record.providerId, error, settledUrl)
}

const wireSellerCheckoutWindow = (window, record) => {
	const navigation = (navigationEvent, url, isMainFrame = true) => {
		if (!isMainFrame || record.cleanupStarted) return
		record.lastUrl = url
		checkoutEvent(record, 'urlChangeEvent', { url })
		if (desktopCheckoutAllowsNavigation(record.providerId, url, record.revealed)) return
		navigationEvent?.preventDefault?.()
		void cleanupSellerCheckout(record)
	}
	window.webContents.on('will-navigate', (navigationEvent, url) => { navigation(navigationEvent, url) })
	window.webContents.on('will-redirect', (navigationEvent, url, _inPlace, isMainFrame) => {
		navigation(navigationEvent, url, isMainFrame)
	})
	window.webContents.on('did-navigate', (_navigationEvent, url) => {
		record.capabilities.clear()
		record.readinessProved = false
		navigation(null, url)
	})
	window.webContents.on('did-navigate-in-page', (_navigationEvent, url, isMainFrame) => {
		navigation(null, url, isMainFrame)
	})
	window.webContents.on('did-finish-load', () => {
		if (record.cleanupStarted) return
		const url = window.webContents.getURL() || record.lastUrl
		record.lastUrl = url
		checkoutEvent(record, 'browserPageLoaded', { url })
	})
	window.webContents.on('will-attach-webview', childEvent => childEvent.preventDefault())
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (desktopCheckoutAllowsNavigation(record.providerId, url, record.revealed)) {
			void window.loadURL(url).catch(() => cleanupSellerCheckout(record))
		} else {
			checkoutEvent(record, 'urlChangeEvent', { url })
			void cleanupSellerCheckout(record)
		}
		return { action: 'deny' }
	})
	window.webContents.on('render-process-gone', () => { void cleanupSellerCheckout(record) })
	window.on('unresponsive', () => { void cleanupSellerCheckout(record) })
	window.on('closed', () => { void cleanupSellerCheckout(record) })
}

const handleSellerCheckoutOpen = async (event, value) => {
	if (!trustedCheckoutSender(event)) throw new Error('untrusted seller checkout IPC sender')
	const options = validateDesktopCheckoutOpenOptions(value)
	if (sellerCheckouts.size >= MAX_ACTIVE_CHECKOUTS) throw new Error('too many seller checkouts')
	const providerId = desktopCheckoutProviderForEntry(options.url)
	if (!providerId) throw new Error('seller checkout provider is not available')
	const id = randomBytes(16).toString('hex')
	const checkoutSession = session.fromPartition(`bahnsparer-checkout-${id}`, { cache: false })
	checkoutSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
	checkoutSession.setPermissionCheckHandler(() => false)
	const window = new BrowserWindow({
		parent: mainWindow ?? undefined,
		title: options.title ?? 'Anbieter',
		width: 1040,
		height: 780,
		minWidth: 360,
		minHeight: 600,
		show: false,
		backgroundColor: appWindowBackground(),
		webPreferences: {
			contextIsolation: true,
			devTools: false,
			navigateOnDragDrop: false,
			nodeIntegration: false,
			sandbox: true,
			safeDialogs: true,
			webSecurity: true,
			session: checkoutSession,
			preload: join(app.getAppPath(), 'desktop-dist', 'checkout-preload.cjs'),
		},
	})
	const record = {
		id,
		providerId,
		owner: event.sender,
		window,
		checkoutSession,
		lastUrl: options.url,
		revealed: false,
		readinessProved: false,
		capabilities: new Set(),
		cleanupStarted: false,
		cleanupPromise: null,
		closeNotified: false,
	}
	sellerCheckouts.set(id, record)
	wireSellerCheckoutWindow(window, record)

	try {
		await window.loadURL(options.url)
		if (record.cleanupStarted) throw new Error('seller checkout closed while loading')
		return { id }
	} catch (error) {
		if (await allowedCheckoutAfterAbortedLoad(record, error)) return { id }
		await cleanupSellerCheckout(record)
		throw error
	}
}

const handleSellerCheckoutExecute = async (event, value) => {
	if (!trustedCheckoutSender(event)) throw new Error('untrusted seller checkout IPC sender')
	const options = validateDesktopCheckoutExecuteOptions(value)
	const record = sellerCheckoutFor(event, { id: options.id })
	if (record.revealed || record.window.isDestroyed()) throw new Error('seller checkout is not hidden')
	const currentUrl = record.window.webContents.getURL() || record.lastUrl
	if (!desktopCheckoutAllowsNavigation(record.providerId, currentUrl, false)) {
		await cleanupSellerCheckout(record)
		throw new Error('seller checkout left the preparation flow')
	}
	// Electron defers executeJavaScript until a pending main-frame load ends.
	// Its did-navigate event would invalidate a capability minted now, while
	// the delayed script could still set a provider's one-shot ready flag.
	// The runtime retries on browserPageLoaded with a fresh capability.
	if (record.window.webContents.isLoadingMainFrame()) return
	const capability = randomBytes(32).toString('hex')
	while (record.capabilities.size >= 8) {
		const oldest = record.capabilities.values().next().value
		if (!oldest) break
		record.capabilities.delete(oldest)
	}
	record.capabilities.add(capability)
	try {
		await record.window.webContents.executeJavaScript(
			wrapDesktopCheckoutScript(options.code, capability),
			true,
		)
	} catch (error) {
		record.capabilities.delete(capability)
		throw error
	}
}

const handleSellerCheckoutShow = async (event, value) => {
	const record = sellerCheckoutFor(event, value)
	if (record.window.isDestroyed()) throw new Error('seller checkout is not available')
	const currentUrl = record.window.webContents.getURL() || record.lastUrl
	if (!record.readinessProved || !desktopCheckoutIsReadyUrl(record.providerId, currentUrl)) {
		await cleanupSellerCheckout(record)
		throw new Error('seller checkout is not ready')
	}
	record.capabilities.clear()
	record.revealed = true
	record.window.show()
	record.window.focus()
}

const handleSellerCheckoutChildMessage = (event, value) => {
	if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) return
	const record = [...sellerCheckouts.values()].find(candidate =>
		!candidate.cleanupStarted && candidate.window.webContents === event.sender)
	if (!record) return
	const message = validateDesktopCheckoutChildMessage(value, record.capabilities)
	if (!message) return
	record.capabilities.delete(message.capability)
	if (!desktopCheckoutMessageMatchesProvider(record.providerId, message.detail.providerId)) return
	if (message.detail.kind === 'bahnsparer-seller-ready') {
		if (!desktopCheckoutIsReadyUrl(record.providerId, record.lastUrl)) return
		record.readinessProved = true
	}
	checkoutEvent(record, 'messageFromWebview', { detail: message.detail })
}

const registerSellerCheckout = () => {
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.open, handleSellerCheckoutOpen)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.execute, handleSellerCheckoutExecute)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.show, handleSellerCheckoutShow)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.close, async (event, value) => {
		const record = sellerCheckoutFor(event, value)
		await cleanupSellerCheckout(record)
	})
	ipcMain.on(DESKTOP_CHECKOUT_IPC.childMessage, handleSellerCheckoutChildMessage)
}

const closeAllSellerCheckouts = () => {
	for (const record of [...sellerCheckouts.values()]) void cleanupSellerCheckout(record, false)
}

const createWindow = async () => {
	const window = new BrowserWindow({
		width: 1180,
		height: 820,
		minWidth: 360,
		minHeight: 600,
		backgroundColor: appWindowBackground(),
		icon: join(app.getAppPath(), 'assets', 'icon.png'),
		show: false,
		webPreferences: {
			contextIsolation: true,
			devTools: false,
			navigateOnDragDrop: false,
			nodeIntegration: false,
			sandbox: true,
			preload: join(app.getAppPath(), 'desktop-dist', 'preload.cjs'),
		},
	})
	mainWindow = window
	window.once('ready-to-show', () => window.show())
	window.on('closed', () => { if (mainWindow === window) mainWindow = null })
	window.webContents.on('will-attach-webview', event => event.preventDefault())
	window.webContents.on('will-navigate', (event, url) => {
		if (isTrustedAppUrl(url)) return
		event.preventDefault()
		void openExternal(url)
	})
	window.webContents.setWindowOpenHandler(({ url }) => {
		void openExternal(url)
		return { action: 'deny' }
	})
	await window.loadURL(APP_URL)
}

const hasLock = app.requestSingleInstanceLock()
if (!hasLock) {
	app.quit()
} else {
	app.on('second-instance', () => {
		if (!mainWindow) return
		if (mainWindow.isMinimized()) mainWindow.restore()
		mainWindow.focus()
	})

	app.whenReady().then(async () => {
		app.setAppUserModelId('de.bahnsparer.app')
		session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
		await registerAppProtocol()
		registerDbTransport()
		registerCookieReset()
		registerSellerCheckout()
		await createWindow()
		const { autoUpdater } = electronUpdater
		stopDesktopUpdater = startDesktopUpdater({
			autoUpdater,
			app,
			dialog,
			powerMonitor,
			getWindow: () => mainWindow,
		})

		app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow() })
	}).catch(error => {
		console.error('[desktop] startup failed', error)
		app.quit()
	})
}

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
	closeAllSellerCheckouts()
	stopDesktopUpdater()
})
