import { Capacitor, registerPlugin } from '@capacitor/core'

export type AppDistribution =
	| 'android-apk'
	| 'android-play'
	| 'ios-appstore'
	| 'ios-testflight'
	| 'unknown'

interface AppDistributionPlugin {
	getDistribution(): Promise<{ distribution?: string }>
}

const nativePlugin = registerPlugin<AppDistributionPlugin>('AppDistribution')

/** Accept only the four distribution channels understood by the policy API. */
export const normalizeDistribution = (value: unknown): AppDistribution =>
	value === 'android-apk' ||
	value === 'android-play' ||
	value === 'ios-appstore' ||
	value === 'ios-testflight'
		? value
		: 'unknown'

/** Identify the store or sideload path without requesting another permission. */
export const appDistribution = async (): Promise<AppDistribution> => {
	if (!Capacitor.isNativePlatform()) {
		return 'unknown'
	}
	try {
		return normalizeDistribution((await nativePlugin.getDistribution()).distribution)
	} catch {
		// Older native shells do not carry the bridge yet. The policy endpoint then
		// returns its safe platform fallback instead of guessing an APK or store.
		return 'unknown'
	}
}
