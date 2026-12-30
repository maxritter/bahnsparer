// CD names its own stations, and DB does not always use the same name.
//
// Measured 2026-09-02: CD's station search finds "Praha hl.n.", "Brno hl.n."
// and every German, Austrian and Polish station under exactly the name DB
// returns - but it knows no German exonym, so a traveller who types "Prag"
// gets a DB station CD cannot be asked about. This asset is that difference:
// the DB station id paired with the name CD itself uses, for the Czech network.
// Everything else needs no entry, because both sides already agree.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { wait } from './http.mjs'
import { comparableName } from './db-crosswalk.mjs'
import { jsString } from './render.mjs'

const DB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
	'(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const APP = resolve(import.meta.dirname, '..', '..')
const CD_API = 'https://ipws.cdis.cz/IP.svc/SearchGlobalListItemInfoExt'
const CD_BASE = {
	iLang: 1,
	sAppID: '{A6AB5B3E-8A7E-4E84-9DC8-801561CE886F}',
	sUserDesc: '294|34|MCP-Client|^|mcp-cd-server|en|US|440|1080|2154|1.0.0',
}
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'
const STATION_LIST = 100003

const cdSearch = async mask => {
	const response = await fetch(CD_API, {
		method: 'POST',
		headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'okhttp/4.9.3' },
		body: JSON.stringify({ ...CD_BASE, sMask: mask, iMaxCount: 50 }),
	})
	if (!response.ok) {
		throw new Error(`CD ${mask} -> HTTP ${response.status}`)
	}
	const items = (await response.json()).d
	return Array.isArray(items) ? items : []
}

/**
 * The characters worth searching one level deeper under a capped answer.
 *
 * Blindly queueing all 26 letters under every capped prefix is why this sweep
 * never finished: CD caps at 50 rows whatever `iMaxCount` says (measured
 * 2026-09-08: 200 and above answer with 10), and a broad mask like "a" spends
 * all fifty on towns without returning a single station - so its 26 children
 * each spawned 26 more and the queue grew faster than it drained.
 *
 * CD answers alphabetically, so the characters it actually reached are the ones
 * that exist, and everything after the last of them is simply unseen. Both go
 * back into the sweep; the gaps in between do not.
 *
 * The comparison has to fold diacritics, because CD's own search does: the mask
 * "c" answers with "Cernovice" spelled "Černovice". Comparing those exactly
 * left every Czech prefix looking unmatched, the observed set empty and the
 * whole alphabet queued underneath - which is the same explosion again, only
 * slower to notice.
 */
const foldDiacritics = value => value
	.toLowerCase()
	.normalize('NFD')
	.replaceAll(/[\u0300-\u036f]/g, '')

const deeperCharacters = (mask, items) => {
	const seen = new Set()
	for (const item of items) {
		const name = foldDiacritics(String(item.oItem?.sName ?? ''))
		if (name.length > mask.length && name.startsWith(mask)) {
			seen.add(name[mask.length])
		}
	}
	const last = [...seen].sort().at(-1) ?? ''
	return new Set([...seen, ...ALPHABET.split('').filter(letter => letter > last)])
}

/** Every Czech station CD sells from, by sweeping its own search. */
const czechStations = async ({ onProgress } = {}) => {
	const found = new Map()
	const queue = ALPHABET.split('')
	while (queue.length > 0) {
		const mask = queue.shift()
		let items
		try {
			items = await cdSearch(mask)
		} catch {
			await wait(2000)
			queue.push(mask)
			continue
		}
		const stations = items.filter(item => item.oItem?.iListID === STATION_LIST && item.sRegion)
		for (const station of stations) {
			found.set(station.oItem.sName, station.sRegion)
		}
		// A capped answer hides the rest of that prefix, so go one character deeper.
		if (items.length >= 50) {
			for (const next of deeperCharacters(mask, items)) {
				queue.push(mask + next)
			}
		}
		onProgress?.(found.size, queue.length)
		await wait(120)
	}
	return [...found.keys()].sort()
}

const dbStation = async name => {
	const query = encodeURIComponent(name)
	const response = await fetch(
		`https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=${query}&typ=ALL&limit=4`,
		{ headers: { Accept: 'application/json', 'User-Agent': DB_UA } },
	)
	if (!response.ok) {
		return null
	}
	const results = await response.json()
	if (!Array.isArray(results)) {
		return null
	}
	const wanted = comparableName(name)
	const matches = results.filter(one => typeof one.extId === 'string' &&
		/^54\d{5}$/.test(one.extId) && comparableName(String(one.name)) === wanted)
	return matches.length === 1 ? matches[0].extId : null
}

export const refreshCd = async ({ log = () => {} } = {}) => {
	const names = await czechStations({
		onProgress: (found, pending) => log(`CD sweep: ${found} stations, ${pending} prefixes left`),
	})
	log(`CD sweep finished: ${names.length} Czech stations`)
	const rows = []
	const dropped = []
	for (const [index, name] of names.entries()) {
		let extId = null
		try {
			extId = await dbStation(name)
		} catch {
			extId = null
		}
		if (extId) {
			rows.push({ extId, name })
		} else {
			dropped.push(name)
		}
		if (index % 50 === 0) {
			log(`CD crosswalk: ${index}/${names.length}, kept ${rows.length}`)
		}
	}
	// A half-finished sweep must not replace a good asset: every DB lookup that
	// fails counts as an unmatched station, so a block partway through would
	// otherwise publish a truncated map and still exit successfully.
	const existing = readFileSync(resolve(APP, 'src/lib/operator-cd-stations.generated.ts'), 'utf8')
	const previous = (existing.match(/^\t'/gm) ?? []).length
	if (rows.length < previous) {
		throw new Error(`CD asset would shrink from ${previous} to ${rows.length} stations`)
	}
	if (dropped.length > rows.length) {
		throw new Error(`CD crosswalk resolved only ${rows.length} of ${names.length} stations`)
	}
	const output = `// GENERATED by scripts/fetch-operator-stations.mjs - do not edit by hand.\n` +
		`// Source: ${CD_API} (SearchGlobalListItemInfoExt), ` +
		`${new Date().toISOString().slice(0, 10)}\n` +
		`//\n` +
		`// The name \\u010cD uses for a Czech station, keyed by the DB station id, so a\n` +
		`// traveller who typed "Prag Hbf" still reaches "Praha hl.n.". Stations both\n` +
		`// sides name the same way need no entry.\n\n` +
		`export const CD_CZECH_STATION_NAMES: Readonly<Record<string, string>> = {\n` +
		rows.map(row => `\t'${row.extId}': ${jsString(row.name)},`).join('\n') +
		`\n}\n`
	writeFileSync(resolve(APP, 'src/lib/operator-cd-stations.generated.ts'), output)
	writeFileSync(
		resolve(APP, 'scripts/stations/cd-unmatched.json'),
		`${JSON.stringify({ generatedAt: new Date().toISOString(), unmatched: dropped }, null, '\t')}\n`,
	)
	return { kept: rows.length, dropped: dropped.length }
}
