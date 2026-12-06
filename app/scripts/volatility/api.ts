// Transport for the experiment: curl, not node fetch.
//
// DB answers 403 {"code":"OPS_BLOCKED"} to clients it fingerprints as scripting
// runtimes, on the FIRST request - node's undici is blocked, curl is not
// (bahnsparer-db-api.md). Everything here therefore shells out to curl, and
// asynchronously, so an in-flight request never blocks the event loop and Ctrl-C
// stays instant.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { decode, is2xx } from './parse.ts'
import type { Bucket, ProfileSpec } from './types.ts'

const execFileAsync = promisify(execFile)

const LOCATIONS_URL = 'https://int.bahn.de/web/api/reiseloesung/orte'
const BESTPRICE_URL = 'https://int.bahn.de/web/api/angebote/tagesbestpreis'

const curl = async (args: string[]): Promise<string> => {
	const { stdout } = await execFileAsync('curl', ['-s', '--compressed', '-m', '40', ...args],
		{ encoding: 'utf8', maxBuffer: 32e6 })
	return stdout
}

/** Body plus HTTP status, split on the final newline `-w` appends. */
const curlWithStatus = async (args: string[]): Promise<{ status: string; body: string }> => {
	const raw = await curl(['-w', '\n%{http_code}', ...args])
	const nl = raw.lastIndexOf('\n')
	return { status: raw.slice(nl + 1).trim(), body: raw.slice(0, nl) }
}

/**
 * Resolve a station name to its stable id. The locations endpoint returns an id
 * with a volatile `@p=<ts>@i=<id>@` suffix; it must be stripped before use in a
 * fare request, exactly as bahn.de does.
 */
export const resolveStation = async (name: string): Promise<string> => {
	const body = await curl([`${LOCATIONS_URL}?suchbegriff=${encodeURIComponent(name)}&typ=ALL&limit=1`])
	const hits = JSON.parse(body) as { id?: string }[]
	const id = hits?.[0]?.id
	if (typeof id !== 'string') {
		throw new Error(`no station found for ${JSON.stringify(name)}`)
	}
	return id.split('@p=')[0] + '@'
}

/** The fare request body. Field names are the measured-working ones. */
export const fareRequestBody = (fromId: string, toId: string, day: string, profile: ProfileSpec): string => {
	const body: Record<string, unknown> = {
		abfahrtsHalt: fromId, anfrageZeitpunkt: `${day}T00:00:00`, ankunftsHalt: toId,
		ankunftSuche: 'ABFAHRT', klasse: 'KLASSE_2',
		produktgattungen: profile.products,
		reisende: [{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 }],
		schnelleVerbindungen: true, autonomeReservierungOnly: false, bikeCarriage: false,
		reservierungsKontingenteVorhanden: false, nurDeutschlandTicketVerbindungen: false,
		deutschlandTicketVorhanden: false,
	}
	// `maxUmstiege` is the working spelling (`maximaleUmstiege` is silently
	// ignored). Omitted when null, so an unconstrained profile stays unconstrained.
	if (profile.maxTransfers !== null) {
		body.maxUmstiege = profile.maxTransfers
	}
	return JSON.stringify(body)
}

export interface FetchResult {
	/** HTTP status, or `parse` / `curl:<code>` for a failure before one. */
	status: string
	/** Decoded buckets, or null on any failure. */
	buckets: Bucket[] | null
}

/** Price one journey under one profile. Never throws. */
export const fetchDay = async (fromId: string, toId: string, day: string, profile: ProfileSpec): Promise<FetchResult> => {
	let status: string
	let body: string
	try {
		({ status, body } = await curlWithStatus([BESTPRICE_URL,
			'-H', 'Content-Type: application/json',
			'--data-binary', fareRequestBody(fromId, toId, day, profile)]))
	} catch (e) {
		return { status: `curl:${(e as { code?: string }).code ?? 'err'}`, buckets: null }
	}
	if (!is2xx(status)) {
		return { status, buckets: null }
	}
	const { buckets } = decode(body)
	// A 2xx whose body will not parse (a block page slipped through) is an error,
	// not an empty day.
	if (buckets === null) {
		return { status: 'parse', buckets: null }
	}
	return { status, buckets }
}
