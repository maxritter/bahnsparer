// Writes "What's New" onto the editable App Store version, from the same file
// Play already publishes.
//
//   node scripts/appstore-whatsnew.mjs 0.10.1
//
// WHY THIS EXISTS
//
// `docs/release-notes/<version>.md` reached Play automatically from 0.10.1 on
// (`play-release.mjs`) while Apple's copy was still typed into App Store Connect
// by hand. Two stores, one release, two chances for the text to differ - and the
// hand-typed one is the one that gets forgotten, because nothing fails when it
// is missing: Apple simply ships the previous version's note.
//
// ⛔ IT ONLY WRITES AN EDITABLE VERSION. Measured 2026-08-10: with 0.10.0 in
// WAITING_FOR_REVIEW there was no editable version at all, and Apple answers 409
// to a write. That is correct behaviour, not a failure - the note belongs to the
// version record, which does not exist until the previous one is approved or the
// submission is cancelled. So this reports and exits 0 rather than failing a
// release that is otherwise complete.

import { sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const API = 'https://api.appstoreconnect.apple.com/v1'
const APP_ID = '6798348029'

/** Apple rejects a token that outlives twenty minutes. */
const TOKEN_LIFETIME_SECONDS = 15 * 60

/** Apple's own limit on the field. */
const MAX_WHATS_NEW = 4000

/** The states in which Apple still lets the metadata be edited. */
const EDITABLE = new Set([
	'PREPARE_FOR_SUBMISSION',
	'DEVELOPER_REJECTED',
	'REJECTED',
	'METADATA_REJECTED',
	'INVALID_BINARY',
])

/**
 * An ES256 JWT for App Store Connect.
 *
 * `dsaEncoding: 'ieee-p1363'` is load-bearing - Node defaults to DER, JOSE wants
 * the raw r||s pair, and Apple's 401 says nothing about the encoding. Same
 * reasoning as testflight-external.mjs; kept duplicated rather than shared
 * because a release script that imports a helper is one more thing to break at
 * the worst moment.
 */
const token = (keyId, issuerId, privateKey) => {
	const now = Math.floor(Date.now() / 1000)
	const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' })).toString('base64url')
	const claims = Buffer.from(JSON.stringify({
		iss: issuerId, iat: now, exp: now + TOKEN_LIFETIME_SECONDS, aud: 'appstoreconnect-v1',
	})).toString('base64url')
	const signingInput = `${header}.${claims}`
	const signature = sign('sha256', Buffer.from(signingInput), { key: privateKey, dsaEncoding: 'ieee-p1363' })
	return `${signingInput}.${signature.toString('base64url')}`
}

// Only GETs and a PATCH of `whatsNew` to the note's text: 30 s per attempt, both retried.
const call = async (jwt, path, init = {}) => {
	const response = await fetchWithPolicy(`${API}${path}`, {
		...init,
		headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json', ...init.headers },
	})
	const text = await response.text()
	const body = text ? JSON.parse(text) : null
	if (!response.ok) {
		const detail = body?.errors?.map(error => `${error.code}: ${error.detail}`).join('; ')
		throw new Error(`${response.status} ${detail ?? text}`)
	}
	return body
}

const describeVersions = versions =>
	versions.map(version => `${version.attributes.versionString} (${version.attributes.appStoreState})`).join(', ')

const readNote = async (version, suffix) => {
	const raw = await readFile(new URL(`../../docs/release-notes/${version}${suffix}.md`, import.meta.url), 'utf8')
	// The `# 0.10.1` heading is for whoever reads the directory; the store
	// renders plain text and would show it as junk.
	return raw.replace(/^#[^\n]*\n/, '').trim()
}

/** The notes per locale, or null after a warning when they cannot be written. */
const readNotes = async version => {
	let germanNote
	try {
		germanNote = await readNote(version, '')
	} catch {
		console.log(`::warning::No docs/release-notes/${version}.md - App Store "What's New" left unchanged.`)
		return null
	}
	const englishNote = await readNote(version, '.en').catch(() => germanNote)
	const notes = { 'de-DE': germanNote, 'en-US': englishNote }
	const tooLong = Object.entries(notes).find(([, note]) => note.length > MAX_WHATS_NEW)
	if (tooLong) {
		const [locale, note] = tooLong
		console.log(`::error::${locale} release note is ${note.length} characters, Apple's limit is ${MAX_WHATS_NEW}.`)
		return null
	}
	return notes
}

/** The editable version record for `version`, or null after a warning. */
const editableTarget = async (jwt, version) => {
	const versions = await call(jwt, `/apps/${APP_ID}/appStoreVersions?limit=5`)
	const target = versions.data?.find(v => v.attributes?.versionString === version)
	if (!target) {
		const seen = describeVersions(versions.data ?? [])
		console.log(`::warning::No App Store version record for ${version} yet - found: ${seen || 'none'}.`)
		console.log('::warning::Create it once the current submission clears, then re-run this script.')
		return null
	}
	if (!EDITABLE.has(target.attributes.appStoreState)) {
		console.log(`::warning::Version ${version} is ${target.attributes.appStoreState} - Apple will not accept a metadata write.`)
		return null
	}
	return target
}

const noteFor = (notes, localization) => notes[localization.attributes.locale] ?? notes['de-DE']

const writeNotes = async (jwt, target, notes) => {
	const locales = await call(jwt, `/appStoreVersions/${target.id}/appStoreVersionLocalizations?limit=20`)
	let wrote = 0
	for (const locale of locales.data ?? []) {
		const note = noteFor(notes, locale)
		await call(jwt, `/appStoreVersionLocalizations/${locale.id}`, {
			method: 'PATCH',
			body: JSON.stringify({
				data: { type: 'appStoreVersionLocalizations', id: locale.id, attributes: { whatsNew: note } },
			}),
		})
		console.log(`[whatsnew] ${locale.attributes.locale}: ${note.length} characters written`)
		wrote++
	}
	return wrote
}

const main = async () => {
	const version = process.argv[2]?.trim()
	const keyId = process.env.ASC_KEY_ID?.trim()
	const issuerId = process.env.ASC_ISSUER_ID?.trim()
	const privateKey = process.env.ASC_PRIVATE_KEY?.trim()

	if (!version || !keyId || !issuerId || !privateKey) {
		console.log('::warning::What\'s New not written: missing version argument or ASC credentials.')
		return
	}

	const notes = await readNotes(version)
	if (!notes) {
		return
	}

	const jwt = token(keyId, issuerId, privateKey)
	const target = await editableTarget(jwt, version)
	if (!target) {
		return
	}
	const wrote = await writeNotes(jwt, target, notes)

	// Read it back. A 2xx on a PATCH is not evidence the field holds what we
	// sent - the same lesson the TestFlight hand-off learned the hard way.
	const check = await call(jwt, `/appStoreVersions/${target.id}/appStoreVersionLocalizations?limit=20`)
	const mismatched = (check.data ?? []).filter(localization =>
		localization.attributes.whatsNew !== noteFor(notes, localization))
	if (mismatched.length) {
		console.log(`::error::${mismatched.length} localisation(s) do not hold the note after the write.`)
		return
	}
	console.log(`[whatsnew] verified on ${wrote} localisation(s) of ${version}`)
}

await main()
