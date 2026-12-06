import type { SellerProviderFailure } from './seller-quotes.js'

export const SNALLTAGET_NAME = 'Sn\u00e4llt\u00e5get'
export const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/
export const UIC = /^\d{9}$/
export const INVALID_RESPONSE: SellerProviderFailure['code'] = 'invalid-response'
export const MAX_TOTAL_SEK = 100_000
export const PASSENGER_ID = 'passenger_1'

export type JsonObject = Record<string, unknown>

export const isSingleton = (value: unknown): value is [unknown] =>
	Array.isArray(value) && value.length === 1

export const providerFailure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerProviderFailure => ({ code, retryable, message: null })

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

export const withoutLeadingZeros = (value: string): string => value.replace(/^0+/, '')

/** Whether a local date-time and a requested instant name the same minute. */
export const sameMinute = (local: string, instant: string | null): boolean =>
	local.slice(0, 16) === instant?.slice(0, 16)

/** Whether a train number equals the requested one, ignoring leading zeros. */
export const trainMatches = (trainNumber: string, requested: string | null): boolean =>
	requested !== null && withoutLeadingZeros(trainNumber) === withoutLeadingZeros(requested.trim())
