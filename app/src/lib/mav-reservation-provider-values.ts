// Small readers for MAV's untyped JSON and its wall-clock instants.

const EXPLICIT_ISO_INSTANT =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/

const TRAIN_CATEGORY_ALIASES = new Map([
	['railjetxpress', 'rjx'],
	['railjet', 'rj'],
	['eurocity', 'ec'],
])

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const exactInteger = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

/** Whether every pair holds the same value. */
export const allEqual = (pairs: ReadonlyArray<readonly [unknown, unknown]>): boolean =>
	pairs.every(([left, right]) => left === right)

export const normalizedTrainCategory = (value: string): string => {
	const normalized = value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
	return TRAIN_CATEGORY_ALIASES.get(normalized) ?? normalized
}

const utcParts = (date: Date): number[] => [
	date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
	date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(),
]

/** An explicit-offset ISO instant as `YYYY-MM-DDTHH:mm:ss<offset>`, or null for anything not a real wall time. */
export const wallInstant = (value: string): string | null => {
	const match = EXPLICIT_ISO_INSTANT.exec(value)
	if (!match) {
		return null
	}
	const parts = match.slice(1, 7).map(part => Number(part ?? '0'))
	const parsed = new Date(Date.UTC(
		parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 0,
		parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0,
	))
	const sameParts = utcParts(parsed).every((part, index) => part === parts[index])
	if (!sameParts || !Number.isFinite(Date.parse(value))) {
		return null
	}
	return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}${match[7]}`
}

/** The wall instant of a `{ time }` object, or null. */
export const wallTime = (value: unknown): string | null =>
	wallInstant(stringValue(objectValue(value)?.time) ?? '')

/** Minutes east of UTC for a `Z` or `+hh:mm`/`-hh:mm` suffix. */
export const offsetMinutes = (suffix: string): number => {
	if (suffix === 'Z') {
		return 0
	}
	const magnitude = Number(suffix.slice(1, 3)) * 60 + Number(suffix.slice(4, 6))
	return suffix.startsWith('+') ? magnitude : -magnitude
}

export const shiftedWallInstant = (value: string, minutes: number): string | null => {
	const wall = wallInstant(value)
	if (!wall) {
		return null
	}
	const suffix = /(?:Z|[+-]\d{2}:\d{2})$/.exec(wall)?.[0]
	if (!suffix) {
		return null
	}
	const shifted = new Date(Date.parse(wall) + (offsetMinutes(suffix) + minutes) * 60_000)
	return Number.isFinite(shifted.getTime()) ? `${shifted.toISOString().slice(0, 19)}${suffix}` : null
}
