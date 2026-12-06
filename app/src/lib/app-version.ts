import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'

/** The marketing version of the installed iOS or Android build. */
export const marketingVersion = async (): Promise<string | null> => {
	if (!Capacitor.isNativePlatform()) {
		return null
	}
	try {
		const info = await App.getInfo()
		return typeof info.version === 'string' && info.version.length > 0 ? info.version : null
	} catch {
		return null
	}
}

/** The installed native build identity as `version+build`. */
export const buildId = async (): Promise<string | null> => {
	if (!Capacitor.isNativePlatform()) {
		return null
	}
	try {
		const info = await App.getInfo()
		if (typeof info.version !== 'string' || info.version.length === 0) {
			return null
		}
		const build = typeof info.build === 'string' && info.build.length > 0 ? info.build : '0'
		return `${info.version}+${build}`
	} catch {
		return null
	}
}

/** The desktop version embedded by Electron in its user agent. */
export const uaVersion = (agent: string = globalThis.navigator?.userAgent ?? ''): string | null => {
	const match = /(?:^|\s)Bahnsparer\/(\d+(?:\.\d+)*)/.exec(agent)
	return match ? match[1] : null
}
