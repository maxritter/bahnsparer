// Recovery from a block DB's bot manager has stored on THIS DEVICE.
//
// Every DB host the app talks to sits behind Akamai Bot Manager, which carries
// its verdict in a cookie. Measured against int.bahn.de on 2026-08-19, a plain
// 200 already sets:
//
//   set-cookie: _abck=...; Domain=.bahn.de; Max-Age=31536000; Secure
//   set-cookie: bm_sz=...; Domain=.bahn.de; Max-Age=14400
//
// and every runtime this app ships in keeps that jar ON DISK - HTTPCookieStorage
// on iOS, android.webkit.CookieManager on Android, Chromium's session jar in
// Electron. So a blocked verdict outlives the request that earned it: the app
// re-sends `_abck` on everything afterwards and DB answers 403 OPS_BLOCKED for
// up to a year, across relaunches, network changes and app updates alike.
// Deleting the app was the only way out, and the message told the traveller to
// try again later - advice that could not work.
//
// The app owns NO cookies of its own: there is no backend, the WebView is
// loaded from a local scheme, and DB account auth runs in
// ASWebAuthenticationSession / Custom Tabs with its refresh token in the
// keychain. Clearing the jar therefore loses nothing.

import { Capacitor, CapacitorCookies } from '@capacitor/core'
import { resetAndroidDbTransportSession } from './android-db-transport.js'
import { desktopBridge } from './desktop.js'

/**
 * Drops the cookie jar the current runtime shares with its HTTP stack.
 *
 * Returns whether anything could be cleared, which is what earns a request its
 * one retry - a runtime with no reachable jar must not spend a second request
 * proving the block is still there.
 *
 * ⛔ Capacitor's per-URL `clearCookies` is NOT enough on Android. It removes a
 * cookie by writing an expired one for that URL, and a cookie written for
 * `https://int.bahn.de` is host-scoped, so the `Domain=.bahn.de` cookie that
 * carries the verdict survives it. `clearAllCookies` goes through
 * `CookieManager.removeAllCookies` and does remove it. Android's Cronet stack
 * also keeps its own in-memory CookieMonster, so Android resets that session
 * alongside WebView's jar. Electron is precise instead, because that transport
 * is ours and its jar is queryable by domain.
 */
interface ClearDbCookiesDeps {
	clearNativeCookies?: () => Promise<void>
	resetAndroidSession?: () => Promise<boolean>
}

export const clearDbCookies = async (deps: ClearDbCookiesDeps = {}): Promise<boolean> => {
	const desktop = desktopBridge()
	if (desktop?.clearCookies) {
		await desktop.clearCookies()
		return true
	}
	if (!Capacitor.isNativePlatform()) {
		return false
	}
	const clearNativeCookies = deps.clearNativeCookies ?? (() => CapacitorCookies.clearAllCookies())
	const resetAndroidSession = deps.resetAndroidSession ?? resetAndroidDbTransportSession
	const tasks: Array<Promise<unknown>> = [clearNativeCookies()]
	if (Capacitor.getPlatform() === 'android') {
		tasks.push(resetAndroidSession())
	}
	const results = await Promise.allSettled(tasks)
	return results.some(result => result.status === 'fulfilled')
}

/**
 * One recovery per app session, shared by every request in flight when the
 * block is discovered.
 *
 * The bound is the point. A search is up to 28 requests through one pool and
 * every one of them fails the moment the jar is poisoned; without the latch
 * each would clear and retry, doubling a search against a host that has just
 * said no. With it, the requests already in flight retry once between them and
 * every later one fails fast. A relaunch earns a fresh attempt, which is the
 * natural boundary - no fitted timeout to justify.
 */
export const createBlockRecovery = (
	clear: () => Promise<boolean> = clearDbCookies,
): (() => Promise<boolean>) => {
	let running: Promise<boolean> | null = null
	let spent = false
	return async (): Promise<boolean> => {
		if (spent) {
			return false
		}
		// A jar that cannot be cleared is not an error the caller should see: it
		// means no retry, so the original BlockedError stays the one that surfaces.
		if (!running) {
			running = clear().catch(() => false)
		}
		const cleared = await running
		spent = true
		return cleared
	}
}
