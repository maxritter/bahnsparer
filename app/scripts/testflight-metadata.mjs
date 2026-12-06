// Keeps the app-level TestFlight description and each build's "What to Test"
// current without uploading a new binary.

import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

const API = 'https://api.appstoreconnect.apple.com/v1'
const DEFAULT_APP_ID = '6798348029'
const DEFAULT_KEY_ID = 'T7JHZ484B6'
const DEFAULT_ISSUER_ID = '57338b48-da6c-46fc-b556-4d20f90118fe'
const LOCALE = 'de-DE'
const MAX_TEXT_LENGTH = 4000

// Apple mails each build's What to Test to every tester, and that mail is the
// only channel reaching the public-link testers whose addresses TestFlight
// hides. Until the external group is retired, every build's notes therefore
// open with the store hint (decided 2026-09-05, see docs/app-store-listing.md).
const STORE_HINT = [
	'Bahnsparer gibt es regulär im App Store. Diese TestFlight-Version läuft aus;',
	'die Store-Version ersetzt sie und behält deine gespeicherten Daten:',
	'https://apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029',
].join(' ')

/** The build's What to Test text, opening with the App Store hint. */
export const withStoreHint = note => `${STORE_HINT}\n\n${note}`
const FEEDBACK_EMAIL = 'mail@maxritter.net'
const MARKETING_URL = 'https://bahnsparer.de'
const PRIVACY_POLICY_URL = 'https://bahnsparer.de/datenschutz'
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const base64url = value => Buffer.from(value).toString('base64url')

const token = (keyId, issuerId, privateKey) => {
	const now = Math.floor(Date.now() / 1000)
	const input = [
		base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' })),
		base64url(JSON.stringify({ iss: issuerId, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })),
	].join('.')
	const signature = createSign('SHA256').update(input).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' })
	return `${input}.${signature.toString('base64url')}`
}

