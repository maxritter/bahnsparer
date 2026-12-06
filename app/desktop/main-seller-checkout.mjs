// Seller checkout windows for the Electron main process: each provider checkout
// runs in its own sandboxed, cache-less session and reports back over IPC.
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import {
	DESKTOP_CHECKOUT_IPC, desktopCheckoutAllowsNavigation, desktopCheckoutCanSettleAbortedLoad,
	desktopCheckoutIsReadyUrl,
	desktopCheckoutMessageMatchesProvider, desktopCheckoutProviderForEntry,
	validateDesktopCheckoutChildMessage, validateDesktopCheckoutExecuteOptions,
	validateDesktopCheckoutIdOptions, validateDesktopCheckoutOpenOptions, wrapDesktopCheckoutScript,
} from '../src/lib/seller-checkout-desktop.ts'

const MAX_ACTIVE_CHECKOUTS = 4
const MAX_PENDING_CAPABILITIES = 8
const UNTRUSTED_CHECKOUT_SENDER = 'untrusted seller checkout IPC sender'
const CHECKOUT_UNAVAILABLE = 'seller checkout is not available'

const sellerCheckouts = new Map()
let host = {
	getMainWindow: () => null,
	trustedIpcSender: () => false,
	windowBackground: () => undefined,
}

const trustedCheckoutSender = event => {
	const mainWindow = host.getMainWindow()
	return host.trustedIpcSender(event) && mainWindow !== null && !mainWindow.isDestroyed() &&
		event.sender === mainWindow.webContents
}

const assertTrustedCheckoutSender = event => {
	if (!trustedCheckoutSender(event)) {
		throw new Error(UNTRUSTED_CHECKOUT_SENDER)
	}
}

const checkoutEvent = (record, type, value = {}) => {
	if (record.owner.isDestroyed()) {
		return
	}
	record.owner.send(DESKTOP_CHECKOUT_IPC.event, { type, id: record.id, ...value })
}

const cleanupSellerCheckout = (record, notify = true) => {
	if (record.cleanupStarted) {
		return record.cleanupPromise ?? Promise.resolve()
	}
	record.cleanupStarted = true
	sellerCheckouts.delete(record.id)
	record.capabilities.clear()
	const lastUrl = record.window.isDestroyed()
		? record.lastUrl
		: record.window.webContents.getURL() || record.lastUrl
	if (!record.window.isDestroyed()) {
		record.window.destroy()
	}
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
	assertTrustedCheckoutSender(event)
	const { id } = validateDesktopCheckoutIdOptions(value)
	const record = sellerCheckouts.get(id)
	if (!record || record.owner !== event.sender) {
		throw new Error(CHECKOUT_UNAVAILABLE)
	}
	return record
}

const allowedCheckoutAfterAbortedLoad = async (record, error) => {
	if (record.cleanupStarted || record.window.isDestroyed()) {
		return false
	}
	const currentUrl = record.window.webContents.getURL()
	if (!desktopCheckoutCanSettleAbortedLoad(record.providerId, error, currentUrl)) {
		return false
	}
	await new Promise(resolve => setTimeout(resolve, 250))
	if (record.cleanupStarted || record.window.isDestroyed()) {
		return false
	}
	const settledUrl = record.window.webContents.getURL()
	return desktopCheckoutCanSettleAbortedLoad(record.providerId, error, settledUrl)
}

const wireSellerCheckoutWindow = (window, record) => {
	const navigation = (navigationEvent, url, isMainFrame = true) => {
		if (!isMainFrame || record.cleanupStarted) {
			return
		}
		record.lastUrl = url
		checkoutEvent(record, 'urlChangeEvent', { url })
		if (desktopCheckoutAllowsNavigation(record.providerId, url, record.revealed)) {
			return
		}
		navigationEvent?.preventDefault?.()
		void cleanupSellerCheckout(record)
	}
	const cleanup = () => {
		void cleanupSellerCheckout(record)
	}
	window.webContents.on('will-navigate', (navigationEvent, url) => {
		navigation(navigationEvent, url)
	})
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
		if (record.cleanupStarted) {
			return
		}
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
	window.webContents.on('render-process-gone', cleanup)
	window.on('unresponsive', cleanup)
	window.on('closed', cleanup)
}

