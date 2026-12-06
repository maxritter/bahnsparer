import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopArtifactIntegrity } from './verify-desktop-update-metadata.mjs'
import {
	parseResponse, readRecoveryState, sameArtifact, writeRecoveryState,
} from './notarize-macos-artifact-state.mjs'
// xcrun ships with macOS at this fixed path; Xcode selection happens behind it.
const XCRUN = '/usr/bin/xcrun'
const DEFAULT_MAX_ATTEMPTS = 80
const DEFAULT_POLL_INTERVAL_MS = 15_000
const RETRYABLE_INFO_FAILURES = [
	/\b(?:request|operation|connection) timed out\b/i,
	/\btimeout\b/i,
	/\b(?:http(?: status(?: code)?)?[: ]+)(?:408|425|429|5\d\d)\b/i,
]

const executeNotarytool = args => new Promise((resolveResult, reject) => {
	const child = spawn(XCRUN, ['notarytool', ...args], {
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	let stdout = ''
	let stderr = ''
	child.stdout.setEncoding('utf8')
	child.stderr.setEncoding('utf8')
	child.stdout.on('data', chunk => {
		stdout += chunk
	})
	child.stderr.on('data', chunk => {
		stderr += chunk
	})
	child.once('error', reject)
	child.once('close', code => resolveResult({
		exitCode: code ?? 1,
		stdout,
		stderr,
	}))
})

const ACCEPTED = 'Accepted'
const IN_PROGRESS = 'In Progress'
const NON_TERMINAL_OR_ACCEPTED = new Set([ACCEPTED, IN_PROGRESS, 'Uploaded'])

const errorMessage = error => error instanceof Error ? error.message : String(error)

const throwForTerminalStatus = ({ id, status }) => {
	if (NON_TERMINAL_OR_ACCEPTED.has(status)) {
		return
	}
	throw new Error(`Notary submission ${id} finished with status ${status}`)
}

const commandFailure = (action, result) => {
	const detail = (result.stderr || result.stdout).trim()
	return detail.length > 0
		? `notarytool ${action} failed: ${detail}`
		: `notarytool ${action} failed with exit code ${result.exitCode}`
}

const retryableInfoFailure = result => {
	const detail = (result.stderr || result.stdout).trim()
	return RETRYABLE_INFO_FAILURES.some(pattern => pattern.test(detail))
}

const validateOptions = ({ artifact, statePath, keyPath, keyId, issuerId, maxAttempts, pollIntervalMs, submitOnly, requireRecoveryState }) => {
	for (const [name, value] of Object.entries({ artifact, statePath, keyPath, keyId, issuerId })) {
		if (typeof value !== 'string' || value.length === 0) {
			throw new Error(`${name} is required`)
		}
	}
	if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
		throw new Error(`maxAttempts must be a positive integer, got ${maxAttempts}`)
	}
	if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0) {
		throw new Error(`pollIntervalMs must be a non-negative integer, got ${pollIntervalMs}`)
	}
	if (typeof submitOnly !== 'boolean' || typeof requireRecoveryState !== 'boolean') {
		throw new TypeError('submitOnly and requireRecoveryState must be booleans')
	}
}

/** The submission to follow: resumed from the recovery state, or newly submitted. */
const startSubmission = async ({ artifact, statePath, authentication, requireRecoveryState, runNotarytool, log }) => {
	const artifactState = await desktopArtifactIntegrity(artifact)
	const recoveryState = await readRecoveryState(statePath)
	if (requireRecoveryState && !recoveryState) {
		throw new Error(`Notary recovery state is required before polling: ${statePath}`)
	}
	if (recoveryState && sameArtifact(recoveryState.artifact, artifactState)) {
		const submission = { id: recoveryState.submissionId, status: IN_PROGRESS }
		log(`Resuming notary submission ${submission.id} for the unchanged ${artifactState.file}.`)
		return submission
	}
	if (recoveryState) {
		throw new Error(
			`Notary recovery state for submission ${recoveryState.submissionId} does not match the exact ${artifactState.file} bytes`,
		)
	}
	const submitResult = await runNotarytool([
		'submit', artifact, ...authentication, '--no-progress',
	])
	if (submitResult.exitCode !== 0) {
		throw new Error(commandFailure('submit', submitResult))
	}
	const submission = parseResponse(submitResult.stdout, 'submit', { statusRequired: false })
	try {
		await writeRecoveryState(statePath, submission.id, artifactState)
	} catch (error) {
		throw new Error(`Notary submission ${submission.id} state could not be persisted: ${errorMessage(error)}`)
	}
	return submission
}