/*
 * 30 s per attempt. GETs and the PATCHes (fixed description and What to Test
 * text) retry on transient failures. Creating a missing localization is a POST
 * and is sent once; a rerun finds it by locale and patches instead.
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
		throw new Error(`${init.method ?? 'GET'} ${path} -> ${response.status} ${detail ?? text}`)
	}
	return body
}

export const releaseNoteText = raw => raw.replace(/^#[^\n]*\n/, '').trim()

const changed = (attributes, expected) =>
	Object.entries(expected).some(([key, value]) => attributes?.[key] !== value)

export const reconcileTestFlightMetadata = async ({
	appId,
	buildNumber,
	description,
	whatsNew,
	request,
}) => {
	const appAttributes = {
		description,
		feedbackEmail: FEEDBACK_EMAIL,
		marketingUrl: MARKETING_URL,
		privacyPolicyUrl: PRIVACY_POLICY_URL,
	}
	const appLocalizations = await request(`/betaAppLocalizations?filter[app]=${appId}&limit=200`)
	let appLocalization = appLocalizations.data?.find(item => item.attributes?.locale === LOCALE)
	if (appLocalization) {
		if (changed(appLocalization.attributes, appAttributes)) {
			await request(`/betaAppLocalizations/${appLocalization.id}`, {
				method: 'PATCH',
				body: JSON.stringify({
					data: { type: 'betaAppLocalizations', id: appLocalization.id, attributes: appAttributes },
				}),
			})
			console.log(`[testflight-metadata] ${LOCALE} beta app description updated`)
		} else {
			console.log(`[testflight-metadata] ${LOCALE} beta app description already current`)
		}
	} else {
		const created = await request('/betaAppLocalizations', {
			method: 'POST',
			body: JSON.stringify({
				data: {
					type: 'betaAppLocalizations',
					attributes: { locale: LOCALE, ...appAttributes },
					relationships: { app: { data: { type: 'apps', id: appId } } },
				},
			}),
		})
		appLocalization = created.data
		console.log(`[testflight-metadata] ${LOCALE} beta app description created`)
	}

	const builds = await request(`/builds?filter[app]=${appId}&filter[version]=${buildNumber}&limit=1`)
	const build = builds.data?.[0]
	if (!build) {
		throw new Error(`Build ${buildNumber} does not exist.`)
	}
	const buildLocalizations = await request(`/builds/${build.id}/betaBuildLocalizations?limit=200`)
	let buildLocalization = buildLocalizations.data?.find(item => item.attributes?.locale === LOCALE)
	if (buildLocalization) {
		if (buildLocalization.attributes?.whatsNew !== whatsNew) {
			await request(`/betaBuildLocalizations/${buildLocalization.id}`, {
				method: 'PATCH',
				body: JSON.stringify({
					data: {
						type: 'betaBuildLocalizations',
						id: buildLocalization.id,
						attributes: { whatsNew },
					},
				}),
			})
			console.log(`[testflight-metadata] build ${buildNumber} What to Test updated`)
		} else {
			console.log(`[testflight-metadata] build ${buildNumber} What to Test already current`)
		}
	} else {
		const created = await request('/betaBuildLocalizations', {
			method: 'POST',
			body: JSON.stringify({
				data: {
					type: 'betaBuildLocalizations',
					attributes: { locale: LOCALE, whatsNew },
					relationships: { build: { data: { type: 'builds', id: build.id } } },
				},
			}),
		})
		buildLocalization = created.data
		console.log(`[testflight-metadata] build ${buildNumber} What to Test created`)
	}

	const [appCheck, buildCheck] = await Promise.all([
		request(`/betaAppLocalizations/${appLocalization.id}`),
		request(`/betaBuildLocalizations/${buildLocalization.id}`),
	])
	if (changed(appCheck.data?.attributes, appAttributes)) {
		throw new Error('TestFlight beta app metadata read-back mismatch.')
	}
	if (buildCheck.data?.attributes?.whatsNew !== whatsNew) {
		throw new Error(`TestFlight build ${buildNumber} What to Test read-back mismatch.`)
	}
	console.log(`[testflight-metadata] verified ${LOCALE} app copy and build ${buildNumber}`)
}

const main = async () => {
	const version = process.argv[2]?.trim()
	const buildNumber = process.argv[3]?.trim()
	if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || !/^[1-9]\d*$/.test(buildNumber ?? '')) {
		throw new Error('usage: testflight-metadata.mjs <version> <build-number>')
	}
	const description = (await readFile(join(REPO, 'docs', 'store', 'testflight-beta-description-de.txt'), 'utf8')).trim()
	let note
	try {
		note = (await readFile(join(REPO, 'docs', 'store', 'testflight-what-to-test', `${version}.txt`), 'utf8')).trim()
	} catch (error) {
		if (error.code !== 'ENOENT') {
			throw error
		}
		note = releaseNoteText(await readFile(
			join(REPO, 'docs', 'release-notes', `${version}.md`),
			'utf8',
		))
	}
	note = withStoreHint(note)
	for (const [name, value] of [['beta description', description], ['What to Test', note]]) {
		if (!value || value.length > MAX_TEXT_LENGTH) {
			throw new Error(`${name} must contain 1-${MAX_TEXT_LENGTH} characters; found ${value.length}.`)
		}
	}

	const keyId = process.env.ASC_KEY_ID?.trim() || DEFAULT_KEY_ID
	const issuerId = process.env.ASC_ISSUER_ID?.trim() || DEFAULT_ISSUER_ID
	const appId = process.env.ASC_APP_ID?.trim() || DEFAULT_APP_ID
	const keyPath = process.env.ASC_KEY_PATH?.trim() || `${process.env.HOME}/.keys/AuthKey_${keyId}.p8`
	const privateKey = process.env.ASC_PRIVATE_KEY?.trim() || await readFile(keyPath, 'utf8')
	const jwt = token(keyId, issuerId, privateKey)
	await reconcileTestFlightMetadata({
		appId,
		buildNumber,
		description,
		whatsNew: note,
		request: (path, init) => call(jwt, path, init),
	})
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	main().catch(error => {
		console.log(`::error::TestFlight tester metadata failed: ${error.message}`)
		process.exitCode = 1
	})
}
