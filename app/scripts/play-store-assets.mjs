// Replaces German and English Play Store icons, screenshots and feature graphics atomically.
//
//   GOOGLE_SERVICE_ACCOUNT_PATH=~/.keys/play-store-service-account.json \
//     node scripts/play-store-assets.mjs
//
// The app-publish MCP can upload images but currently exposes neither
// images.deleteall nor edits.commit. Using those partial operations would append
// screenshots or leave an edit open, so this script owns the complete
// delete/upload/validate/commit/read-back transaction.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { storeImagePaths } from './store-image-sets.mjs'
import { API, UPLOAD, accessToken, call, credentials } from './play-api.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const LANGUAGES = ['de-DE', 'en-US']

// Each locale supplies its own real app UI. Shared identity art stays shared.
const setsFor = language => ({
	icon: [join(REPO, 'site', 'public', 'icon-512.png')],
	phoneScreenshots: storeImagePaths(REPO, 'android-phone', language),
	sevenInchScreenshots: storeImagePaths(REPO, 'android-tablet', language),
	tenInchScreenshots: storeImagePaths(REPO, 'android-tablet', language),
	featureGraphic: [join(REPO, 'brand', 'generated', 'play-feature-graphic-2.png')],
})

const imageUrl = (editId, language, imageType, upload = false) =>
	`${upload ? UPLOAD : API}/edits/${editId}/listings/${language}/${imageType}` +
	(upload ? '?uploadType=media' : '')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

const uploadImage = async (token, editId, language, imageType, path) => {
	const bytes = await readFile(path)
	const result = await call(token, imageUrl(editId, language, imageType, true), {
		method: 'POST',
		body: bytes,
		contentType: 'image/png',
	})
	const image = result.image ?? result
	const expected = sha256(bytes)
	if (image.sha256?.toLowerCase() !== expected) {
		throw new Error(`${path} uploaded with SHA-256 ${image.sha256}, expected ${expected}`)
	}
	console.log(`uploaded ${language} ${imageType}: ${path.replace(`${REPO}/`, '')}`)
	return expected
}

const listHashes = async (token, editId, language, imageType) => {
	const result = await call(token, imageUrl(editId, language, imageType))
	return (result.images ?? []).map(image => image.sha256?.toLowerCase())
}

const assertHashes = (actual, expected, label) => {
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(`${label} read-back mismatch: ${JSON.stringify(actual)}`)
	}
}

const discard = async (token, editId) => {
	await call(token, `${API}/edits/${editId}`, { method: 'DELETE' })
	console.log(`edit ${editId} discarded`)
}

const main = async () => {
	const token = await accessToken(await credentials())
	const expected = {}
	for (const language of LANGUAGES) {
		expected[language] = {}
		for (const [imageType, paths] of Object.entries(setsFor(language))) {
			expected[language][imageType] = await Promise.all(paths.map(async path => sha256(await readFile(path))))
		}
	}
	const { id: editId } = await call(token, `${API}/edits`, { method: 'POST' })
	console.log(`edit ${editId} open`)

	let committed = false
	try {
		const driftedSets = []
		for (const language of LANGUAGES) {
			for (const imageType of Object.keys(setsFor(language))) {
				const current = await listHashes(token, editId, language, imageType)
				if (JSON.stringify(current) !== JSON.stringify(expected[language][imageType])) {
					driftedSets.push({ language, imageType })
				}
			}
		}
		if (driftedSets.length === 0) {
			console.log('Play Store images already match the repository - no upload needed')
			await discard(token, editId)
			return
		}

		for (const { language, imageType } of driftedSets) {
			await call(token, imageUrl(editId, language, imageType), { method: 'DELETE' })
			for (const [index, path] of setsFor(language)[imageType].entries()) {
				const uploaded = await uploadImage(token, editId, language, imageType, path)
				if (uploaded !== expected[language][imageType][index]) throw new Error(`${path} changed while uploading`)
			}
			assertHashes(
				await listHashes(token, editId, language, imageType),
				expected[language][imageType],
				`${language} ${imageType}`,
			)
		}
		await call(token, `${API}/edits/${editId}:validate`, { method: 'POST' })
		await call(token, `${API}/edits/${editId}:commit`, { method: 'POST' })
		committed = true
		console.log('Play Store images committed')

		const { id: readbackId } = await call(token, `${API}/edits`, { method: 'POST' })
		try {
			for (const language of LANGUAGES) {
				for (const imageType of Object.keys(setsFor(language))) {
					assertHashes(
						await listHashes(token, readbackId, language, imageType),
						expected[language][imageType],
						`committed ${language} ${imageType}`,
					)
				}
			}
			console.log('Play Store image read-back passed')
		} finally {
			await discard(token, readbackId)
		}
	} catch (error) {
		if (!committed) await discard(token, editId).catch(() => {})
		throw error
	}
}

await main()
