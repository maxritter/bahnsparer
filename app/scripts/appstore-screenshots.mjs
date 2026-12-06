// Replaces the App Store screenshot sets from docs/store/.
//
// WHY THIS EXISTS
//
// Apple has no "replace the screenshots" call. Each image is a three-step
// reservation: POST a slot, PUT the bytes at the URLs Apple hands back, then
// PATCH `uploaded: true` with an MD5 of the file. A set of eight across two
// locales and two device families is 32 of those, plus deletes and 4
// reorders - which is a script, not something to click or to drive one MCP call
// at a time. `/store-screenshots` produces the images; this ships them.
//
// TWO THINGS THAT LOOK OPTIONAL AND ARE NOT
//
//   1. `sourceFileChecksum` is the MD5 of the ORIGINAL file. Apple compares it
//      against what it received and silently leaves the asset in a failed
//      delivery state if it does not match - the POST and the PUTs all succeed,
//      and the screenshot simply never appears.
//   2. Screenshots come back in upload order only by accident. The explicit
//      reorder PATCH at the end is what fixes the sequence the customer sees.
//
// The version has to be editable (PREPARE_FOR_SUBMISSION, DEVELOPER_REJECTED or
// REJECTED). Against a version in review Apple answers 409 and nothing is
// changed - so a failed run leaves the listing exactly as it was.

import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { storeImageDirectory } from './store-image-sets.mjs'
import {
	ASC_APP_ID, ascErrorDetail, ascRequest, ascToken, ascUrl, describeVersions, uploadAssetChunks,
} from './appstore-asc-client.mjs'

const ISSUER_ID = '57338b48-da6c-46fc-b556-4d20f90118fe'
const KEY_ID = process.env.ASC_KEY_ID ?? 'T7JHZ484B6'
const KEY_PATH = process.env.ASC_KEY_PATH ?? join(process.env.HOME, '.keys', `AuthKey_${KEY_ID}.p8`)

/** Where each display type takes its images from, relative to the repo root. */
const SOURCES = [
	{ displayType: 'APP_IPHONE_67', preset: 'ios-6.9' },
	{ displayType: 'APP_IPAD_PRO_3GEN_129', preset: 'ipad-13' },
]

/*
 * 30 s per API attempt. GETs, DELETEs and the fixed-value PATCHes (commit,
 * reorder) retry on transient failures. The two POSTs - a set and a screenshot
 * reservation - are sent once: a repeat could leave a second, empty slot. A
 * failed run is recovered by rerunning, which clears the set first.
 */
const call = async (jwt, path, init = {}) => {
	const { response, text, body } = await ascRequest(ascUrl(path), {
		...init,
		headers: {
			authorization: `Bearer ${jwt}`,
			'content-type': 'application/json',
			...init.headers,
		},
	})
	if (!response.ok) {
		throw new Error(`${response.status} ${ascErrorDetail(body) ?? text}`)
	}
	return body
}

/** The editable version, or a thrown explanation of why there is none. */
const editableVersion = async jwt => {
	const found = await call(jwt, `/apps/${ASC_APP_ID}/appStoreVersions?filter[platform]=IOS&limit=5`)
	const editable = found.data.find(version =>
		['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED']
			.includes(version.attributes.appStoreState))
	if (!editable) {
		throw new Error(`No editable version. Found: ${describeVersions(found.data) || 'none'}`)
	}
	return editable
}

