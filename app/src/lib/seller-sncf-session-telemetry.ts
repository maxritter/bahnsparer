/** Actual browser values used for the anonymous SNCF DataDome telemetry call. */
export interface SncfRuntimeTelemetry {
	userAgent: string
	language: string
	hardwareConcurrency: number | null
	deviceMemoryGb: number | null
	outerWidth: number
	outerHeight: number
	screenWidth: number
	screenHeight: number
	availableWidth: number
	availableHeight: number
	colorDepth: number
	devicePixelRatio: number
	timezone: string
	timezoneOffsetMinutes: number
	vendor: string
	cookieEnabled: boolean
	sessionStorageAvailable: boolean
	localStorageAvailable: boolean
	indexedDbAvailable: boolean
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

const INVALID_TELEMETRY = 'Invalid SNCF runtime telemetry'
const MAX_DIMENSION = 100_000
const MINUTES_PER_DAY = 1440

const inRange = (value: number, minimum: number, maximum: number): boolean =>
	value >= minimum && value <= maximum

/** Trimmed, non-empty text of at most `maximum` characters without control characters. */
export const safeText = (value: string, maximum: number): string | null => {
	const trimmed = value.trim()
	return inRange(trimmed.length, 1, maximum) && !CONTROL_CHARACTER.test(trimmed)
		? trimmed
		: null
}

const finiteInteger = (value: number | null, minimum: number, maximum: number): number | null =>
	value !== null && Number.isSafeInteger(value) && inRange(value, minimum, maximum) ? value : null

const finiteNumber = (value: number, minimum: number, maximum: number): number | null =>
	Number.isFinite(value) && inRange(value, minimum, maximum) ? value : null

const storageAvailable = (name: 'localStorage' | 'sessionStorage'): boolean => {
	try {
		const storage = globalThis[name]
		if (!storage) {
			return false
		}
		const key = `bahnsparer-sncf-${name}`
		storage.setItem(key, key)
		storage.removeItem(key)
		return true
	} catch {
		return false
	}
}

/** Read browser telemetry from the actual app WebView instead of inventing a fingerprint. */
export const collectSncfRuntimeTelemetry = (): SncfRuntimeTelemetry => {
	if (typeof navigator === 'undefined' || typeof screen === 'undefined') {
		throw new TypeError('SNCF browser telemetry is unavailable')
	}
	const extendedNavigator = navigator as Navigator & { deviceMemory?: number }
	const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone
	// DataDome expects the vendor string; read it without the deprecated typed property.
	const vendor: unknown = Reflect.get(navigator, 'vendor')
	return {
		userAgent: navigator.userAgent,
		language: navigator.language,
		hardwareConcurrency: Number.isSafeInteger(navigator.hardwareConcurrency)
			? navigator.hardwareConcurrency : null,
		deviceMemoryGb: typeof extendedNavigator.deviceMemory === 'number'
			? extendedNavigator.deviceMemory : null,
		outerWidth: globalThis.outerWidth,
		outerHeight: globalThis.outerHeight,
		screenWidth: screen.width,
		screenHeight: screen.height,
		availableWidth: screen.availWidth,
		availableHeight: screen.availHeight,
		colorDepth: screen.colorDepth,
		devicePixelRatio: globalThis.devicePixelRatio,
		timezone,
		timezoneOffsetMinutes: new Date().getTimezoneOffset(),
		vendor: typeof vendor === 'string' ? vendor : '',
		cookieEnabled: navigator.cookieEnabled,
		sessionStorageAvailable: storageAvailable('sessionStorage'),
		localStorageAvailable: storageAvailable('localStorage'),
		indexedDbAvailable: typeof indexedDB !== 'undefined',
	}
}

/** An optional reading is valid when it is absent or survived its own bounds check. */
const optionalReadingIsValid = (raw: number | null, bounded: number | null): boolean =>
	raw === null || bounded !== null

const displayIsValid = (value: SncfRuntimeTelemetry): boolean => {
	const dimensions = [
		value.outerWidth, value.outerHeight, value.screenWidth, value.screenHeight,
		value.availableWidth, value.availableHeight,
	]
	return dimensions.every(dimension => finiteInteger(dimension, 0, MAX_DIMENSION) !== null) &&
		finiteInteger(value.colorDepth, 1, 128) !== null &&
		finiteNumber(value.devicePixelRatio, 0.1, 32) !== null
}

const timezoneOffsetIsValid = (value: SncfRuntimeTelemetry): boolean =>
	finiteInteger(value.timezoneOffsetMinutes, -MINUTES_PER_DAY, MINUTES_PER_DAY) !== null

/** Bound every telemetry field before it is sent to DataDome; throws for any implausible value. */
export const validatedTelemetry = (value: SncfRuntimeTelemetry): SncfRuntimeTelemetry => {
	const userAgent = safeText(value.userAgent, 512)
	const language = safeText(value.language, 32)
	const timezone = safeText(value.timezone, 80)
	const vendor = value.vendor.trim().length === 0 ? '' : safeText(value.vendor, 120)
	if (!userAgent || !language || !timezone || vendor === null) {
		throw new Error(INVALID_TELEMETRY)
	}
	const hardwareConcurrency = finiteInteger(value.hardwareConcurrency, 1, 256)
	const deviceMemoryGb = value.deviceMemoryGb === null
		? null : finiteNumber(value.deviceMemoryGb, 0.1, 1024)
	const readingsAreValid = optionalReadingIsValid(value.hardwareConcurrency, hardwareConcurrency) &&
		optionalReadingIsValid(value.deviceMemoryGb, deviceMemoryGb)
	if (!readingsAreValid || !displayIsValid(value) || !timezoneOffsetIsValid(value)) {
		throw new Error(INVALID_TELEMETRY)
	}
	return { ...value, userAgent, language, timezone, vendor, hardwareConcurrency, deviceMemoryGb }
}
