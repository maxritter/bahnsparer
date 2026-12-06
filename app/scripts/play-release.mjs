// Publishes a signed AAB to a Google Play track, note included.
//
//   node scripts/play-release.mjs <aab|-> <version> <versionCode> [track]
//
// `-` in place of the AAB path promotes a bundle Play has already accepted
// under that versionCode - the first public release moved the tested alpha
// build 1055 (1.15.0) to production this way on 2026-09-05, without a rebuild.
//
// Auth is the same service account everything else uses. CI passes decoded
// GOOGLE_SERVICE_ACCOUNT_JSON; the local release uses
// GOOGLE_SERVICE_ACCOUNT_PATH so the private key never enters argv or logs.
//
// WHY THIS EXISTS AT ALL
//
// release-android.yml built and verified the AAB and then stopped, leaving it
// as an artifact for someone to drag into the Play Console. The comment there
// said Play refuses an app's FIRST upload over the API - true once, and stale
// since 0.10.0 reached alpha as `1013`, status `completed`. Every release after
// that was one manual step away from being a release nobody shipped.
//
// It is hand-written rather than `r0adkll/upload-google-play` for the same
// reason `testflight-external.mjs` is: this credential can publish the app to
// every installed phone, and the fewer third parties that hold it during a run,
// the better. The whole API surface used here is a handful of requests.
//
// TRACKS. `production` is the public listing since 2026-09-05. A production
// release also sets `alpha` (the closed test the Google Group still reaches)
// and `internal` to the same accepted bundle, so no tester lags behind the
// store. `alpha` alone still updates `internal`; `internal` updates only itself.
//
// COUNTRIES. Play validates a production release only when the track targets
// countries, and that is a Play Console setting (Production -> Countries /
// regions) the API cannot write: a release-level `countryTargeting` is
// accepted only on staged rollouts, and a track's first release may not be
// staged. The 177 countries plus rest of world were selected there once on
// 2026-09-05; every completed release since inherits the track's list.
//
// ⛔ AN EDIT IS A TRANSACTION. Nothing happens until `:commit`, which is what
// makes a failure safe - but an edit left open blocks the next one, so every
// exit path below deletes it.

import { readFile } from 'node:fs/promises'
import { createSign } from 'node:crypto'
import { fetchWithPolicy, uploadTimeoutMs } from './lib/fetch-policy.mjs'

const PACKAGE = 'de.bahnsparer.app'

/*
 * DEADLINES. JSON calls get 30 s per attempt. Play answers the AAB upload only
 * after it has processed the bundle, so that one gets the transfer time at
 * 256 KB/s (two-minute floor) plus five minutes for processing. `:commit` gets
 * two minutes: it is sent once, and a false timeout there would fail a release
 * that went through. GET, PUT and DELETE retry on transient failures; every
 * POST (edits.insert, the upload, :validate, :commit) is sent exactly once,
 * because the discard-and-rerun below is the retry for an edit.
 */
const BUNDLE_PROCESSING_MS = 5 * 60_000
const COMMIT_TIMEOUT_MS = 2 * 60_000
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`
const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE}`
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
const TRACKS_BY_TARGET = {
	production: ['production', 'alpha', 'internal'],
	alpha: ['alpha', 'internal'],
	internal: ['internal'],
}

const [aabPath, version, versionCode, track = 'production'] = process.argv.slice(2)

if (!aabPath || !version || !versionCode || !TRACKS_BY_TARGET[track]) {
	console.error('usage: play-release.mjs <aab|-> <version> <versionCode> [production|alpha|internal]')
	process.exit(1)
}

const b64url = buf => Buffer.from(buf).toString('base64url')

const credentials = async () => {
	const inline = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
	if (inline) {
		return JSON.parse(inline)
	}
	const path = process.env.GOOGLE_SERVICE_ACCOUNT_PATH
	if (path) {
		return JSON.parse(await readFile(path, 'utf8'))
	}
	throw new Error('Set GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_PATH.')
}

/** Service-account JWT, exchanged for an androidpublisher access token. */
const accessToken = async credentials => {
	const now = Math.floor(Date.now() / 1000)
	const claims = {
		iss: credentials.client_email,
		scope: SCOPE,
		aud: 'https://oauth2.googleapis.com/token',
		iat: now,
		exp: now + 3600,
	}
	const signingInput = [
		b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
		b64url(JSON.stringify(claims)),
	].join('.')

	const signature = createSign('RSA-SHA256')
		.update(signingInput)
		.sign(credentials.private_key)

	// A POST, but minting a second access token changes nothing, so it retries.
	const response = await fetchWithPolicy('https://oauth2.googleapis.com/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
			assertion: `${signingInput}.${b64url(signature)}`,
		}),
	}, { retry: 'idempotent' })
	const body = await response.json()
	if (!response.ok) {
		throw new Error(`token exchange failed: ${response.status} ${JSON.stringify(body)}`)
	}
	return body.access_token
}

