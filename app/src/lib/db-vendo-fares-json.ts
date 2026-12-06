// Narrowing helpers for the untyped Vendo answers. Split from
// db-vendo-fares.ts, whose parsers all read through them.

export type JsonObject = Record<string, unknown>

export const objectOf = (value: unknown): JsonObject | null => (
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as JsonObject
		: null
)

export const objectsOf = (value: unknown): JsonObject[] => (
	Array.isArray(value) ? value.map(objectOf).filter((one): one is JsonObject => one !== null) : []
)

export const textOf = (value: unknown): string | null => typeof value === 'string' ? value : null
export const numberOf = (value: unknown): number | null => typeof value === 'number' ? value : null

/** An id DB sends as a string or a bare number, as text; anything else is empty. */
export const idTextOf = (value: unknown): string => {
	if (typeof value === 'string') {
		return value
	}
	return typeof value === 'number' ? String(value) : ''
}
