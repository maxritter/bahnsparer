import type { SellerProviderFailure, SellerQuoteResult } from './seller-quotes.js'

export const PKP_SELLER_ID = 'pkp'
export const PKP_SELLER_NAME = 'PKP Intercity'

export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

export const stringArray = (value: unknown): string[] | null => {
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
		return null
	}
	return value as string[]
}

/** The only element of a one-element array, otherwise undefined. */
export const onlyItem = (value: unknown): unknown =>
	Array.isArray(value) && value.length === 1 ? value[0] : undefined

export const providerFailure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string | null = null,
): SellerProviderFailure => ({ code, retryable, message })

export const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string | null = null,
): SellerQuoteResult => ({ kind: 'failure', failure: providerFailure(code, retryable, message) })

export const invalidResponse = (): SellerQuoteResult => failure('invalid-response', false)

export const incompleteResponse = (): SellerQuoteResult => failure('incomplete-response', false)

export const noQuotes = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

/** Wall-clock fields of a PKP `YYYY-MM-DD HH:MM:SS` match. */
export const localDateTimeFields = (match: RegExpExecArray): {
	year: number, month: number, day: number, hour: number, minute: number, second: number,
} => ({
	year: Number(match[1]),
	month: Number(match[2]),
	day: Number(match[3]),
	hour: Number(match[4]),
	minute: Number(match[5]),
	second: Number(match[6]),
})
