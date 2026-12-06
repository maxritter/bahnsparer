// App Store Connect client for the metadata, preview, screenshot and TestFlight
// external-testing scripts: the ES256 token, one JSON request with readable
// errors, and the chunked asset transfer Apple hands back after a screenshot or
// preview reservation.
// appstore-whatsnew.mjs keeps its own token and request so the release-time
// What's New write imports no helper.

import { sign } from 'node:crypto'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

export const ASC_API = 'https://api.appstoreconnect.apple.com/v1'
export const ASC_APP_ID = '6798348029'

/** Apple rejects a token that outlives twenty minutes. */
const TOKEN_LIFETIME_SECONDS = 15 * 60

/**
 * An ES256 JWT for App Store Connect.
 *
 * `dsaEncoding: 'ieee-p1363'` is load-bearing: Node's default is DER, and JOSE
 * wants the raw r||s pair. With DER the token is well-formed, Apple rejects it
 * as 401, and the error says nothing about the encoding.
 */
export const ascToken = (keyId, issuerId, privateKey) => {
	const now = Math.floor(Date.now() / 1000)
	const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' })).toString('base64url')
	const claims = Buffer.from(JSON.stringify({
		iss: issuerId,
		iat: now,
		exp: now + TOKEN_LIFETIME_SECONDS,
		aud: 'appstoreconnect-v1',
	})).toString('base64url')
	const signingInput = `${header}.${claims}`
	const signature = sign('sha256', Buffer.from(signingInput), { key: privateKey, dsaEncoding: 'ieee-p1363' })
	return `${signingInput}.${signature.toString('base64url')}`
}

/** A relative API path or an absolute URL Apple returned. */
export const ascUrl = path => path.startsWith('http') ? path : `${ASC_API}${path}`

/** Apple's `errors` array as one line, or undefined when the body has none. */
export const ascErrorDetail = body => body?.errors?.map(error => `${error.code}: ${error.detail}`).join('; ')

/**
 * A body Apple sent: JSON on success (malformed JSON still throws), or null for
 * an error body that is not JSON, such as a gateway's HTML page, so the caller
 * can report the status and raw text instead of a bare SyntaxError.
 */
const parseBody = (text, ok) => {
	if (!text) {
		return null
	}
	try {
		return JSON.parse(text)
	} catch (error) {
		if (ok) {
			throw error
		}
		return null
	}
}

/** One request through the release fetch policy; the body is parsed when present. */
export const ascRequest = async (url, init) => {
	const response = await fetchWithPolicy(url, init)
	const text = await response.text()
	const body = parseBody(text, response.ok)
	return { response, text, body }
}

/**
 * PUTs each slice of `bytes` to the URLs of a reservation's upload operations.
 * Sized to the chunk (two-minute floor). A PUT of the same bytes to the same
 * presigned URL is safe to repeat; any other method is sent once.
 */
export const uploadAssetChunks = async (bytes, operations, failureMessage) => {
	for (const operation of operations) {
		const chunk = bytes.subarray(operation.offset, operation.offset + operation.length)
		const headers = Object.fromEntries(
			(operation.requestHeaders ?? []).map(header => [header.name, header.value]))
		const response = await fetchWithPolicy(operation.url, { method: operation.method, headers, body: chunk })
		if (!response.ok) {
			throw new Error(failureMessage(response.status))
		}
	}
}

/** `1.2.3 (STATE), ...` for the versions Apple returned. */
export const describeVersions = versions =>
	versions.map(version => `${version.attributes.versionString} (${version.attributes.appStoreState})`).join(', ')
