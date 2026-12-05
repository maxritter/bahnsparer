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
}

/*
 * The foreground request pool is a session singleton and now carries a token
 * bucket, so a test file that spends the allowance would leave every later test
 * waiting on a refill it has no reason to wait for. Cleared before each test,
 * which is also the isolation a shared budget needs to be tested honestly.
 */
import { beforeEach } from 'vitest'
import { resetForegroundPool } from '../src/lib/throttle.js'

beforeEach(() => { resetForegroundPool() })
