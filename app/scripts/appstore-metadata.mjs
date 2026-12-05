// Syncs App Store metadata from docs/app-store-listing.md - the doc's fenced
// blocks are the single source of truth for name, subtitle, promotionalText,
// description and keywords in both locales.
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_PRIVATE_KEY=... \
//     node scripts/appstore-metadata.mjs [--check]
//
// App-info fields (name, subtitle) write to the PREPARE_FOR_SUBMISSION app
// info; version fields write to the newest editable App Store version. A
// version waiting for or in review is a lock, not a failure: drift is listed,
// nothing is written, and the exit code says so (2) so a release can surface
// it. --check never writes and reports drift only.

import { readStoreListingField } from './store-listing-source.mjs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const DOC = join(REPO, 'docs', 'app-store-listing.md')
const APP_ID = process.env.ASC_APP_ID ?? '6798348029'
const CHECK_ONLY = process.argv.includes('--check')

const EDITABLE_VERSION_STATES = new Set([
	'PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'METADATA_REJECTED', 'REJECTED', 'INVALID_BINARY',
])
const LOCALES = { 'de-DE': '## de-DE', 'en-US': '## en-US' }
const APP_INFO_FIELDS = { name: 30, subtitle: 30 }
const VERSION_FIELDS = { promotionalText: 170, description: 4000, keywords: 100 }

const keyId = process.env.ASC_KEY_ID?.trim()
const issuerId = process.env.ASC_ISSUER_ID?.trim()
const privateKey = process.env.ASC_PRIVATE_KEY?.trim() ??
	(process.env.ASC_KEY_PATH ? (await readFile(process.env.ASC_KEY_PATH, 'utf8')).trim() : undefined)
if (!keyId || !issuerId || !privateKey) {
	throw new Error('Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY or ASC_KEY_PATH.')
}

const { createPrivateKey, createSign } = await import('node:crypto')
const b64url = value => Buffer.from(value).toString('base64url')
const token = () => {
	const now = Math.floor(Date.now() / 1000)
	const input = `${b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))}.` +
		b64url(JSON.stringify({ iss: issuerId, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }))
	const signature = createSign('SHA256')
		.update(input)
		.sign({ key: createPrivateKey(privateKey), dsaEncoding: 'ieee-p1363' })
	return `${input}.${b64url(signature)}`
}

// Only GETs and PATCHes to fixed field values: 30 s per attempt, both retried.
const call = async (method, path, body) => {
	const response = await fetchWithPolicy(`https://api.appstoreconnect.apple.com/v1${path}`, {
		method,
		headers: {
			authorization: `Bearer ${token()}`,
			...(body ? { 'content-type': 'application/json' } : {}),
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	})
	const text = await response.text()
	if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 400)}`)
	return text ? JSON.parse(text) : {}
}

/** The first fenced block after the field's `###` heading inside the locale section. */
const fieldFromDoc = readStoreListingField

const doc = await readFile(DOC, 'utf8')
const wanted = {}
for (const [locale, heading] of Object.entries(LOCALES)) {
	wanted[locale] = {}
	for (const [field, limit] of Object.entries({ ...APP_INFO_FIELDS, ...VERSION_FIELDS })) {
		const value = fieldFromDoc(doc, heading, field)
		if (value === null) throw new Error(`No fenced ${field} value in ${locale}`)
		if (value.length > limit) throw new Error(`${locale} ${field} is ${value.length} chars; limit ${limit}`)
		wanted[locale][field] = value
	}
}

let dirty = false
let locked = false
const report = (scope, locale, field, live, target, writable) => {
	if ((live ?? '') === target) return false
	dirty = true
	console.log(`${writable ? 'update' : 'LOCKED drift'} ${scope} ${locale} ${field}` +
		` (${(live ?? '').length} -> ${target.length} chars)`)
	return true
}

// --- app info: name and subtitle -------------------------------------------
const appInfos = await call('GET', `/apps/${APP_ID}/appInfos?fields[appInfos]=state`)
const editableInfo = appInfos.data.find(info => info.attributes.state === 'PREPARE_FOR_SUBMISSION')
const anyInfo = editableInfo ?? appInfos.data[0]
const infoLocales = await call('GET', `/appInfos/${anyInfo.id}/appInfoLocalizations`)
for (const localization of infoLocales.data) {
	const locale = localization.attributes.locale
	if (!wanted[locale]) continue
	for (const field of Object.keys(APP_INFO_FIELDS)) {
		const target = wanted[locale][field]
		if (target === undefined) continue
		const writable = Boolean(editableInfo) && !CHECK_ONLY
		if (!report('appInfo', locale, field, localization.attributes[field], target, writable)) continue
		if (!writable) { locked = locked || !editableInfo; continue }
		await call('PATCH', `/appInfoLocalizations/${localization.id}`, {
			data: { type: 'appInfoLocalizations', id: localization.id, attributes: { [field]: target } },
		})
	}
}

// --- version: promotionalText, description, keywords ------------------------
const versions = await call('GET',
	`/apps/${APP_ID}/appStoreVersions?limit=5&fields[appStoreVersions]=appStoreState,versionString`)
const newest = versions.data[0]
const editableVersion = versions.data.find(v => EDITABLE_VERSION_STATES.has(v.attributes.appStoreState))
const target = editableVersion ?? newest
console.log(`version ${target.attributes.versionString} (${target.attributes.appStoreState})`)
const versionLocales = await call('GET', `/appStoreVersions/${target.id}/appStoreVersionLocalizations`)
for (const localization of versionLocales.data) {
	const locale = localization.attributes.locale
	if (!wanted[locale]) continue
	for (const field of Object.keys(VERSION_FIELDS)) {
		const value = wanted[locale][field]
		if (value === undefined) continue
		// promotionalText is the one field Apple lets you edit without a new
		// version, so a review lock does not hold it back.
		const writable = (Boolean(editableVersion) || field === 'promotionalText') && !CHECK_ONLY
		if (!report('version', locale, field, localization.attributes[field], value, writable)) continue
		if (!writable) { locked = locked || !editableVersion; continue }
		await call('PATCH', `/appStoreVersionLocalizations/${localization.id}`, {
			data: { type: 'appStoreVersionLocalizations', id: localization.id, attributes: { [field]: value } },
		})
	}
}

if (!dirty) {
	console.log('App Store metadata already matches docs/app-store-listing.md')
} else if (locked) {
	console.log('Some drift is locked behind a non-editable app info or version; nothing risky was written.')
	process.exitCode = 2
} else if (CHECK_ONLY) {
	console.log('Drift listed; --check wrote nothing.')
	process.exitCode = 2
} else {
	// Read back: a 2xx PATCH is not proof the fields hold the doc's text.
	const checkLocales = await call('GET', `/appStoreVersions/${target.id}/appStoreVersionLocalizations`)
	for (const localization of checkLocales.data) {
		const locale = localization.attributes.locale
		if (!wanted[locale]) continue
		for (const field of Object.keys(VERSION_FIELDS)) {
			const value = wanted[locale][field]
			const wasWritable = Boolean(editableVersion) || field === 'promotionalText'
			if (wasWritable && value !== undefined && (localization.attributes[field] ?? '') !== value) {
				throw new Error(`read-back mismatch: ${locale} ${field}`)
			}
		}
	}
	console.log('App Store metadata synced and read back')
}
