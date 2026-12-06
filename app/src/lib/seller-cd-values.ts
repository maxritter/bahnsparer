/** Shared CD seller identifiers and fail-closed readers for untrusted CD payloads. */
export const CD_SELLER_ID = 'cd'
export const CD_SELLER_NAME = '\u010cD'

export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const nonEmptyString = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const positiveInteger = (value: unknown): number | null => {
	const parsed = integer(value)
	return parsed !== null && parsed > 0 ? parsed : null
}

export const validInstant = (value: string | null | undefined): value is string =>
	typeof value === 'string' && ISO_INSTANT.test(value)
