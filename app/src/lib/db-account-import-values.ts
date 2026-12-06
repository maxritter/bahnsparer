// Defensive readers for DB account (Vendo) documents and schedule normalisers.

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	isObject(value) ? value : null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const booleanValue = (value: unknown): boolean => value === true

export const nestedObject = (
	value: Record<string, unknown> | null,
	key: string,
): Record<string, unknown> | null => objectValue(value?.[key])

export const firstString = (...values: unknown[]): string | null => {
	for (const value of values) {
		const found = stringValue(value)
		if (found) {
			return found
		}
	}
	return null
}

export const lastObject = (value: unknown): Record<string, unknown> | null => {
	if (!Array.isArray(value) || value.length === 0) {
		return null
	}
	return objectValue(value.at(-1))
}

export const firstObject = (value: unknown): Record<string, unknown> | null => {
	if (!Array.isArray(value) || value.length === 0) {
		return null
	}
	return objectValue(value[0])
}

export const validIso = (value: unknown): string | null => {
	const iso = stringValue(value)
	return iso && !Number.isNaN(Date.parse(iso)) ? iso : null
}

export const normalizedStation = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

export const normalizedTime = (value: string): string => {
	const wallClock = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value)
	if (wallClock) {
		return `${wallClock[1]}T${wallClock[2]}`
	}
	return String(Math.floor(new Date(value).getTime() / 60_000))
}

export const normalizedEva = (value: string): string => {
	const compact = value.trim().toLowerCase().replaceAll(/\s+/g, '')
	return /^\d+$/.test(compact) ? compact.replace(/^0+(?=\d)/, '') : compact
}
