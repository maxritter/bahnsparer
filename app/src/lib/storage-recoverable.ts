// Loading and saving one user-authored store with its backup and recovery
// copies, so a faulty migration or a damaged write never loses the only copy.

import { readRaw, writeRaw } from './storage-raw.js'

/**
 * Two independent safety copies for every user-authored store.
 *
 * `.backup` follows the last value this build decoded successfully. `.recovery`
 * keeps the value that existed before the current storage code first touched
 * it, so a faulty migration cannot erase the only old-shape copy on its first
 * launch. Both live in the same platform store as the primary value; they are
 * recovery data, not a second source of live state.
 */
export const STORAGE_BACKUP_SUFFIX = '.backup'
export const STORAGE_RECOVERY_SUFFIX = '.recovery'

export type StoredShape = 'array' | 'object'

const shaped = (value: unknown, shape: StoredShape): boolean =>
	(shape === 'array'
		? Array.isArray(value)
		: typeof value === 'object' && value !== null && !Array.isArray(value))

const decodeRaw = <T>(raw: string, shape: StoredShape, decode: (value: unknown) => T): T => {
	const parsed = JSON.parse(raw) as unknown
	if (!shaped(parsed, shape)) {
		throw new Error(`stored ${shape} has the wrong shape`)
	}
	return decode(parsed)
}

const copyIfChanged = async (key: string, raw: string): Promise<void> => {
	if (await readRaw(key) !== raw) {
		await writeRaw(key, raw)
	}
}

/**
 * Preserve the pre-migration bytes before calling any current-shape decoder.
 *
 * JSON syntax and the outer container are the only safe checks here: applying
 * today's migration before taking this copy would make the copy depend on the
 * very code it is meant to survive.
 */
const seedRecovery = async (key: string, raw: string | null, shape: StoredShape): Promise<void> => {
	if (raw === null || await readRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`) !== null) {
		return
	}
	try {
		const parsed = JSON.parse(raw) as unknown
		if (shaped(parsed, shape)) {
			await writeRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`, raw)
		}
	} catch {
		// A malformed primary must never replace a recovery copy.
	}
}

export type StorageLoadStatus = 'empty' | 'ok' | 'recovered' | 'unreadable'

export interface StorageLoad<T> {
	value: T
	status: StorageLoadStatus
}

type CandidateSource = 'primary' | 'backup' | 'recovery'

interface Candidate {
	source: CandidateSource
	raw: string
}

/**
 * Keep the safety copies in step with what was just decoded.
 *
 * Maintenance writes are best-effort. A full or unavailable store must not
 * make data that was already decoded successfully disappear from this load.
 */
const refreshCopies = async (key: string, candidate: Candidate, label: string): Promise<void> => {
	try {
		if (candidate.source === 'primary') {
			await copyIfChanged(`${key}${STORAGE_BACKUP_SUFFIX}`, candidate.raw)
		} else {
			// Repair the primary so the next launch does not need recovery again.
			await writeRaw(key, candidate.raw)
		}
	} catch (error) {
		console.warn(`[storage] could not refresh ${label} recovery copies`, error)
	}
}

const readCandidates = async (key: string, primary: string | null): Promise<Candidate[]> => {
	const all: Array<{ source: CandidateSource, raw: string | null }> = [
		{ source: 'primary', raw: primary },
		{ source: 'backup', raw: await readRaw(`${key}${STORAGE_BACKUP_SUFFIX}`) },
		{ source: 'recovery', raw: await readRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`) },
	]
	return all.flatMap(({ source, raw }) => raw === null ? [] : [{ source, raw }])
}

export const loadRecoverable = async <T>({
	key, shape, decode, fallback, label,
}: {
	key: string
	shape: StoredShape
	decode: (value: unknown) => T
	fallback: () => T
	label: string
}): Promise<StorageLoad<T>> => {
	const primary = await readRaw(key)
	await seedRecovery(key, primary, shape)
	let lastError: unknown = null
	for (const candidate of await readCandidates(key, primary)) {
		let value: T
		try {
			value = decodeRaw(candidate.raw, shape, decode)
		} catch (error) {
			lastError = error
			continue
		}
		await refreshCopies(key, candidate, label)
		if (candidate.source !== 'primary') {
			console.warn(`[storage] restored ${label} from ${candidate.source}`)
		}
		return {
			value,
			status: candidate.source === 'primary' ? 'ok' : 'recovered',
		}
	}
	if (lastError !== null) {
		console.warn(`[storage] could not recover ${label}`, lastError)
	}
	return { value: fallback(), status: lastError === null ? 'empty' : 'unreadable' }
}

export const saveRecoverable = async <T>({
	key, value, shape, decode, resetRecovery,
}: {
	key: string
	value: T
	shape: StoredShape
	decode: (value: unknown) => unknown
	resetRecovery: boolean
}): Promise<void> => {
	const previous = await readRaw(key)
	await seedRecovery(key, previous, shape)
	if (previous !== null) {
		try {
			decodeRaw(previous, shape, decode)
			await copyIfChanged(`${key}${STORAGE_BACKUP_SUFFIX}`, previous)
		} catch {
			// Keep the last readable backup; never promote malformed primary data.
		}
	}

	const next = JSON.stringify(value)
	await writeRaw(key, next)
	if (resetRecovery) {
		// An explicitly emptied list is a deletion, not migration damage. Keeping
		// older copies would resurrect data the traveller deliberately removed.
		await writeRaw(`${key}${STORAGE_BACKUP_SUFFIX}`, next)
		await writeRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`, next)
	}
}
