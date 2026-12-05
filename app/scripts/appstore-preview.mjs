// Removes App Previews from every editable App Store localization by default.
// Uploading a preview requires the explicit --with-app-preview opt-in.

import { createHash, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const API = 'https://api.appstoreconnect.apple.com/v1'
const APP_ID = process.env.ASC_APP_ID ?? '6798348029'
const VERSION = process.argv[2]?.trim()
/*
 * Apple rejected 1.14.0 (2026-09-02, guideline 2.3.4) because the preview
 * showed the app inside a device frame. Until a frameless cut exists, this
 * script fails safe by removing previews unless --with-app-preview is given.
 */
const WITH_APP_PREVIEW = process.argv.includes('--with-app-preview')
const REMOVE_REQUESTED = process.argv.includes('--remove')
if (WITH_APP_PREVIEW && REMOVE_REQUESTED) {
	throw new Error('choose either --remove or --with-app-preview')
}
const REMOVE = !WITH_APP_PREVIEW
const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const SOURCE = join(REPO, 'video', 'out', 'store', 'appstore-preview-886x1920.mp4')
const PREVIEW_TYPE = 'IPHONE_67'
const LOCALES = new Set(['de-DE', 'en-US'])
const EDITABLE = new Set([
	'PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED',
	'METADATA_REJECTED', 'INVALID_BINARY',
])

const keyId = process.env.ASC_KEY_ID?.trim()
const issuerId = process.env.ASC_ISSUER_ID?.trim()
const keyPath = process.env.ASC_KEY_PATH?.trim()
if (!VERSION || !keyId || !issuerId || !keyPath) {
	throw new Error('usage: appstore-preview.mjs <version> [--remove | --with-app-preview] with ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH')
}

const privateKey = await readFile(keyPath, 'utf8')
const video = REMOVE ? Buffer.alloc(0) : await readFile(SOURCE)
const checksum = createHash('md5').update(video).digest('hex')
const b64url = value => Buffer.from(value).toString('base64url')
const token = () => {
	const now = Math.floor(Date.now() / 1000)
	const input = `${b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))}.` +
		b64url(JSON.stringify({ iss: issuerId, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }))
	const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
	return `${input}.${signature.toString('base64url')}`
}

/*
 * 30 s per API attempt. GETs, DELETEs and the fixed-value PATCHes (commit,
 * set order) retry on transient failures. The POSTs - a preview set and a
 * preview reservation - are sent once; rerunning replaces what is there.
 */
const call = async (path, init = {}) => {
	const response = await fetchWithPolicy(path.startsWith('http') ? path : `${API}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token()}`,
			...(init.body ? { 'content-type': 'application/json' } : {}),
			...(init.headers ?? {}),
		},
	})
	const text = await response.text()
	const body = text ? JSON.parse(text) : null
	if (!response.ok) {
		const detail = body?.errors?.map(error => `${error.code}: ${error.detail}`).join('; ')
		throw new Error(`${init.method ?? 'GET'} ${path} -> ${response.status} ${detail ?? text}`)
	}
	return body
}

const previewSet = async localizationId => {
	const sets = await call(`/appStoreVersionLocalizations/${localizationId}/appPreviewSets`)
	const existing = sets.data.find(set => set.attributes.previewType === PREVIEW_TYPE)
	if (existing) return existing.id
	const created = await call('/appPreviewSets', {
		method: 'POST',
		body: JSON.stringify({
			data: {
				type: 'appPreviewSets',
				attributes: { previewType: PREVIEW_TYPE },
				relationships: {
					appStoreVersionLocalization: {
						data: { type: 'appStoreVersionLocalizations', id: localizationId },
					},
				},
			},
		}),
	})
	return created.data.id
}

/** Removes every preview of every set on the localization, then the sets. */
const removePreviews = async localizationId => {
	const sets = await call(`/appStoreVersionLocalizations/${localizationId}/appPreviewSets`)
	let removed = 0
	for (const set of sets.data) {
		const previews = await call(`/appPreviewSets/${set.id}/appPreviews?limit=10`)
		for (const preview of previews.data) {
			await call(`/appPreviews/${preview.id}`, { method: 'DELETE' })
			removed += 1
		}
		await call(`/appPreviewSets/${set.id}`, { method: 'DELETE' })
	}
	return { sets: sets.data.length, previews: removed }
}