const call = async (token, url, { method = 'GET', body, contentType, timeoutMs } = {}) => {
	const response = await fetchWithPolicy(url, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			...(contentType ? { 'content-type': contentType } : {}),
		},
		body,
	}, timeoutMs === undefined ? {} : { timeoutMs })
	const text = await response.text()
	if (!response.ok) {
		throw new Error(`${method} ${url.replace(/\?.*/, '')} -> ${response.status} ${text}`)
	}
	return text ? JSON.parse(text) : {}
}

// The note the store and the testers show. Absent is allowed and warned about
// rather than fatal: a build that reaches people with no note beats a build
// that does not reach them at all, and the release lane already fails earlier
// when the file is missing.
const releaseNote = async (language, suffix = '') => {
	const file = `${version}${suffix}.md`
	try {
		const text = await readFile(new URL(`../../docs/release-notes/${file}`, import.meta.url), 'utf8')
		// The file's first line is a `# 0.10.1` heading for humans reading the
		// directory; Play renders plain text and shows the heading as junk.
		const note = text.replace(/^#[^\n]*\n/, '').trim()
		if (note.length > 500) {
			throw new Error(`release note is ${note.length} characters, Play's limit is 500`)
		}
		return note
	} catch (error) {
		if (error.code !== 'ENOENT') {
			throw error
		}
		console.warn(`::warning::no docs/release-notes/${file} - ${language} release note omitted`)
		return null
	}
}

const main = async () => {
	const token = await accessToken(await credentials())
	const notes = [
		{ language: 'de-DE', text: await releaseNote('de-DE') },
		{ language: 'en-US', text: await releaseNote('en-US', '.en') },
	].filter(note => note.text !== null)
	const targetTracks = TRACKS_BY_TARGET[track]

	const { id: editId } = await call(token, `${API}/edits`, { method: 'POST' })
	console.log(`edit ${editId} open`)

	let committed = false
	try {
		const existing = await call(token, `${API}/edits/${editId}/bundles`)
		const alreadyUploaded = (existing.bundles ?? []).some(
			bundle => String(bundle.versionCode) === String(versionCode),
		)
		if (alreadyUploaded) {
			console.log(`versionCode ${versionCode} already exists - reusing the accepted bundle`)
		} else if (aabPath === '-') {
			throw new Error(`Play has no accepted bundle with versionCode ${versionCode}; pass the AAB to upload it`)
		} else {
			const aab = await readFile(aabPath)
			const bundle = await call(
				token,
				`${UPLOAD}/edits/${editId}/bundles?uploadType=media`,
				{
					method: 'POST',
					body: aab,
					contentType: 'application/octet-stream',
					timeoutMs: uploadTimeoutMs(aab.length) + BUNDLE_PROCESSING_MS,
				},
			)
			console.log(`uploaded versionCode ${bundle.versionCode} (${(aab.length / 1e6).toFixed(1)} MB)`)

			// The uploaded code is authoritative. Trusting the argument instead is
			// how a track ends up pointing at a bundle that was never uploaded.
			if (String(bundle.versionCode) !== String(versionCode)) {
				throw new Error(`Play accepted versionCode ${bundle.versionCode}, expected ${versionCode}`)
			}
		}

		for (const targetTrack of targetTracks) {
			await call(token, `${API}/edits/${editId}/tracks/${targetTrack}`, {
				method: 'PUT',
				contentType: 'application/json',
				body: JSON.stringify({
					track: targetTrack,
					releases: [{
						name: `${versionCode} (${version})`,
						versionCodes: [String(versionCode)],
						status: 'completed',
						...(notes.length > 0 ? { releaseNotes: notes } : {}),
					}],
				}),
			})
			console.log(`track ${targetTrack} set to ${versionCode} (${version})`)
		}

		await call(token, `${API}/edits/${editId}:validate`, { method: 'POST' })
		await call(token, `${API}/edits/${editId}:commit`, { method: 'POST', timeoutMs: COMMIT_TIMEOUT_MS })
		committed = true
		console.log(`committed - ${targetTracks.join(', ')} now serve ${version}`)

		const { id: readbackId } = await call(token, `${API}/edits`, { method: 'POST' })
		try {
			for (const targetTrack of targetTracks) {
				const readback = await call(token, `${API}/edits/${readbackId}/tracks/${targetTrack}`)
				const release = (readback.releases ?? []).find(item =>
					(item.versionCodes ?? []).map(String).includes(String(versionCode)))
				if (!release || release.status !== 'completed') {
					throw new Error(`committed ${targetTrack} track does not contain completed versionCode ${versionCode}`)
				}
				console.log(`read-back passed - ${targetTrack} contains completed versionCode ${versionCode}`)
			}
		} finally {
			await call(token, `${API}/edits/${readbackId}`, { method: 'DELETE' })
		}
	} catch (error) {
		// Discarding is best-effort: the upload failure is the interesting one,
		// and a stranded edit is a warning rather than a second exception.
		if (!committed) {
			await call(token, `${API}/edits/${editId}`, { method: 'DELETE' })
				.then(() => console.log(`edit ${editId} discarded, nothing published`))
				.catch(discardError => console.warn(`::warning::could not discard edit ${editId}: ${discardError.message}`))
		}
		throw error
	}
}

await main()