/** The set for this display type, created if the localization has none yet. */
const screenshotSet = async (jwt, localizationId, displayType) => {
	const sets = await call(jwt, `/appStoreVersionLocalizations/${localizationId}/appScreenshotSets`)
	const existing = sets.data.find(set => set.attributes.screenshotDisplayType === displayType)
	if (existing) {
		return existing.id
	}
	const created = await call(jwt, '/appScreenshotSets', {
		method: 'POST',
		body: JSON.stringify({
			data: {
				type: 'appScreenshotSets',
				attributes: { screenshotDisplayType: displayType },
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

const clearSet = async (jwt, setId) => {
	const existing = await call(jwt, `/appScreenshotSets/${setId}/appScreenshots?limit=50`)
	for (const shot of existing.data) {
		await call(jwt, `/appScreenshots/${shot.id}`, { method: 'DELETE' })
	}
	return existing.data.length
}

/** Reserve, transfer, commit. Returns the new screenshot id. */
const uploadScreenshot = async (jwt, setId, filePath, fileName) => {
	const bytes = await readFile(filePath)
	const reserved = await call(jwt, '/appScreenshots', {
		method: 'POST',
		body: JSON.stringify({
			data: {
				type: 'appScreenshots',
				attributes: { fileName, fileSize: bytes.length },
				relationships: {
					appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } },
				},
			},
		}),
	})
	const id = reserved.data.id
	await uploadAssetChunks(bytes, reserved.data.attributes.uploadOperations,
		status => `chunk upload ${status} for ${fileName}`)
	await call(jwt, `/appScreenshots/${id}`, {
		method: 'PATCH',
		body: JSON.stringify({
			data: {
				type: 'appScreenshots',
				id,
				attributes: {
					uploaded: true,
					sourceFileChecksum: createHash('md5').update(bytes).digest('hex'),
				},
			},
		}),
	})
	return id
}

const reorder = (jwt, setId, ids) =>
	call(jwt, `/appScreenshotSets/${setId}/relationships/appScreenshots`, {
		method: 'PATCH',
		body: JSON.stringify({ data: ids.map(id => ({ type: 'appScreenshots', id })) }),
	})

/** Replaces one display type's set with the numbered PNGs in `dir`, in order. */
const replaceSet = async (jwt, localizationId, displayType, dir) => {
	const files = (await readdir(dir)).filter(name => /^\d+\.png$/.test(name)).sort()
	if (files.length === 0) {
		throw new Error(`No numbered screenshots in ${dir}`)
	}

	const setId = await screenshotSet(jwt, localizationId, displayType)
	const removed = await clearSet(jwt, setId)

	const ids = []
	for (const file of files) {
		ids.push(await uploadScreenshot(jwt, setId, join(dir, file), file))
	}
	await reorder(jwt, setId, ids)
	return { removed, uploaded: ids.length }
}

const main = async () => {
	const repoRoot = resolve(import.meta.dirname, '..', '..')
	const privateKey = await readFile(KEY_PATH, 'utf8')
	const jwt = ascToken(KEY_ID, ISSUER_ID, privateKey)

	const version = await editableVersion(jwt)
	console.log(`[screenshots] version ${version.attributes.versionString} (${version.attributes.appStoreState})`)

	const localizations = await call(jwt, `/appStoreVersions/${version.id}/appStoreVersionLocalizations`)
	for (const localization of localizations.data) {
		const locale = localization.attributes.locale
		for (const source of SOURCES) {
			const dir = storeImageDirectory(repoRoot, source.preset, locale)
			const { removed, uploaded } = await replaceSet(jwt, localization.id, source.displayType, dir)
			console.log(`[screenshots] ${locale} ${source.displayType}: -${removed} +${uploaded}`)
		}
	}

	// The delivery state settles server-side; a failed asset shows up here and
	// nowhere else, so it is worth one read rather than a surprise at review.
	for (const localization of localizations.data) {
		const sets = await call(jwt,
			`/appStoreVersionLocalizations/${localization.id}/appScreenshotSets?include=appScreenshots`)
		const failed = (sets.included ?? []).filter(shot =>
			shot.attributes.assetDeliveryState?.errors?.length > 0)
		for (const shot of failed) {
			console.log(`[screenshots] FAILED ${localization.attributes.locale} ${shot.attributes.fileName}: `
				+ JSON.stringify(shot.attributes.assetDeliveryState.errors))
		}
	}
}

try {
	await main()
} catch (error) {
	console.error(`[screenshots] ${error.message}`)
	process.exit(1)
}