const uploadPreview = async setId => {
	const existing = await call(`/appPreviewSets/${setId}/appPreviews?limit=10`)
	if (existing.data.length === 1 && existing.data[0].attributes.sourceFileChecksum === checksum) {
		console.log(`[preview] ${PREVIEW_TYPE} already matches ${checksum}`)
		return existing.data[0].id
	}
	for (const preview of existing.data) {
		await call(`/appPreviews/${preview.id}`, { method: 'DELETE' })
	}
	const reserved = await call('/appPreviews', {
		method: 'POST',
		body: JSON.stringify({
			data: {
				type: 'appPreviews',
				attributes: { fileName: 'bahnsparer-app-preview.mp4', fileSize: video.length },
				relationships: { appPreviewSet: { data: { type: 'appPreviewSets', id: setId } } },
			},
		}),
	})
	const id = reserved.data.id
	for (const operation of reserved.data.attributes.uploadOperations) {
		const chunk = video.subarray(operation.offset, operation.offset + operation.length)
		const headers = Object.fromEntries(
			(operation.requestHeaders ?? []).map(header => [header.name, header.value]),
		)
		// Sized to the chunk (two-minute floor). A PUT of the same bytes to the
		// same presigned URL is safe to repeat; any other method is sent once.
		const response = await fetchWithPolicy(operation.url, { method: operation.method, headers, body: chunk })
		if (!response.ok) throw new Error(`App Preview chunk upload failed with ${response.status}`)
	}
	await call(`/appPreviews/${id}`, {
		method: 'PATCH',
		body: JSON.stringify({
			data: {
				type: 'appPreviews', id,
				attributes: { uploaded: true, sourceFileChecksum: checksum },
			},
		}),
	})
	await call(`/appPreviewSets/${setId}/relationships/appPreviews`, {
		method: 'PATCH',
		body: JSON.stringify({ data: [{ type: 'appPreviews', id }] }),
	})
	return id
}

const versions = await call(`/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10`)
const version = versions.data.find(candidate => candidate.attributes.versionString === VERSION)
if (!version || !EDITABLE.has(version.attributes.appStoreState)) {
	const observed = versions.data.map(candidate =>
		`${candidate.attributes.versionString} (${candidate.attributes.appStoreState})`).join(', ')
	console.log(`[preview] ${VERSION} is not editable; found ${observed || 'no versions'}`)
	process.exitCode = 2
} else {
	const localizations = await call(`/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=20`)
	const localized = localizations.data.filter(item => LOCALES.has(item.attributes.locale))
	const foundLocales = new Set(localized.map(item => item.attributes.locale))
	for (const locale of LOCALES) {
		if (!foundLocales.has(locale)) throw new Error(`${VERSION} has no ${locale} App Store localization`)
	}
	for (const localization of localized) {
		if (REMOVE) {
			const { sets, previews } = await removePreviews(localization.id)
			console.log(`[preview] ${localization.attributes.locale}: removed ${previews} preview(s) in ${sets} set(s)`)
			continue
		}
		const setId = await previewSet(localization.id)
		const id = await uploadPreview(setId)
		/*
		 * Apple computes `sourceFileChecksum` while it ingests the asset, so a
		 * single read straight after the upload loses a race it cannot win -
		 * measured 2026-09-01, where the upload had in fact landed
		 * (assetDeliveryState COMPLETE) and the release still failed here.
		 */
		let attributes = null
		for (let attempt = 0; attempt < 30; attempt += 1) {
			attributes = (await call(`/appPreviews/${id}`)).data.attributes
			const failures = [
				...(attributes.assetDeliveryState?.errors ?? []),
				...(attributes.videoDeliveryState?.errors ?? []),
			]
			if (failures.length > 0) {
				throw new Error(`${localization.attributes.locale} App Preview delivery failed`)
			}
			if (attributes.sourceFileChecksum === checksum) break
			await new Promise(resolve => setTimeout(resolve, 4000))
		}
		if (attributes?.sourceFileChecksum !== checksum) {
			throw new Error(`${localization.attributes.locale} App Preview checksum did not read back`)
		}
		console.log(`[preview] ${localization.attributes.locale} ${PREVIEW_TYPE}: accepted ${checksum}`)
	}
}
