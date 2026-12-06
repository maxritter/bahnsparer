/** Plain-object guard shared by the desktop checkout validators. */
export const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether the object has exactly the expected keys, in any order. */
export const exactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
	const keys = Object.keys(value).sort((a, b) => a.localeCompare(b))
	const sortedExpected = [...expected].sort((a, b) => a.localeCompare(b))
	return keys.length === expected.length && keys.every((key, index) => key === sortedExpected[index])
}

export const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength

export const CHECKOUT_ID = /^[a-f0-9]{32}$/
export const CHECKOUT_CAPABILITY = /^[a-f0-9]{64}$/
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