const handleSellerCheckoutOpen = async (event, value) => {
	assertTrustedCheckoutSender(event)
	const options = validateDesktopCheckoutOpenOptions(value)
	if (sellerCheckouts.size >= MAX_ACTIVE_CHECKOUTS) {
		throw new Error('too many seller checkouts')
	}
	const providerId = desktopCheckoutProviderForEntry(options.url)
	if (!providerId) {
		throw new Error('seller checkout provider is not available')
	}
	const id = randomBytes(16).toString('hex')
	const checkoutSession = session.fromPartition(`bahnsparer-checkout-${id}`, { cache: false })
	checkoutSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
	checkoutSession.setPermissionCheckHandler(() => false)
	const window = new BrowserWindow({
		parent: host.getMainWindow() ?? undefined,
		title: options.title ?? 'Anbieter',
		width: 1040,
		height: 780,
		minWidth: 360,
		minHeight: 600,
		show: false,
		backgroundColor: host.windowBackground(),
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
		if (record.cleanupStarted) {
			throw new Error('seller checkout closed while loading')
		}
		return { id }
	} catch (error) {
		if (await allowedCheckoutAfterAbortedLoad(record, error)) {
			return { id }
		}
		await cleanupSellerCheckout(record)
		throw error
	}
}

const handleSellerCheckoutExecute = async (event, value) => {
	assertTrustedCheckoutSender(event)
	const options = validateDesktopCheckoutExecuteOptions(value)
	const record = sellerCheckoutFor(event, { id: options.id })
	if (record.revealed || record.window.isDestroyed()) {
		throw new Error('seller checkout is not hidden')
	}
	const currentUrl = record.window.webContents.getURL() || record.lastUrl
	if (!desktopCheckoutAllowsNavigation(record.providerId, currentUrl, false)) {
		await cleanupSellerCheckout(record)
		throw new Error('seller checkout left the preparation flow')
	}
	// Electron defers executeJavaScript until a pending main-frame load ends.
	// Its did-navigate event would invalidate a capability minted now, while
	// the delayed script could still set a provider's one-shot ready flag.
	// The runtime retries on browserPageLoaded with a fresh capability.
	if (record.window.webContents.isLoadingMainFrame()) {
		return
	}
	const capability = randomBytes(32).toString('hex')
	while (record.capabilities.size >= MAX_PENDING_CAPABILITIES) {
		const oldest = record.capabilities.values().next().value
		if (!oldest) {
			break
		}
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
	if (record.window.isDestroyed()) {
		throw new Error(CHECKOUT_UNAVAILABLE)
	}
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
	if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
		return
	}
	const record = [...sellerCheckouts.values()].find(candidate =>
		!candidate.cleanupStarted && candidate.window.webContents === event.sender)
	if (!record) {
		return
	}
	const message = validateDesktopCheckoutChildMessage(value, record.capabilities)
	if (!message) {
		return
	}
	record.capabilities.delete(message.capability)
	if (!desktopCheckoutMessageMatchesProvider(record.providerId, message.detail.providerId)) {
		return
	}
	if (message.detail.kind === 'bahnsparer-seller-ready') {
		if (!desktopCheckoutIsReadyUrl(record.providerId, record.lastUrl)) {
			return
		}
		record.readinessProved = true
	}
	checkoutEvent(record, 'messageFromWebview', { detail: message.detail })
}

/**
 * Registers the seller checkout IPC handlers. The host supplies the main window,
 * the app-frame trust check and the current window background colour.
 */
export const registerSellerCheckout = options => {
	host = options
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.open, handleSellerCheckoutOpen)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.execute, handleSellerCheckoutExecute)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.show, handleSellerCheckoutShow)
	ipcMain.handle(DESKTOP_CHECKOUT_IPC.close, async (event, value) => {
		const record = sellerCheckoutFor(event, value)
		await cleanupSellerCheckout(record)
	})
	ipcMain.on(DESKTOP_CHECKOUT_IPC.childMessage, handleSellerCheckoutChildMessage)
}

export const closeAllSellerCheckouts = () => {
	for (const record of sellerCheckouts.values()) {
		void cleanupSellerCheckout(record, false)
	}
}
