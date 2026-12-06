// notarytool responses and the on-disk recovery state of notarize-macos-artifact.mjs.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const SUBMISSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const SHA512 = /^[A-Za-z0-9+/]{86}==$/

const isObject = value => value !== null && typeof value === 'object'

const isSubmissionId = value => typeof value === 'string' && SUBMISSION_ID.test(value)

/** A status is required on `info`; on `submit` it may be absent but never another type. */
const hasValidStatus = (status, statusRequired) =>
	typeof status === 'string' || (!statusRequired && status === undefined)

const isSubmissionResponse = (response, statusRequired) =>
	isObject(response) && isSubmissionId(response.id) && hasValidStatus(response.status, statusRequired)

export const parseResponse = (stdout, action, { statusRequired = true } = {}) => {
	let response
	try {
		response = JSON.parse(stdout)
	} catch {
		throw new Error(`notarytool ${action} returned invalid JSON`)
	}
	if (!isSubmissionResponse(response, statusRequired)) {
		throw new Error(`notarytool ${action} returned an invalid submission response`)
	}
	return { id: response.id, status: response.status ?? 'In Progress' }
}

const isSha512 = value => typeof value === 'string' && SHA512.test(value)

const isPositiveSize = value => Number.isSafeInteger(value) && value > 0

const isArtifactRecord = artifact =>
	isObject(artifact) && typeof artifact.file === 'string' && isSha512(artifact.sha512) && isPositiveSize(artifact.size)

const isRecoveryState = state =>
	isObject(state) &&
	state.schemaVersion === 1 &&
	isSubmissionId(state.submissionId) &&
	isArtifactRecord(state.artifact)

const readOptionalFile = async path => {
	try {
		return await readFile(path, 'utf8')
	} catch (error) {
		if (isObject(error) && error.code === 'ENOENT') {
			return null
		}
		throw error
	}
}

export const readRecoveryState = async statePath => {
	const source = await readOptionalFile(statePath)
	if (source === null) {
		return null
	}
	let state
	try {
		state = JSON.parse(source)
	} catch {
		throw new Error(`Notary recovery state is not valid JSON: ${statePath}`)
	}
	if (!isRecoveryState(state)) {
		throw new Error(`Notary recovery state has an invalid schema: ${statePath}`)
	}
	return state
}

export const writeRecoveryState = async (statePath, submissionId, artifact) => {
	await mkdir(dirname(statePath), { recursive: true })
	await writeFile(statePath, JSON.stringify({
		schemaVersion: 1,
		submissionId,
		artifact,
	}, null, 2) + '\n', { mode: 0o600 })
}

export const sameArtifact = (left, right) => (
	left.file === right.file &&
	left.sha512 === right.sha512 &&
	left.size === right.size
)
