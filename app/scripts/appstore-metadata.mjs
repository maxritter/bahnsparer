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
import { ASC_API, ASC_APP_ID, ascRequest, ascToken } from './appstore-asc-client.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const DOC = join(REPO, 'docs', 'app-store-listing.md')
const APP_ID = process.env.ASC_APP_ID ?? ASC_APP_ID
const CHECK_ONLY = process.argv.includes('--check')

const EDITABLE_VERSION_STATES = new Set([
	'PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'METADATA_REJECTED', 'REJECTED', 'INVALID_BINARY',
])
const LOCALES = { 'de-DE': '## de-DE', 'en-US': '## en-US' }
const APP_INFO_FIELDS = { name: 30, subtitle: 30 }
const VERSION_FIELDS = { promotionalText: 170, description: 4000, keywords: 100 }
const UTF8_BYTE_LIMIT_FIELDS = new Set(['keywords'])
// promotionalText is the one field Apple lets you edit without a new
// version, so a review lock does not hold it back.
const UNLOCKED_VERSION_FIELD = 'promotionalText'

/** The first fenced block after the field's `###` heading inside each locale section. */
export const wantedFromDoc = doc => {
	const wanted = {}
	for (const [locale, heading] of Object.entries(LOCALES)) {
		wanted[locale] = {}
		for (const [field, limit] of Object.entries({ ...APP_INFO_FIELDS, ...VERSION_FIELDS })) {
			const value = readStoreListingField(doc, heading, field)
			if (value === null) {
				throw new Error(`No fenced ${field} value in ${locale}`)
			}
			const isByteLimit = UTF8_BYTE_LIMIT_FIELDS.has(field)
			const measured = isByteLimit ? Buffer.byteLength(value, 'utf8') : value.length
			if (measured > limit) {
				const unit = isByteLimit ? 'UTF-8 bytes' : 'chars'
				throw new Error(`${locale} ${field} is ${measured} ${unit}; limit ${limit}`)
			}
			wanted[locale][field] = value
		}
	}
	return wanted
}

const readPrivateKey = async () => {
	const fromEnv = process.env.ASC_PRIVATE_KEY?.trim()
	if (fromEnv !== undefined || !process.env.ASC_KEY_PATH) {
		return fromEnv
	}
	return (await readFile(process.env.ASC_KEY_PATH, 'utf8')).trim()
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

const main = async () => {
	const keyId = process.env.ASC_KEY_ID?.trim()
	const issuerId = process.env.ASC_ISSUER_ID?.trim()
	const privateKey = await readPrivateKey()
	if (!keyId || !issuerId || !privateKey) {
		throw new Error('Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY or ASC_KEY_PATH.')
	}

	// Only GETs and PATCHes to fixed field values: 30 s per attempt, both retried.
	const call = async (method, path, body) => {
		const { response, text } = await ascRequest(`${ASC_API}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${ascToken(keyId, issuerId, privateKey)}`,
				...(body && { 'content-type': 'application/json' }),
			},
			...(body && { body: JSON.stringify(body) }),
		})
		if (!response.ok) {
			throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 400)}`)
		}
		return text ? JSON.parse(text) : {}
	}

	const wanted = wantedFromDoc(await readFile(DOC, 'utf8'))

	let dirty = false
	let locked = false
	const report = ({ scope, locale, field, live, target, writable }) => {
		if ((live ?? '') === target) {
			return false
		}
		dirty = true
		console.log(`${writable ? 'update' : 'LOCKED drift'} ${scope} ${locale} ${field}` +
			` (${(live ?? '').length} -> ${target.length} chars)`)
		return true
	}

	/**
	 * Reports each drifted field of the given localizations and PATCHes it when
	 * the record is editable; drift behind a lock marks the run as locked.
	 */
	const syncLocalizations = async ({ scope, localizations, fields, editable, type, unlockedField }) => {
		for (const localization of localizations) {
			const locale = localization.attributes.locale
			const fieldsFor = wanted[locale] ? fields : []
			for (const field of fieldsFor) {
				const target = wanted[locale][field]
				const writable = (editable || field === unlockedField) && !CHECK_ONLY
				const drifted = target !== undefined &&
					report({ scope, locale, field, live: localization.attributes[field], target, writable })
				if (drifted && writable) {
					await call('PATCH', `/${type}/${localization.id}`, {
						data: { type, id: localization.id, attributes: { [field]: target } },
					})
				} else if (drifted) {
					locked = locked || !editable
				}
			}
		}
	}

	// --- app info: name and subtitle -------------------------------------------
	const appInfos = await call('GET', `/apps/${APP_ID}/appInfos?fields[appInfos]=state`)
	const editableInfo = appInfos.data.find(info => info.attributes.state === 'PREPARE_FOR_SUBMISSION')
	const anyInfo = editableInfo ?? appInfos.data[0]
	const infoLocales = await call('GET', `/appInfos/${anyInfo.id}/appInfoLocalizations`)
	await syncLocalizations({
		scope: 'appInfo',
		localizations: infoLocales.data,
		fields: Object.keys(APP_INFO_FIELDS),
		editable: Boolean(editableInfo),
		type: 'appInfoLocalizations',
		unlockedField: null,
	})

	// --- version: promotionalText, description, keywords ------------------------
	const versions = await call('GET',
		`/apps/${APP_ID}/appStoreVersions?limit=5&fields[appStoreVersions]=appStoreState,versionString`)
	const newest = versions.data[0]
	const editableVersion = versions.data.find(v => EDITABLE_VERSION_STATES.has(v.attributes.appStoreState))
	const target = editableVersion ?? newest
	console.log(`version ${target.attributes.versionString} (${target.attributes.appStoreState})`)
	const versionLocales = await call('GET', `/appStoreVersions/${target.id}/appStoreVersionLocalizations`)
	await syncLocalizations({
		scope: 'version',
		localizations: versionLocales.data,
		fields: Object.keys(VERSION_FIELDS),
		editable: Boolean(editableVersion),
		type: 'appStoreVersionLocalizations',
		unlockedField: UNLOCKED_VERSION_FIELD,
	})

	// Read back: a 2xx PATCH is not proof the fields hold the doc's text.
	const readBack = async () => {
		const checkLocales = await call('GET', `/appStoreVersions/${target.id}/appStoreVersionLocalizations`)
		for (const localization of checkLocales.data) {
			const locale = localization.attributes.locale
			const fields = wanted[locale] ? Object.keys(VERSION_FIELDS) : []
			for (const field of fields) {
				const value = wanted[locale][field]
				const wasWritable = Boolean(editableVersion) || field === UNLOCKED_VERSION_FIELD
				if (wasWritable && value !== undefined && (localization.attributes[field] ?? '') !== value) {
					throw new Error(`read-back mismatch: ${locale} ${field}`)
				}
			}
		}
		console.log('App Store metadata synced and read back')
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
		await readBack()
	}
}

if (isMain) {
	await main()
}
