import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopArtifactIntegrity } from './verify-desktop-update-metadata.mjs'

const SUBMISSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const SHA512 = /^[A-Za-z0-9+/]{86}==$/
const DEFAULT_MAX_ATTEMPTS = 80
const DEFAULT_POLL_INTERVAL_MS = 15_000
const RETRYABLE_INFO_FAILURES = [
	/\b(?:request|operation|connection) timed out\b/i,
	/\btimeout\b/i,
	/\b(?:http(?: status(?: code)?)?[: ]+)(?:408|425|429|5\d\d)\b/i,
]

const executeNotarytool = args => new Promise((resolveResult, reject) => {
	const child = spawn('xcrun', ['notarytool', ...args], {
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	let stdout = ''
	let stderr = ''
	child.stdout.setEncoding('utf8')
	child.stderr.setEncoding('utf8')
	child.stdout.on('data', chunk => { stdout += chunk })
	child.stderr.on('data', chunk => { stderr += chunk })
	child.once('error', reject)
	child.once('close', code => resolveResult({
		exitCode: code ?? 1,
		stdout,
		stderr,
	}))
})

const parseResponse = (stdout, action, { statusRequired = true } = {}) => {
	let response
	try {
		response = JSON.parse(stdout)
	} catch {
		throw new Error(`notarytool ${action} returned invalid JSON`)
	}
	if (
		response === null ||
		typeof response !== 'object' ||
		typeof response.id !== 'string' ||
		!SUBMISSION_ID.test(response.id) ||
		(statusRequired && typeof response.status !== 'string') ||
		(!statusRequired && response.status !== undefined && typeof response.status !== 'string')
	) {
		throw new Error(`notarytool ${action} returned an invalid submission response`)
	}
	return { id: response.id, status: response.status ?? 'In Progress' }
}

const throwForTerminalStatus = ({ id, status }) => {
	if (status === 'Accepted' || status === 'In Progress' || status === 'Uploaded') return
	throw new Error(`Notary submission ${id} finished with status ${status}`)
}

const commandFailure = (action, result) => {
	const detail = (result.stderr || result.stdout).trim()
	return detail.length > 0
		? `notarytool ${action} failed: ${detail}`
		: `notarytool ${action} failed with exit code ${result.exitCode}`
}

const readRecoveryState = async statePath => {
	let source
	try {
		source = await readFile(statePath, 'utf8')
	} catch (error) {
		if (error && typeof error === 'object' && error.code === 'ENOENT') return null
		throw error
	}
	let state
	try {
		state = JSON.parse(source)
	} catch {
		throw new Error(`Notary recovery state is not valid JSON: ${statePath}`)
	}
	if (
		state === null ||
		typeof state !== 'object' ||
		state.schemaVersion !== 1 ||
		typeof state.submissionId !== 'string' ||
		!SUBMISSION_ID.test(state.submissionId) ||
		state.artifact === null ||
		typeof state.artifact !== 'object' ||
		typeof state.artifact.file !== 'string' ||
		typeof state.artifact.sha512 !== 'string' ||
		!SHA512.test(state.artifact.sha512) ||
		!Number.isSafeInteger(state.artifact.size) ||
		state.artifact.size <= 0
	) {
		throw new Error(`Notary recovery state has an invalid schema: ${statePath}`)
	}
	return state
}

const writeRecoveryState = async (statePath, submissionId, artifact) => {
	await mkdir(dirname(statePath), { recursive: true })
	await writeFile(statePath, JSON.stringify({
		schemaVersion: 1,
		submissionId,
		artifact,
	}, null, 2) + '\n', { mode: 0o600 })
}

const sameArtifact = (left, right) => (
	left.file === right.file &&
	left.sha512 === right.sha512 &&
	left.size === right.size
)

const retryableInfoFailure = result => {
	const detail = (result.stderr || result.stdout).trim()
	return RETRYABLE_INFO_FAILURES.some(pattern => pattern.test(detail))
}

/** Submit one DMG and resume that submission through bounded status retries. */
export const notarizeMacosArtifact = async ({
	artifact,
	statePath,
	keyPath,
	keyId,
	issuerId,
	maxAttempts = DEFAULT_MAX_ATTEMPTS,
	pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
	submitOnly = false,
	requireRecoveryState = false,
	runNotarytool = executeNotarytool,
	sleep = delay => new Promise(resolveDelay => setTimeout(resolveDelay, delay)),
	log = message => console.log(message),
}) => {
	for (const [name, value] of Object.entries({ artifact, statePath, keyPath, keyId, issuerId })) {
		if (typeof value !== 'string' || value.length === 0) throw new Error(`${name} is required`)
	}
	if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
		throw new Error(`maxAttempts must be a positive integer, got ${maxAttempts}`)
	}
	if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0) {
		throw new Error(`pollIntervalMs must be a non-negative integer, got ${pollIntervalMs}`)
	}
	if (typeof submitOnly !== 'boolean' || typeof requireRecoveryState !== 'boolean') {
		throw new Error('submitOnly and requireRecoveryState must be booleans')
	}
	const authentication = [
		'--key', keyPath,
		'--key-id', keyId,
		'--issuer', issuerId,
		'--output-format', 'json',
	]
	const artifactState = await desktopArtifactIntegrity(artifact)
	const recoveryState = await readRecoveryState(statePath)
	if (requireRecoveryState && !recoveryState) {
		throw new Error(`Notary recovery state is required before polling: ${statePath}`)
	}
	let submission
	if (recoveryState && sameArtifact(recoveryState.artifact, artifactState)) {
		submission = { id: recoveryState.submissionId, status: 'In Progress' }
		log(`Resuming notary submission ${submission.id} for the unchanged ${artifactState.file}.`)
	} else {
		if (recoveryState) {
			throw new Error(
				`Notary recovery state for submission ${recoveryState.submissionId} does not match the exact ${artifactState.file} bytes`,
			)
		}
		const submitResult = await runNotarytool([
			'submit', artifact, ...authentication, '--no-progress',
		])
		if (submitResult.exitCode !== 0) throw new Error(commandFailure('submit', submitResult))
		submission = parseResponse(submitResult.stdout, 'submit', { statusRequired: false })
		try {
			await writeRecoveryState(statePath, submission.id, artifactState)
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error)
			throw new Error(`Notary submission ${submission.id} state could not be persisted: ${detail}`)
		}
	}
	throwForTerminalStatus(submission)
	log(`Notary submission ${submission.id} has status ${submission.status}.`)
	if (submitOnly || submission.status === 'Accepted') return submission

	let lastStatusFailure = ''
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		let infoResult
		try {
			infoResult = await runNotarytool(['info', submission.id, ...authentication])
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error)
			throw new Error(`Notary submission ${submission.id} status command could not start: ${detail}`)
		}
		if (infoResult.exitCode !== 0) {
			if (!retryableInfoFailure(infoResult)) {
				throw new Error(
					`Notary submission ${submission.id} status check failed permanently: ${commandFailure('info', infoResult)}`,
				)
			}
			lastStatusFailure = commandFailure('info', infoResult)
			log(`Notary status check ${attempt}/${maxAttempts} failed for ${submission.id}; retrying the same submission.`)
		} else {
			let status
			try {
				status = parseResponse(infoResult.stdout, 'info')
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error)
				throw new Error(`Notary submission ${submission.id} status response was invalid: ${detail}`)
			}
			if (status.id !== submission.id) {
				throw new Error(`notarytool info returned submission ${status.id}, expected ${submission.id}`)
			}
			throwForTerminalStatus(status)
			log(`Notary submission ${status.id} has status ${status.status} (${attempt}/${maxAttempts}).`)
			if (status.status === 'Accepted') return status
			lastStatusFailure = `status remained ${status.status}`
		}
		if (attempt < maxAttempts) await sleep(pollIntervalMs)
	}
	const detail = lastStatusFailure.length > 0 ? ` Last result: ${lastStatusFailure}.` : ''
	throw new Error(
		`Notary submission ${submission.id} did not reach Accepted after ${maxAttempts} status checks.${detail}`,
	)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [artifact, ...flags] = process.argv.slice(2)
	const supportedFlags = new Set(['--submit-only', '--resume-only'])
	const unsupported = flags.filter(flag => !supportedFlags.has(flag))
	const submitOnly = flags.includes('--submit-only')
	const requireRecoveryState = flags.includes('--resume-only')
	const statePath = process.env.NOTARY_STATE_PATH
	const keyPath = process.env.ASC_KEY_PATH
	const keyId = process.env.ASC_KEY_ID
	const issuerId = process.env.ASC_ISSUER_ID
	if (
		!artifact || !statePath || !keyPath || !keyId || !issuerId ||
		unsupported.length > 0 || (submitOnly && requireRecoveryState)
	) {
		console.error('usage: NOTARY_STATE_PATH=... ASC_KEY_PATH=... ASC_KEY_ID=... ASC_ISSUER_ID=... node scripts/notarize-macos-artifact.mjs <dmg> [--submit-only|--resume-only]')
		process.exit(2)
	}
	try {
		await notarizeMacosArtifact({
			artifact,
			statePath,
			keyPath,
			keyId,
			issuerId,
			submitOnly,
			requireRecoveryState,
		})
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
