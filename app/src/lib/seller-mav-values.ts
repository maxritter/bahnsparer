const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const INSTANT_PARTS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/
const INSTANT_OFFSET = /(Z|([+-])(\d{2}):(\d{2}))$/

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

/** A non-empty array, or null for anything else. */
export const nonEmptyArray = (value: unknown): unknown[] | null =>
	Array.isArray(value) && value.length > 0 ? value : null

/** Whether every expected field reads, through `read`, as exactly its expected value. */
export const fieldsMatch = <T>(
	raw: Readonly<Record<string, unknown>>,
	expected: Readonly<Record<string, T>>,
	read: (value: unknown) => T | null,
): boolean => Object.entries(expected).every(([key, value]) => read(raw[key]) === value)

export const pricesEqual = (left: number, right: number): boolean => Math.abs(left - right) < 0.005

export const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const utcParts = (date: Date): number[] => [
	date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
	date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(),
]

export const validInstant = (value: string): boolean => {
	if (!ISO_INSTANT.test(value) || !Number.isFinite(Date.parse(value))) {
		return false
	}
	const parts = INSTANT_PARTS.exec(value)
	if (!parts) {
		return false
	}
	const expected = parts.slice(1, 7).map(part => Number(part ?? '0'))
	const [year = 0, month = 1, day = 0, hours = 0, minutes = 0, seconds = 0] = expected
	const local = new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds))
	return utcParts(local).every((part, index) => part === expected[index])
}

/** A present, valid ISO instant. */
export const isInstant = (value: string | null): value is string =>
	value !== null && validInstant(value)

const offsetMinutes = (instant: string): number | null => {
	const match = INSTANT_OFFSET.exec(instant)
	if (!match) {
		return null
	}
	if (match[1] === 'Z') {
		return 0
	}
	if (!match[2] || !match[3] || !match[4]) {
		return null
	}
	const minutes = Number(match[3]) * 60 + Number(match[4])
	return match[2] === '+' ? minutes : -minutes
}

export const shiftedInstant = (instant: string, minutes: number): string | null => {
	if (!validInstant(instant)) {
		return null
	}
	const offset = offsetMinutes(instant)
	const parsed = Date.parse(instant)
	if (offset === null || !Number.isFinite(parsed)) {
		return null
	}
	const local = new Date(parsed + (offset + minutes) * 60_000)
	if (!Number.isFinite(local.getTime())) {
		return null
	}
	const suffix = instant.endsWith('Z') ? 'Z' : instant.slice(-6)
	return `${local.toISOString().slice(0, 19)}${suffix}`
}
