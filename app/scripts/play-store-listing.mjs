// Syncs every supported Play Store listing from docs/play-store-listing.md.
// Text and the persistent YouTube preview URL share one atomic edit.

import { readStoreListingField } from './store-listing-source.mjs'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { API, accessToken, call, credentials } from './play-api.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const DOC = join(REPO, 'docs', 'play-store-listing.md')
const CHECK_ONLY = process.argv.includes('--check')
const VALIDATE_ONLY = process.argv.includes('--validate')
const LOCALES = [
	{ language: 'de-DE', heading: '## de-DE' },
	{ language: 'en-US', heading: '## en-US' },
]
const LIMITS = { title: 30, shortDescription: 80, fullDescription: 4000 }
const FIELDS = [...Object.keys(LIMITS), 'video']

/** Read the first fenced field value inside one locale section. */
const fieldFromDoc = (doc, localeHeading, field) => {
	const value = readStoreListingField(doc, localeHeading, field)
	if (value === null) {
		throw new Error(`No fenced ${field} value in ${localeHeading}`)
	}
	return value
}

if (VALIDATE_ONLY && !existsSync(DOC)) {
	console.log('docs/play-store-listing.md is not present in this checkout; skipping Play Store listing validation')
	process.exit(0)
}
const doc = await readFile(DOC, 'utf8')
const wanted = new Map(LOCALES.map(({ language, heading }) => {
	const listing = Object.fromEntries(FIELDS.map(field => [field, fieldFromDoc(doc, heading, field)]))
	for (const [field, limit] of Object.entries(LIMITS)) {
		if (listing[field].length > limit) {
			throw new Error(`${language} ${field} is ${listing[field].length} characters; Play allows ${limit}`)
		}
	}
	if (!/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]+$/.test(listing.video)) {
		throw new Error(`${language} video must be one canonical YouTube watch URL without extra parameters`)
	}
	return [language, { language, ...listing }]
}))

if (VALIDATE_ONLY) {
	console.log('Play listing source is complete and within limits for de-DE and en-US')
	process.exit(0)
}

const token = await accessToken(await credentials())
const openEdit = async () => (await call(token, `${API}/edits`, { method: 'POST' })).id
const discard = async editId => call(token, `${API}/edits/${editId}`, { method: 'DELETE' })
const listingMap = response => new Map((response.listings ?? []).map(listing => [listing.language, listing]))

const editId = await openEdit()
try {
	const live = listingMap(await call(token, `${API}/edits/${editId}/listings`))
	const drift = []
	for (const [language, target] of wanted) {
		const current = live.get(language) ?? {}
		const fields = FIELDS.filter(field => (current[field] ?? '') !== target[field])
		if (fields.length === 0) {
			continue
		}
		drift.push(`${language}: ${fields.join(', ')}`)
		if (!CHECK_ONLY) {
			await call(token, `${API}/edits/${editId}/listings/${language}`, {
				method: 'PUT',
				contentType: 'application/json',
				body: JSON.stringify(target),
			})
		}
	}
	if (drift.length === 0) {
		console.log('Play listings already match docs/play-store-listing.md')
		await discard(editId)
	} else if (CHECK_ONLY) {
		console.log(`Play listing drift: ${drift.join('; ')}`)
		await discard(editId)
		process.exitCode = 2
	} else {
		console.log(`updating ${drift.join('; ')}`)
		await call(token, `${API}/edits/${editId}:validate`, { method: 'POST' })
		await call(token, `${API}/edits/${editId}:commit`, { method: 'POST' })
		console.log('Play listings committed')
	}
} catch (error) {
	await discard(editId).catch(() => {})
	throw error
}

if (!CHECK_ONLY) {
	const readbackEdit = await openEdit()
	try {
		const served = listingMap(await call(token, `${API}/edits/${readbackEdit}/listings`))
		for (const [language, target] of wanted) {
			const current = served.get(language) ?? {}
			const mismatched = FIELDS.filter(field => (current[field] ?? '') !== target[field])
			if (mismatched.length > 0) {
				throw new Error(`${language} read-back mismatch: ${mismatched.join(', ')}`)
			}
		}
		console.log('Play listing read-back passed for de-DE and en-US')
	} finally {
		await discard(readbackEdit).catch(() => {})
	}
}