/**
 * One `notarytool info` check: `{ accepted }` once Apple accepted, otherwise
 * `{ failure }` describing why another check is needed. Permanent failures throw.
 */
const checkStatus = async ({ submission, authentication, runNotarytool, log, attempt, maxAttempts }) => {
	let infoResult
	try {
		infoResult = await runNotarytool(['info', submission.id, ...authentication])
	} catch (error) {
		throw new Error(`Notary submission ${submission.id} status command could not start: ${errorMessage(error)}`)
	}
	if (infoResult.exitCode !== 0) {
		if (!retryableInfoFailure(infoResult)) {
			throw new Error(
				`Notary submission ${submission.id} status check failed permanently: ${commandFailure('info', infoResult)}`,
			)
		}
		log(`Notary status check ${attempt}/${maxAttempts} failed for ${submission.id}; retrying the same submission.`)
		return { failure: commandFailure('info', infoResult) }
	}
	let status
	try {
		status = parseResponse(infoResult.stdout, 'info')
	} catch (error) {
		throw new Error(`Notary submission ${submission.id} status response was invalid: ${errorMessage(error)}`)
	}
	if (status.id !== submission.id) {
		throw new Error(`notarytool info returned submission ${status.id}, expected ${submission.id}`)
	}
	throwForTerminalStatus(status)
	log(`Notary submission ${status.id} has status ${status.status} (${attempt}/${maxAttempts}).`)
	return status.status === ACCEPTED ? { accepted: status } : { failure: `status remained ${status.status}` }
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
	validateOptions({ artifact, statePath, keyPath, keyId, issuerId, maxAttempts, pollIntervalMs, submitOnly, requireRecoveryState })
	const authentication = [
		'--key', keyPath,
		'--key-id', keyId,
		'--issuer', issuerId,
		'--output-format', 'json',
	]
	const submission = await startSubmission({
		artifact, statePath, authentication, requireRecoveryState, runNotarytool, log,
	})
	throwForTerminalStatus(submission)
	log(`Notary submission ${submission.id} has status ${submission.status}.`)
	if (submitOnly || submission.status === ACCEPTED) {
		return submission
	}

	let lastStatusFailure = ''
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		const check = await checkStatus({ submission, authentication, runNotarytool, log, attempt, maxAttempts })
		if (check.accepted) {
			return check.accepted
		}
		lastStatusFailure = check.failure
		if (attempt < maxAttempts) {
			await sleep(pollIntervalMs)
		}
	}
	const detail = lastStatusFailure.length > 0 ? ` Last result: ${lastStatusFailure}.` : ''
	throw new Error(
		`Notary submission ${submission.id} did not reach Accepted after ${maxAttempts} status checks.${detail}`,
	)
}

const usageError = ({ artifact, flags, submitOnly, requireRecoveryState, environment }) => {
	const supportedFlags = new Set(['--submit-only', '--resume-only'])
	const missing = [artifact, ...environment].some(value => !value)
	const unsupported = flags.some(flag => !supportedFlags.has(flag))
	return missing || unsupported || (submitOnly && requireRecoveryState)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [artifact, ...flags] = process.argv.slice(2)
	const submitOnly = flags.includes('--submit-only')
	const requireRecoveryState = flags.includes('--resume-only')
	const statePath = process.env.NOTARY_STATE_PATH
	const keyPath = process.env.ASC_KEY_PATH
	const keyId = process.env.ASC_KEY_ID
	const issuerId = process.env.ASC_ISSUER_ID
	const environment = [statePath, keyPath, keyId, issuerId]
	if (usageError({ artifact, flags, submitOnly, requireRecoveryState, environment })) {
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
