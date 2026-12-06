import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core'

// Theme preference: light, dark, or follow the device.
//
// The resolved theme is always written to <html data-theme>, so CSS never has
// to consult prefers-color-scheme itself. That keeps one source of truth per
// palette and lets an explicit choice override the OS in both directions -
// a media query alone can only ever add dark, never force light.
//
// Stored in localStorage rather than Capacitor Preferences because it must be
// readable synchronously before first paint; an async read would flash the
// wrong theme on every launch.

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

interface NativeThemePlugin {
	/**
	 * The PREFERENCE, not the resolved theme.
	 *
	 * Android pins the activity's night mode to whatever it is given, so
	 * handing it a resolved "light"/"dark" for a traveller who chose "follow the
	 * system" stopped the activity following the system at all - and the WebView
	 * with it. "system" is what keeps `MODE_NIGHT_FOLLOW_SYSTEM` in place.
	 */
	setTheme(options: { theme: ThemePreference }): Promise<void>
	/** The OS theme, read from the application context rather than the WebView. */
	getSystemTheme(): Promise<{ theme: ResolvedTheme }>
	addListener(
		event: 'systemThemeChanged',
		handler: (data: { theme: ResolvedTheme }) => void,
	): Promise<{ remove: () => void }>
}

const NativeTheme = registerPlugin<NativeThemePlugin>('NativeTheme')

export const THEME_KEY = 'bahnsparer.theme'

const isPreference = (value: unknown): value is ThemePreference =>
	value === 'system' || value === 'light' || value === 'dark'

export const readPreference = (): ThemePreference => {
	try {
		const stored = localStorage.getItem(THEME_KEY)
		return isPreference(stored) ? stored : 'system'
	} catch {
		return 'system'
	}
}

export const systemTheme = (): ResolvedTheme =>
	typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'

/**
 * The OS theme as the OS reports it, not as the WebView believes it.
 *
 * On Android those two disagree, and the media query is the one that is wrong:
 * `uiMode` sits in the activity's `configChanges` (so a theme switch does not
 * recreate the activity and reload the WebView mid-search), and the WebView
 * never re-reads `prefers-color-scheme` afterwards. Measured on a Pixel 7a,
 * Android 17, 2026-08-18: with the phone switched to light while the app was
 * open, `matchMedia('(prefers-color-scheme: dark)')` still reported true and
 * fired no `change` event.
 *
 * Everywhere else the media query is the honest answer and is used as-is.
 */
export const currentSystemTheme = async (): Promise<ResolvedTheme> => {
	if (Capacitor.getPlatform() !== 'android') {
		return systemTheme()
	}
	try {
		return (await NativeTheme.getSystemTheme()).theme
	} catch {
		return systemTheme()
	}
}

export const resolveTheme = (preference: ThemePreference): ResolvedTheme =>
	preference === 'system' ? systemTheme() : preference

/**
 * Writes the resolved theme to the document root.
 *
 * `known` is the OS theme when the caller has already asked for it. Only
 * Android ever passes it, and only because `resolveTheme` would otherwise fall
 * back to a media query that platform freezes.
 */
