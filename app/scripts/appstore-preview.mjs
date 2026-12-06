// Removes App Previews from every editable App Store localization by default.
// Uploading a preview requires the explicit --with-app-preview opt-in.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	ASC_APP_ID, ascErrorDetail, ascRequest, ascToken, ascUrl, describeVersions, uploadAssetChunks,
} from './appstore-asc-client.mjs'

const APP_ID = process.env.ASC_APP_ID ?? ASC_APP_ID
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

/*
 * 30 s per API attempt. GETs, DELETEs and the fixed-value PATCHes (commit,
 * set order) retry on transient failures. The POSTs - a preview set and a
 * preview reservation - are sent once; rerunning replaces what is there.
 */
const call = async (path, init = {}) => {
	const contentType = init.body ? { 'content-type': 'application/json' } : undefined
	const { response, text, body } = await ascRequest(ascUrl(path), {
		...init,
		headers: {
			authorization: `Bearer ${ascToken(keyId, issuerId, privateKey)}`,
			...contentType,
			...init.headers,
		},
	})
	if (!response.ok) {
		throw new Error(`${init.method ?? 'GET'} ${path} -> ${response.status} ${ascErrorDetail(body) ?? text}`)
	}
	return body
}

const previewSet = async localizationId => {
	const sets = await call(`/appStoreVersionLocalizations/${localizationId}/appPreviewSets`)
	const existing = sets.data.find(set => set.attributes.previewType === PREVIEW_TYPE)
	if (existing) {
		return existing.id
	}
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
	await uploadAssetChunks(video, reserved.data.attributes.uploadOperations,
		status => `App Preview chunk upload failed with ${status}`)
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

/*
 * Apple computes `sourceFileChecksum` while it ingests the asset, so a
 * single read straight after the upload loses a race it cannot win -
 * measured 2026-09-01, where the upload had in fact landed
 * (assetDeliveryState COMPLETE) and the release still failed here.
 */
const awaitChecksum = async (id, locale) => {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const { attributes } = (await call(`/appPreviews/${id}`)).data
		const failures = [
			...(attributes.assetDeliveryState?.errors ?? []),
			...(attributes.videoDeliveryState?.errors ?? []),
		]
		if (failures.length > 0) {
			throw new Error(`${locale} App Preview delivery failed`)
		}
		if (attributes.sourceFileChecksum === checksum) {
			return
		}
		await new Promise(resolve => setTimeout(resolve, 4000))
	}
	throw new Error(`${locale} App Preview checksum did not read back`)
}

const syncLocalization = async localization => {
	const locale = localization.attributes.locale
	if (REMOVE) {
		const { sets, previews } = await removePreviews(localization.id)
		console.log(`[preview] ${locale}: removed ${previews} preview(s) in ${sets} set(s)`)
		return
	}
	const setId = await previewSet(localization.id)
	const id = await uploadPreview(setId)
	await awaitChecksum(id, locale)
	console.log(`[preview] ${locale} ${PREVIEW_TYPE}: accepted ${checksum}`)
}

const main = async () => {
	const versions = await call(`/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10`)
	const version = versions.data.find(candidate => candidate.attributes.versionString === VERSION)
	if (!version || !EDITABLE.has(version.attributes.appStoreState)) {
		console.log(`[preview] ${VERSION} is not editable; found ${describeVersions(versions.data) || 'no versions'}`)
		process.exitCode = 2
		return
	}
	const localizations = await call(`/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=20`)
	const localized = localizations.data.filter(item => LOCALES.has(item.attributes.locale))
	const foundLocales = new Set(localized.map(item => item.attributes.locale))
	for (const locale of LOCALES) {
		if (!foundLocales.has(locale)) {
			throw new Error(`${VERSION} has no ${locale} App Store localization`)
		}
	}
	for (const localization of localized) {
		await syncLocalization(localization)
	}
}

await main()
