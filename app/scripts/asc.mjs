// A minimal authenticated client for the App Store Connect API.
//
//   node scripts/asc.mjs status                       what shipped, and to whom
//   node scripts/asc.mjs GET  /appStoreVersions/<id>
//   node scripts/asc.mjs POST /appStoreReviewDetails  body.json
//   node scripts/asc.mjs PATCH /appStoreReviewDetails/<id>  body.json
//
// Exists because the asc-mcp server cannot decode several of Apple's current
// responses - `screenshots_upload` and `app_versions_set_review_details` both
// fail on the parse AFTER the write has already been accepted, which leaves
// half-finished objects behind and makes a retry unsafe.
//
// ⛔ `asc-mcp` was UNREGISTERED on 2026-08-10 and this is now the only route in.
// It cost 502 tool names in every system reminder - 58% of the whole MCP budget,
// more than all eleven project servers combined - against three uses that
// survive here: the `status` read below, and the two TestFlight calls that
// `testflight-external.mjs` already makes over raw HTTP in CI. Re-register it
// only for something genuinely interactive and one-off, and unregister it after.
//
// Uses the same App Store Connect API key as the release workflow, so there is
// no second credential. See .claude/rules/bahnsparer-ios.md.

import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const KEY_ID = process.env.ASC_KEY_ID ?? 'T7JHZ484B6'
const ISSUER_ID = process.env.ASC_ISSUER_ID ?? '57338b48-da6c-46fc-b556-4d20f90118fe'
const KEY_PATH = process.env.ASC_KEY_PATH ?? `${process.env.HOME}/.keys/AuthKey_${KEY_ID}.p8`

const b64url = (input) =>
	Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** DER (r,s) -> the raw 64-byte pair JOSE wants. A DER signature 401s opaquely. */
const derToJose = (der) => {
	let offset = 2
	if (der[1] & 0x80) {
		offset += der[1] & 0x7f
	}
	const readInt = () => {
		if (der[offset] !== 0x02) {
			throw new Error('malformed DER signature')
		}
		const length = der[offset + 1]
		let value = der.subarray(offset + 2, offset + 2 + length)
		offset += 2 + length
		while (value.length > 32 && value[0] === 0) {
			value = value.subarray(1)
		}
		return Buffer.concat([Buffer.alloc(32 - value.length), value])
	}
	return Buffer.concat([readInt(), readInt()])
}

export const ascToken = async () => {
	const key = await readFile(KEY_PATH, 'utf8')
	const now = Math.floor(Date.now() / 1000)
	const input = `${b64url(JSON.stringify({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' }))}.` +
		b64url(JSON.stringify({ iss: ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }))
	const signer = createSign('SHA256')
	signer.update(input)
	return `${input}.${b64url(derToJose(signer.sign(key)))}`
}

export const asc = async (method, path, body) => {
	// A path may name its own API version ("/v2/appAvailabilities"); otherwise
	// v1 is assumed, which is where almost everything still lives.
	const url = /^\/v\d+\//.test(path)
		? `https://api.appstoreconnect.apple.com${path}`
		: `https://api.appstoreconnect.apple.com/v1${path}`
	// 30 s per attempt. GET, PATCH and DELETE retry on transient failures; a POST
	// creates a resource (certificate, review detail) and is sent exactly once.
	const response = await fetchWithPolicy(url, {
		method,
		headers: {
			authorization: `Bearer ${await ascToken()}`,
			'content-type': 'application/json',
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	})
	const text = await response.text()
	if (!response.ok) {
		throw new Error(`${method} ${path} -> ${response.status}\n${text}`)
	}
	return text ? JSON.parse(text) : null
}

// Only run as a CLI when invoked directly, so the two helpers above stay
// importable by the other scripts.
const APP_ID = process.env.ASC_APP_ID ?? '6798348029'

/**
 * The one question worth asking after a release: did the build reach anyone?
 *
 * `externalBuildState` is the field that matters and the one that has silently
 * been wrong - build 1013 sat at READY_FOR_BETA_SUBMISSION while 1011, the same
 * 0.10.0, was IN_BETA_TESTING. Prints the App Store version state too, because
 * that is what decides whether screenshots and "What's New" can be written at
 * all.
 */
const status = async () => {
	const builds = await asc('GET',
		`/builds?filter[app]=${APP_ID}&limit=5&include=preReleaseVersion,buildBetaDetail&sort=-uploadedDate`)
	const detail = id => builds.included?.find(i => i.type === 'buildBetaDetails' && i.id === id)
	const release = id => builds.included?.find(i => i.type === 'preReleaseVersions' && i.id === id)

	console.log('build  version   external state')
	for (const b of builds.data ?? []) {
		const version = release(b.relationships?.preReleaseVersion?.data?.id)?.attributes?.version ?? '?'
		const external = detail(b.relationships?.buildBetaDetail?.data?.id)?.attributes?.externalBuildState ?? '?'
		const flag = external === 'READY_FOR_BETA_SUBMISSION' ? '  <- never submitted' : ''
		console.log(`${String(b.attributes.version).padEnd(6)} ${version.padEnd(9)} ${external}${flag}`)
	}

	const versions = await asc('GET', `/apps/${APP_ID}/appStoreVersions?limit=3`)
	console.log('\nApp Store version records')
	for (const v of versions.data ?? []) {
		console.log(`  ${v.attributes.versionString.padEnd(9)} ${v.attributes.appStoreState}`)
	}
	const editable = (versions.data ?? []).some(v =>
		['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED']
			.includes(v.attributes.appStoreState))
	console.log(editable
		? '\nAn editable version exists - screenshots and What\'s New can be written.'
		: '\nNo editable version - Apple will refuse screenshots and What\'s New until one exists.')
}

// Only run as a CLI when invoked directly, so the two helpers above stay
// importable by the other scripts.
if (process.argv[1]?.endsWith('asc.mjs')) {
	const [method, path, bodyFile] = process.argv.slice(2)
	if (method === 'status') {
		await status()
	} else if (!method || !path) {
		console.error('usage: node scripts/asc.mjs status')
		console.error('       node scripts/asc.mjs <METHOD> <path> [bodyFile.json]')
		process.exit(1)
	} else {
		const body = bodyFile ? JSON.parse(await readFile(bodyFile, 'utf8')) : undefined
		console.log(JSON.stringify(await asc(method, path, body), null, 2))
	}
}