export const applyTheme = (preference: ThemePreference, known?: ResolvedTheme): ResolvedTheme => {
	const resolved = preference === 'system' && known ? known : resolveTheme(preference)
	document.documentElement.dataset.theme = resolved
	// Keeps the mobile browser/WebView chrome and form controls in step.
	const meta = document.querySelector('meta[name="theme-color"]')
	// The literals are --surface for each theme, because that is what the band
	// under the chrome actually is (the masthead). #10151d used to sit here and
	// was no token at all, so the system chrome was a colour the palette never
	// defined. They are literals rather than var() lookups because a meta tag
	// takes a resolved value.
	if (meta) {
		meta.setAttribute('content', resolved === 'dark' ? '#171c24' : '#ffffff')
	}
	if (Capacitor.isNativePlatform()) {
		// Capacitor names the icon contrast, not the page palette: Dark is light
		// foreground content intended for a dark background. The core SystemBars
		// plugin styles status and navigation bar together and, unlike the
		// separate status-bar plugin, carries none of the window-colour APIs
		// Android 15 deprecated, which Play flagged on build 1055.
		void SystemBars.setStyle({
			style: resolved === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
		}).catch(error => console.warn('[theme] could not update system-bar icons', error))
	}
	if (Capacitor.getPlatform() === 'android') {
		// Older WebViews are inset below Android 16's transparent system bars. The
		// exposed window background must therefore follow the explicit app theme,
		// not only the device theme, or dark mode leaves white icons on white chrome.
		//
		// The PREFERENCE goes over, not `resolved`: a resolved value pins the
		// activity's night mode, and a traveller who never touched the toggle
		// would be pinned to whatever the system happened to be at first launch.
		void NativeTheme.setTheme({ theme: preference })
			.catch(error => console.warn('[theme] could not update native Android chrome', error))
	}
	return resolved
}

export const savePreference = (preference: ThemePreference): void => {
	try {
		localStorage.setItem(THEME_KEY, preference)
	} catch {
		// A private-mode failure must not break theming.
	}
}

/**
 * Calls back when the OS theme changes, but only matters while the preference
 * is "system". Returns an unsubscribe function.
 *
 * Two sources, because neither covers both platforms. The media query is what
 * the web and iOS report; on Android it never fires (see `currentSystemTheme`),
 * and the native `systemThemeChanged` event - raised from the activity's own
 * `onConfigurationChanged` - is what does.
 */
export const watchSystemTheme = (onChange: () => void): (() => void) => {
	const unsubscribe: Array<() => void> = []

	if (typeof matchMedia === 'function') {
		const query = matchMedia('(prefers-color-scheme: dark)')
		query.addEventListener('change', onChange)
		unsubscribe.push(() => query.removeEventListener('change', onChange))
	}

	if (Capacitor.getPlatform() === 'android') {
		let live = true
		void NativeTheme.addListener('systemThemeChanged', onChange)
			.then(handle => {
				if (live) {
					unsubscribe.push(() => handle.remove())
				} else {
					handle.remove()
				}
			})
			.catch(error => console.warn('[theme] could not watch the Android system theme', error))
		unsubscribe.push(() => {
			live = false
		})
	}

	return () => {
		for (const off of unsubscribe) {
			off()
		}
	}
}

/*
 * One app-wide subscription, owned here rather than by a screen.
 *
 * It used to live in ThemeToggle, which only mounts on Profil - so the app
 * followed the device only while the traveller happened to be looking at the
 * settings screen. Everywhere else an OS switch did nothing, and the theme had
 * to be set by hand, which is what it was reported as.
 */

let stopWatching: (() => void) | null = null
const listeners = new Set<(resolved: ResolvedTheme) => void>()

/** Applies `preference` now, and keeps following the OS while it is "system". */
const sync = (preference: ThemePreference): void => {
	stopWatching?.()
	stopWatching = null

	const publish = (resolved: ResolvedTheme): void => {
		for (const listener of listeners) {
			listener(resolved)
		}
	}

	publish(applyTheme(preference))
	if (preference !== 'system') {
		return
	}

	const follow = (): void => {
		void currentSystemTheme().then(theme => publish(applyTheme('system', theme)))
	}
	// Once up front as well: on Android the media query the first `applyTheme`
	// read can be a launch behind the OS.
	follow()
	stopWatching = watchSystemTheme(follow)
}

/** Starts theme handling for the whole app. Safe to call once, at start-up. */
export const startThemeSync = (): void => sync(readPreference())

/** The traveller's own choice: stored, applied, and followed from now on. */
export const choosePreference = (preference: ThemePreference): void => {
	savePreference(preference)
	sync(preference)
}

/** Notifies on every resolved-theme change, so an icon can keep up. */
export const subscribeTheme = (listener: (resolved: ResolvedTheme) => void): (() => void) => {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}
