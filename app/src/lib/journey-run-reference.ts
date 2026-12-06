// Keep only the public Zuglauf id, so a boarded train remains reachable after
// it disappears from its origin's departure board. No live position is stored.
import type { Leg } from './types.js'

const KEY = 'bahnsparer.journey-run-references'
interface Reference { id: string, hasCoachSequence: boolean, expiresAt: number }
const MAX_ID_LENGTH = 2048
const keyFor = (leg: Leg): string => `${leg.line}|${leg.departure}|${leg.fromExtId}|${leg.toExtId}`
const isValidId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isReference = (item: unknown): item is Reference => {
	if (!item || typeof item !== 'object') {
		return false
	}
	const one = item as Partial<Reference>
	if (!isValidId(one.id)) {
		return false
	}
	return typeof one.hasCoachSequence === 'boolean' && isFiniteNumber(one.expiresAt)
}
const references = (): Record<string, Reference> => {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
		if (!value || typeof value !== 'object' || Array.isArray(value)) {
			return {}
		}
		return Object.fromEntries(Object.entries(value).filter(([, item]) => isReference(item)))
	} catch {
		return {}
	}
}

export const journeyRunReference = (leg: Leg, nowMs: number): Reference | null => {
	const cached = references()[keyFor(leg)]
	return cached && cached.expiresAt > nowMs ? cached : null
}

export const rememberJourneyRunReference = (leg: Leg, id: string, hasCoachSequence: boolean, nowMs: number): void => {
	const expiresAt = Date.parse(leg.arrival) + 24 * 60 * 60_000
	if (!isValidId(id) || !Number.isFinite(expiresAt) || expiresAt <= nowMs) {
		return
	}
	try {
		const entries = Object.entries(references()).filter(([key, value]) => key !== keyFor(leg) && value.expiresAt > nowMs)
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...entries, [keyFor(leg), { id, hasCoachSequence, expiresAt }]].slice(-50))))
	} catch { /* A board can resolve the run again when storage is unavailable. */ }
}

export const clearJourneyRunReferences = (): void => {
	try {
		localStorage.removeItem(KEY)
	} catch { /* Best effort. */ }
}
