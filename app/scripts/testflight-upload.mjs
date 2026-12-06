// Uploads one verified IPA and reconciles a lost altool response against
// App Store Connect. A retry with the same version/build becomes a no-op.

import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { asc } from './asc.mjs'

const APP_ID = process.env.ASC_APP_ID ?? '6798348029'
const VISIBILITY_ATTEMPTS = 6
const VISIBILITY_INTERVAL_MS = 10_000

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

export const acceptedBuild = (response, marketingVersion, buildNumber) => {
	const matches = (response?.data ?? []).filter(
		build => String(build.attributes?.version) === String(buildNumber),
	)
	if (matches.length === 0) {
		return null
	}
	if (matches.length !== 1) {
		throw new Error(`App Store Connect returned ${matches.length} builds numbered ${buildNumber}.`)
	}

	const build = matches[0]
	const preReleaseVersionId = build.relationships?.preReleaseVersion?.data?.id
	const preReleaseVersion = (response?.included ?? []).find(
		item => item.type === 'preReleaseVersions' && item.id === preReleaseVersionId,
	)
	if (preReleaseVersion?.attributes?.version !== marketingVersion) {
		throw new Error(
			`Build ${buildNumber} belongs to ${preReleaseVersion?.attributes?.version ?? 'an unknown version'}, expected ${marketingVersion}.`,
		)
	}
	return build
}

const findAcceptedBuild = async (marketingVersion, buildNumber, request = asc) => {
	const response = await request(
		'GET',
		`/builds?filter[app]=${APP_ID}&filter[version]=${encodeURIComponent(buildNumber)}&include=preReleaseVersion&limit=2`,
	)
	return acceptedBuild(response, marketingVersion, buildNumber)
}

const runAltool = (ipaPath, keyId, issuerId) => new Promise(resolvePromise => {
	const child = spawn('xcrun', [
		'altool',
		'--upload-app',
		'-f',
		ipaPath,
		'-t',
		'ios',
		'--apiKey',
		keyId,
		'--apiIssuer',
		issuerId,
	], { stdio: 'inherit' })
	child.once('error', error => {
		console.error(error)
		resolvePromise(127)
	})
	child.once('exit', code => resolvePromise(code ?? 1))
})

const main = async () => {
	const [ipaPath, marketingVersion, buildNumber] = process.argv.slice(2)
	const keyId = process.env.ASC_KEY_ID?.trim()
	const issuerId = process.env.ASC_ISSUER_ID?.trim()
	if (!ipaPath || !/^\d+\.\d+\.\d+$/.test(marketingVersion ?? '') || !/^[1-9]\d*$/.test(buildNumber ?? '')) {
		throw new Error('Usage: node scripts/testflight-upload.mjs <ipa> <version> <positive-build-number>')
	}
	if (!keyId || !issuerId) {
		throw new Error('ASC_KEY_ID and ASC_ISSUER_ID are required.')
	}
	await access(ipaPath)

	if (await findAcceptedBuild(marketingVersion, buildNumber)) {
		console.log(`TestFlight already contains ${marketingVersion} (${buildNumber}); upload is a verified no-op.`)
		return
	}

	const uploadStatus = await runAltool(ipaPath, keyId, issuerId)
	if (uploadStatus === 0) {
		console.log(`App Store Connect accepted ${marketingVersion} (${buildNumber}).`)
		return
	}

	console.log(`altool exited ${uploadStatus}; checking whether Apple accepted the bytes before the response was lost.`)
	let lastReadError
	for (let attempt = 1; attempt <= VISIBILITY_ATTEMPTS; attempt += 1) {
		try {
			if (await findAcceptedBuild(marketingVersion, buildNumber)) {
				console.log(`App Store Connect contains ${marketingVersion} (${buildNumber}); treating the lost response as accepted.`)
				return
			}
			lastReadError = undefined
		} catch (error) {
			lastReadError = error
		}
		if (attempt < VISIBILITY_ATTEMPTS) {
			await sleep(VISIBILITY_INTERVAL_MS)
		}
	}

	if (lastReadError) {
		throw lastReadError
	}
	throw new Error(`altool exited ${uploadStatus} and build ${buildNumber} did not appear in App Store Connect.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch(error => {
		console.error(`::error::TestFlight upload failed: ${error.message}`)
		process.exitCode = 1
	})
}
