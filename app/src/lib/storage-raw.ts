// One stored string, from whichever store this platform has: Capacitor
// Preferences on native builds, localStorage everywhere else.

import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'

export const isNative = (): boolean => Capacitor.isNativePlatform()

/**
 * One stored string, from whichever store this platform has.
 *
 * Exported because the version gate needs the same durability guarantee as the
 * watches: `localStorage` in a WKWebView can be evicted under storage pressure,
 * and a gate that forgets it was told "no" is not a gate.
 */
export const readRaw = async (key: string): Promise<string | null> => {
	if (!isNative()) {
		try {
			return localStorage.getItem(key)
		} catch {
			return null
		}
	}
	const { value } = await Preferences.get({ key })
	return value
}

export const writeRaw = async (key: string, value: string): Promise<void> => {
	if (!isNative()) {
		try {
			localStorage.setItem(key, value)
		} catch {
			// Private mode or a full quota must not break the app.
		}
		return
	}
	await Preferences.set({ key, value })
}

export const removeRaw = async (key: string): Promise<void> => {
	if (!isNative()) {
		try {
			localStorage.removeItem(key)
		} catch {
			// Same contract as writeRaw: storage trouble must not break the app.
		}
		return
	}
	await Preferences.remove({ key })
}
