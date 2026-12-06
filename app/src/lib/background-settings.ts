import { Capacitor, registerPlugin } from '@capacitor/core'

export type BackgroundPlatform = 'android' | 'ios' | 'unsupported'
export type BackgroundState = 'available' | 'denied' | 'restricted' | 'unknown' | 'unsupported'

export interface BackgroundStatus {
	platform: BackgroundPlatform
	state: BackgroundState
	powerSaveMode: boolean
}

interface BackgroundSettingsPlugin {
	status(): Promise<{ state: string; powerSaveMode?: boolean }>
	openSettings(): Promise<void>
}

const nativePlugin = registerPlugin<BackgroundSettingsPlugin>('BackgroundSettings')

export const backgroundPlatform = (): BackgroundPlatform => {
	if (!Capacitor.isNativePlatform()) {
		return 'unsupported'
	}
	const platform = Capacitor.getPlatform()
	return platform === 'android' || platform === 'ios' ? platform : 'unsupported'
}

export const emptyBackgroundStatus = (): BackgroundStatus => {
	const platform = backgroundPlatform()
	return platform === 'unsupported'
		? { platform, state: 'unsupported', powerSaveMode: false }
		: { platform, state: 'unknown', powerSaveMode: false }
}

const validState = (value: string): BackgroundState =>
	value === 'available' || value === 'denied' || value === 'restricted' ? value : 'unknown'

/**
 * Reads only states the operating system exposes without extra permission.
 *
 * Android reports an explicit background restriction and its current battery
 * saver. It does not expose the manufacturer's complete optimization screen,
 * so "available" deliberately means "not explicitly restricted", not a timing
 * promise. iOS exposes Background App Refresh and Low Power Mode directly.
 */
export const getBackgroundStatus = async (): Promise<BackgroundStatus> => {
	const fallback = emptyBackgroundStatus()
	if (fallback.platform === 'unsupported') {
		return fallback
	}
	try {
		const result = await nativePlugin.status()
		return {
			platform: fallback.platform,
			state: validState(result.state),
			powerSaveMode: result.powerSaveMode === true,
		}
	} catch {
		// An older installed shell can temporarily serve a newer web bundle during
		// development. Missing native code must never block the rest of the app.
		return fallback
	}
}

/** Opens the app's own system-settings page, when the native shell supports it. */
export const openBackgroundSettings = async (): Promise<boolean> => {
	if (backgroundPlatform() === 'unsupported') {
		return false
	}
	try {
		await nativePlugin.openSettings()
		return true
	} catch {
		return false
	}
}
