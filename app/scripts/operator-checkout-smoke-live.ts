// Live plumbing shared by the operator checkout smoke and the discovery
// benchmark: DB station hydration, the curl transport and the small CLI and
// file helpers both scripts use.

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { createDbApi } from '../src/lib/db-api.js'
import { createRequestPool } from '../src/lib/throttle.js'
import type { Station } from '../src/lib/types.js'

export { curlTransport } from './operator-checkout-smoke-curl.js'

/** The value after `name` on the command line, or null. */
export const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

/** One line of at most 240 characters, safe for logs and artifacts. */
export const cleanError = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replaceAll(/[\r\n\t]+/g, ' ').slice(0, 240)

/** Writes through a sibling temporary file so a reader never sees half a file. */
export const writeAtomic = async (path: string, source: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true })
	const temporary = `${path}.tmp`
	await writeFile(temporary, source, 'utf8')
	await rename(temporary, path)
}

/**
 * Resolves a configured station to DB's own record for the same id, one paced
 * lookup per station. A name that does not yield exactly that id is refused.
 */
export const createStationHydrator = (db: ReturnType<typeof createDbApi>): (configured: Station) => Promise<Station> => {
	const dbPool = createRequestPool({ concurrency: 1, spacingMs: 500, retries: 2 })
	const hydrated = new Map<string, Station>()
	return async configured => {
		const extId = configured.extId || configured.id
		const cached = hydrated.get(extId)
		if (cached) {
			return cached
		}
		const matches = await dbPool.run(() => db.locations(configured.name, { limit: 12 }))
		const exact = matches.filter(candidate => candidate.extId === extId)
		const [station] = exact
		if (exact.length !== 1 || !station) {
			throw new Error(`DB station identity is ambiguous: ${configured.name}`)
		}
		hydrated.set(extId, station)
		return station
	}
}
