// Hands a freshly uploaded build to the external testers.
//
// WHY THIS EXISTS
//
// `altool --upload-app` puts a build on TestFlight and stops there. Two things
// then have to happen before anyone outside the team can install it, and Apple
// does NEITHER on its own:
//
//   1. automatic tester notification has to be enabled on the build
//   2. the build has to be added to the external beta group
//   3. the build has to be submitted for Beta App Review
//
// Apple's own TestFlight page says builds "are automatically sent for review
// once they're added to a group". Measured on this app 2026-08-07: adding build
// 1010 to `Beta (Website)` left it at READY_FOR_BETA_SUBMISSION, and only the
// explicit submission moved it to WAITING_FOR_BETA_REVIEW. So both calls are
// made here.
//
// The internal group is untouched: it carries `hasAccessToAllBuilds`, so its
// members already have every build the moment processing finishes, without a
// review. The external group does not, which is exactly why 0.9.0 would
// otherwise have uploaded and reached nobody.
//
// FAILING DOES NOT ROLL BACK THE RELEASE
//
// By the time this runs the IPA is already on TestFlight and public packaging
// proceeds in parallel. This isolated job may fail and be retried against the
// same build without blocking the public tag, but credential and read-back
// failures still return non-zero so a green check never hides missing testers.
//
// ⛔ NOT FATAL IS NOT THE SAME AS NOT REPORTED, and that distinction was missing
// until 2026-08-10. Build 1013 sat at READY_FOR_BETA_SUBMISSION while 1011 - the
// same 0.10.0 - was IN_BETA_TESTING, so external testers were a build behind and
// nothing anywhere said so: the run was green and every message this script
// prints was a plain `console.log`, invisible unless somebody opened the job log.
//
// So every give-up path now emits a `::error::`/`::warning::` workflow
// annotation, which surfaces on the run page without failing it, and the two
// distribution calls are VERIFIED afterwards by re-reading
// `externalBuildState` rather than assumed from a 2xx.

import { sign } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const API = 'https://api.appstoreconnect.apple.com/v1'

/** Apple rejects a token that outlives twenty minutes. */
const TOKEN_LIFETIME_SECONDS = 15 * 60

/** Processing a 12 MB IPA has taken two to four minutes on this app. */
const POLL_ATTEMPTS = 24
const POLL_INTERVAL_MS = 10_000

const base64url = value =>
	Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')

/**
 * An ES256 JWT for App Store Connect.
 *
 * `dsaEncoding: 'ieee-p1363'` is the load-bearing option: Node's default is DER,
 * and JOSE wants the raw r||s pair. With DER the token is well-formed, Apple
 * rejects it as 401, and the error says nothing about the encoding.
 */
const token = (keyId, issuerId, privateKey) => {
	const now = Math.floor(Date.now() / 1000)
	const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
	const claims = base64url(JSON.stringify({
		iss: issuerId,
		iat: now,
		exp: now + TOKEN_LIFETIME_SECONDS,
		aud: 'appstoreconnect-v1',
	}))
	const signingInput = `${header}.${claims}`
	const signature = sign('sha256', Buffer.from(signingInput), {
		key: privateKey,
		dsaEncoding: 'ieee-p1363',
	})
	return `${signingInput}.${signature.toString('base64url')}`
}

/*
 * 30 s per attempt. GETs and the auto-notify PATCH (a fixed `true`) retry on
 * transient failures. The group assignment and the review submission are
 * POSTs and are sent once: a rerun re-reads group membership and
 * externalBuildState first, so it can never submit the same build twice.
 */
const call = async (jwt, path, init = {}) => {
	const response = await fetchWithPolicy(`${API}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${jwt}`,
			'content-type': 'application/json',
			...(init.headers ?? {}),
		},
	})
	const text = await response.text()
	const body = text ? JSON.parse(text) : null
	if (!response.ok) {
		const detail = body?.errors?.map(error => `${error.code}: ${error.detail}`).join('; ')
		throw new Error(`${response.status} ${detail ?? text}`)
	}
	return body
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * The build Apple has finished processing, or null.
 *
 * Matched on the build NUMBER rather than by taking the newest: a re-run
 * uploads a different number, and picking the newest would hand whatever
 * happened to land last to the testers.
 */
const findProcessedBuild = async (jwt, appId, buildNumber) => {
	for (let attempt = 1; attempt <= POLL_ATTEMPTS; attempt++) {
		const query = `filter[app]=${appId}&filter[version]=${encodeURIComponent(buildNumber)}&limit=1`
		const found = await call(jwt, `/builds?${query}`)
		const build = found.data?.[0]
		if (build && build.attributes?.processingState === 'VALID') return build
		const state = build?.attributes?.processingState ?? 'not visible yet'
		console.log(`[testflight] build ${buildNumber}: ${state} (${attempt}/${POLL_ATTEMPTS})`)
		if (build?.attributes?.processingState === 'FAILED' || build?.attributes?.processingState === 'INVALID') {
			throw new Error(`Apple reports the build as ${build.attributes.processingState}.`)
		}
		if (attempt < POLL_ATTEMPTS) await sleep(POLL_INTERVAL_MS)
	}
	return null
}

