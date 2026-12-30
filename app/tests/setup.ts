interface JsdomRuntimeGlobal {
	jsdom?: { window: Window }
}

const jsdomWindow = (globalThis as typeof globalThis & JsdomRuntimeGlobal).jsdom?.window

// Node 26 defines an unusable global localStorage without --localstorage-file.
// Vitest then mistakes the key for an existing implementation and skips jsdom's.
if (jsdomWindow) {
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: jsdomWindow.localStorage,
	})
	// jsdom 31 ships a native matchMedia backed by a hardcoded 1024x768 viewport,
	// which flips mobile unit/integration tests into the wide split-pane layout.
	// Keep the phone baseline here; tests that check dark mode or wide layouts
	// stub matchMedia explicitly or run in tests/browser/.
	const defaultMatchMedia = (media: string): MediaQueryList => ({
		matches: false,
		media,
		onchange: null,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		addListener: () => undefined,
		removeListener: () => undefined,
		dispatchEvent: () => false,
	})
	Object.defineProperty(globalThis, 'matchMedia', {
		configurable: true,
		writable: true,
		value: defaultMatchMedia,
	})
	Object.defineProperty(jsdomWindow, 'matchMedia', {
		configurable: true,
		writable: true,
		value: defaultMatchMedia,
	})
}

/*
 * The foreground request pool is a session singleton and now carries a token
 * bucket, so a test file that spends the allowance would leave every later test
 * waiting on a refill it has no reason to wait for. Cleared before each test,
 * which is also the isolation a shared budget needs to be tested honestly.
 */
import { beforeEach } from 'vitest'
import { resetVendoSession } from '../src/lib/db-api.js'
import { resetForegroundPool } from '../src/lib/throttle.js'

beforeEach(() => {
	resetForegroundPool()
	resetVendoSession()
})
