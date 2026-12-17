import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, powerMonitor, protocol, session, shell } from 'electron'
import electronUpdater from 'electron-updater'
import {
	DB_COOKIE_DOMAINS, isTrustedAppUrl, resolveAppAsset, safeExternalUrl,
	validateDbRequest,
} from './security.mjs'
import { isDbOfferUrl, isVendoUrl, requestDbOffer } from './bahn-request.mjs'
import { startDesktopUpdater } from './updater.mjs'
import { closeAllSellerCheckouts, registerSellerCheckout } from './main-seller-checkout.mjs'

const APP_URL = 'app://bahnsparer/'
const IPC_REQUEST = 'bahnsparer:db-request'
const IPC_CLEAR_COOKIES = 'bahnsparer:db-clear-cookies'
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
// Matches the renderer's per-attempt deadline (src/lib/request-policy.ts), so a
// request the renderer has given up on is also cancelled here.
const REQUEST_TIMEOUT_MS = 20_000
const appWindowBackground = () => nativeTheme.shouldUseDarkColors ? '#0e1116' : '#f5f4f1'
const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data:",
	"font-src 'self'",
	"connect-src 'self' https://global.api.flixbus.com",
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

const openExternal = async value => {
	const url = safeExternalUrl(value)
	if (!url) {
		return
	}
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

const assertTrustedIpcSender = event => {
	if (!trustedIpcSender(event)) {
		throw new Error('untrusted desktop IPC sender')
	}
}

const registerDbTransport = () => {
	ipcMain.handle(IPC_REQUEST, async (event, value) => {
		assertTrustedIpcSender(event)
		const request = validateDbRequest(value)
		if (isDbOfferUrl(request.url)) {
			const response = await requestDbOffer(request, REQUEST_TIMEOUT_MS)
			if (Buffer.byteLength(response.body) > MAX_RESPONSE_BYTES) {
				throw new Error('DB response is too large')
			}
			return response
		}
		const response = await session.defaultSession.fetch(request.url, {
			method: request.method,
			headers: request.headers,
			body: request.method === 'GET' || request.method === 'HEAD' || request.body === null
				? undefined : request.body,
			...(isVendoUrl(request.url) ? { credentials: 'omit' } : {}),
			redirect: 'error',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		})
		const body = await response.text()
		if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) {
			throw new Error('DB response is too large')
		}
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
		assertTrustedIpcSender(event)
		const jar = session.defaultSession.cookies
		for (const domain of DB_COOKIE_DOMAINS) {
			const cookies = await jar.get({ domain })
			for (const cookie of cookies) {
				const host = cookie.domain?.replace(/^\./, '') ?? domain
				const url = `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path ?? '/'}`
				await jar.remove(url, cookie.name)
			}
		}
	})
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
	window.on('closed', () => {
		if (mainWindow === window) {
			mainWindow = null
		}
	})
	window.webContents.on('will-attach-webview', event => event.preventDefault())
	window.webContents.on('will-navigate', (event, url) => {
		if (isTrustedAppUrl(url)) {
			return
		}
		event.preventDefault()
		void openExternal(url)
	})
	window.webContents.setWindowOpenHandler(({ url }) => {
		void openExternal(url)
		return { action: 'deny' }
	})
	await window.loadURL(APP_URL)
}

const startApp = async () => {
	app.setAppUserModelId('de.bahnsparer.app')
	session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
	await registerAppProtocol()
	registerDbTransport()
	registerCookieReset()
	registerSellerCheckout({
		getMainWindow: () => mainWindow,
		trustedIpcSender,
		windowBackground: appWindowBackground,
	})
	await createWindow()
	const { autoUpdater } = electronUpdater
	stopDesktopUpdater = startDesktopUpdater({
		autoUpdater,
		app,
		dialog,
		powerMonitor,
		getWindow: () => mainWindow,
	})

	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			void createWindow()
		}
	})
}

const focusExistingWindow = () => {
	if (!mainWindow) {
		return
	}
	if (mainWindow.isMinimized()) {
		mainWindow.restore()
	}
	mainWindow.focus()
}

// The bundle is CommonJS (package.json "main": desktop-dist/main.cjs), so
// top-level await is unavailable; a second instance hands focus to the first
// and quits.
const startSingleInstance = () => {
	if (!app.requestSingleInstanceLock()) {
		app.quit()
		return
	}
	app.on('second-instance', focusExistingWindow)
	app.whenReady().then(startApp).catch(error => {
		console.error('[desktop] startup failed', error)
		app.quit()
	})
}

startSingleInstance()

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') {
		app.quit()
	}
})

app.on('will-quit', () => {
	closeAllSellerCheckouts()
	stopDesktopUpdater()
})