/**
 * What Apple says about the build AFTER both calls, not what we asked for.
 *
 * `READY_FOR_BETA_SUBMISSION` here means the submission did not take, whatever
 * the POST returned - the exact state build 1013 was left in. Anything else
 * (`WAITING_FOR_BETA_REVIEW`, `IN_BETA_REVIEW`, `IN_BETA_TESTING`) means the
 * hand-off landed and Apple's own clock takes over.
 */
const externalState = async (jwt, buildId) => {
	const detail = await call(jwt, `/builds/${buildId}/buildBetaDetail`)
	return detail?.data?.attributes?.externalBuildState ?? 'unknown'
}

/** Whether Apple still needs an explicit Beta App Review submission. */
export const shouldSubmitForBetaReview = state =>
	state === 'READY_FOR_BETA_SUBMISSION'

export const isHandedOff = state => new Set([
	'WAITING_FOR_BETA_REVIEW',
	'IN_BETA_REVIEW',
	'BETA_REVIEW_APPROVED',
	'READY_FOR_BETA_TESTING',
	'IN_BETA_TESTING',
]).has(state)

const hasBetaGroup = async (jwt, buildId, groupId) => {
	const builds = await call(jwt, `/betaGroups/${groupId}/builds?limit=200`)
	return (builds?.data ?? []).some(build => build.id === buildId)
}

/**
 * Makes Apple's "Automatically notify testers" checkbox true for this build.
 * Apple then alerts external testers as soon as Beta App Review releases it;
 * without this, an approved build still waits for a manual Notify Testers click.
 */
export const enableAutomaticNotifications = async (jwt, buildId, request = call) => {
	const detail = await request(jwt, `/builds/${buildId}/buildBetaDetail`)
	const detailId = detail?.data?.id
	if (!detailId) throw new Error(`Build ${buildId} has no beta detail.`)

	await request(jwt, `/buildBetaDetails/${detailId}`, {
		method: 'PATCH',
		body: JSON.stringify({
			data: {
				type: 'buildBetaDetails',
				id: detailId,
				attributes: { autoNotifyEnabled: true },
			},
		}),
	})
}

const main = async () => {
	const keyId = process.env.ASC_KEY_ID?.trim()
	const issuerId = process.env.ASC_ISSUER_ID?.trim()
	const privateKey = process.env.ASC_PRIVATE_KEY?.trim()
	const appId = process.env.ASC_APP_ID?.trim()
	const groupId = process.env.ASC_BETA_GROUP_ID?.trim()
	const buildNumber = process.env.BUILD_NUMBER?.trim()

	if (!keyId || !issuerId || !privateKey || !appId || !groupId || !buildNumber) {
		throw new Error('Missing ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_APP_ID, ASC_BETA_GROUP_ID or BUILD_NUMBER.')
	}

	const jwt = token(keyId, issuerId, privateKey)

	const build = await findProcessedBuild(jwt, appId, buildNumber)
	if (!build) {
		throw new Error(`Build ${buildNumber} was still processing after ${POLL_ATTEMPTS} checks.`)
	}

	await enableAutomaticNotifications(jwt, build.id)
	console.log(`[testflight] build ${buildNumber} will notify testers automatically when Apple releases it`)

	if (await hasBetaGroup(jwt, build.id, groupId)) {
		console.log(`[testflight] build ${buildNumber} already belongs to group ${groupId}`)
	} else {
		await call(jwt, `/betaGroups/${groupId}/relationships/builds`, {
			method: 'POST',
			body: JSON.stringify({ data: [{ type: 'builds', id: build.id }] }),
		})
		console.log(`[testflight] build ${buildNumber} added to group ${groupId}`)
	}

	// Adding to the group is NOT a submission - see the header. Without this the
	// build sits at READY_FOR_BETA_SUBMISSION and external testers never see it.
	const before = await externalState(jwt, build.id)
	if (shouldSubmitForBetaReview(before)) {
		await call(jwt, '/betaAppReviewSubmissions', {
			method: 'POST',
			body: JSON.stringify({
				data: { type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: build.id } } } },
			}),
		})
		console.log(`[testflight] build ${buildNumber} submitted for beta review`)
	} else if (isHandedOff(before)) {
		console.log(`[testflight] build ${buildNumber} already has external state ${before}`)
	} else {
		throw new Error(`Build ${buildNumber} has unexpected external state ${before}.`)
	}

	// Both POSTs returned 2xx. That is not evidence the build moved - read the
	// state back and say so either way, because a green run that quietly left
	// the testers a build behind is the failure this whole step exists to stop.
	const state = await externalState(jwt, build.id)
	if (!isHandedOff(state)) {
		throw new Error(`Build ${buildNumber} is ${state} after the hand-off.`)
	}
	console.log(`[testflight] build ${buildNumber} externalBuildState is ${state} - the hand-off landed`)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	main().catch(error => {
		console.log(`::error::TestFlight external hand-off failed: ${error.message}. The build IS uploaded - enable Automatically notify testers, add it to the group and submit it in App Store Connect.`)
		process.exitCode = 1
	})
}
