import type { SncfPlatformRequest } from './seller-sncf-session.js'
import { SNCF_ORIGIN, SNCF_REFERER, byteLength } from './seller-sncf-session-bff.js'
import { validatedTelemetry, type SncfRuntimeTelemetry } from './seller-sncf-session-telemetry.js'

export const SNCF_DATADOME_ENDPOINT = 'https://api-js.datadome.co/js/'
export const SNCF_DATADOME_PUBLIC_SITE_KEY = '746B7C2640FFCBD6D2BEC599D9FB5F'
export const SNCF_DATADOME_TAG_VERSION = '5.9.2'
export const MAX_COOKIE_BYTES = 4096

const MAX_DATADOME_RESPONSE_BYTES = 32_000
const COOKIE_VALUE = /^[A-Za-z0-9._~-]{20,4090}$/
const MAX_AGE_SECONDS = /^\d{1,10}$/

export interface DatadomeCookie {
	header: string
	expiresAt: number
}

const formBody = (fields: Readonly<Record<string, string>>): string => Object.entries(fields)
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
	.join('&')

/** The anonymous DataDome telemetry POST, built from bounded real WebView values. */
export const datadomeRequest = (telemetry: SncfRuntimeTelemetry, now: number): SncfPlatformRequest => {
	const value = validatedTelemetry(telemetry)
	const jsData = {
		ua: value.userAgent,
		lg: value.language,
		hc: value.hardwareConcurrency,
		dvm: value.deviceMemoryGb,
		br_ow: value.outerWidth,
		br_oh: value.outerHeight,
		br_w: value.screenWidth,
		br_h: value.screenHeight,
		rs_w: value.availableWidth,
		rs_h: value.availableHeight,
		rs_cd: value.colorDepth,
		pr: value.devicePixelRatio,
		tz: value.timezoneOffsetMinutes,
		tzp: value.timezone,
		vnd: value.vendor,
		ckwa: String(value.cookieEnabled),
		str_ss: String(value.sessionStorageAvailable),
		str_ls: String(value.localStorageAvailable),
		str_idb: String(value.indexedDbAvailable),
		jset: Math.floor(now / 1000),
	}
	return {
		url: SNCF_DATADOME_ENDPOINT,
		referrer: SNCF_REFERER,
		method: 'POST',
		headers: {
			Accept: 'application/json, text/plain, */*',
			'Accept-Language': `${value.language},en;q=0.8`,
			'Content-Type': 'application/x-www-form-urlencoded',
			Origin: SNCF_ORIGIN,
			Referer: SNCF_REFERER,
			'User-Agent': value.userAgent,
		},
		body: formBody({
			ddv: SNCF_DATADOME_TAG_VERSION,
			eventCounters: '[]',
			jsType: 'ch',
			ddk: SNCF_DATADOME_PUBLIC_SITE_KEY,
			request: '/',
			responsePage: 'origin',
			cid: 'null',
			Referer: SNCF_ORIGIN,
			jsData: JSON.stringify(jsData),
		}),
	}
}

const maxAgeExpiry = (value: string, now: number): number | null => {
	if (!MAX_AGE_SECONDS.test(value)) {
		return null
	}
	const seconds = Number(value)
	return seconds <= 0 ? now : now + seconds * 1000
}

const expiresExpiry = (value: string): number | null => {
	const parsed = Date.parse(value)
	return Number.isFinite(parsed) ? parsed : null
}

/** The expiry one cookie attribute declares, or null when it declares none. */
const attributeExpiry = (attribute: string, now: number): number | null => {
	const [rawName, ...rawValue] = attribute.split('=')
	const name = rawName?.trim().toLowerCase()
	const value = rawValue.join('=').trim()
	if (name === 'max-age') {
		return maxAgeExpiry(value, now)
	}
	return name === 'expires' ? expiresExpiry(value) : null
}

/** The earliest declared expiry, capped by the session lifetime; `now` once any attribute expired. */
const cookieExpiry = (attributes: readonly string[], now: number, ttlMs: number): number => {
	let declared = now + ttlMs
	for (const attribute of attributes) {
		const expiry = attributeExpiry(attribute, now)
		if (expiry === null) {
			continue
		}
		if (expiry <= now) {
			return now
		}
		declared = Math.min(declared, expiry)
	}
	return declared
}

/** The JSON object of a bounded, successful DataDome response, or null. */
const datadomeRecord = (body: string): Record<string, unknown> | null => {
	if (byteLength(body) > MAX_DATADOME_RESPONSE_BYTES) {
		return null
	}
	let value: unknown
	try {
		value = JSON.parse(body)
	} catch {
		return null
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return null
	}
	const record = value as Record<string, unknown>
	return record.status === 200 ? record : null
}

/** The datadome cookie value and its remaining attributes, or null for any other cookie. */
const datadomePair = (rawCookie: unknown): { value: string, attributes: string[] } | null => {
	if (typeof rawCookie !== 'string' || rawCookie.length > MAX_COOKIE_BYTES) {
		return null
	}
	const attributes = rawCookie.split(';')
	const pair = attributes.shift()?.trim() ?? ''
	const separator = pair.indexOf('=')
	const value = pair.slice(separator + 1)
	if (separator < 1 || pair.slice(0, separator) !== 'datadome' || !COOKIE_VALUE.test(value)) {
		return null
	}
	return { value, attributes }
}

/** Parse the DataDome response into a still-valid cookie header for the BFF request. */
export const datadomeCookie = (body: string, now: number, ttlMs: number): DatadomeCookie | null => {
	const pair = datadomePair(datadomeRecord(body)?.cookie)
	if (!pair) {
		return null
	}
	const expiresAt = cookieExpiry(pair.attributes, now, ttlMs)
	return expiresAt <= now ? null : { header: `datadome=${pair.value}`, expiresAt }
}
