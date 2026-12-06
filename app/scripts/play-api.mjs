// Shared Google Play publishing transport: service-account JWT bearer grant
// and the authorized fetch used by the image and listing transactions.

import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fetchWithPolicy } from './lib/fetch-policy.mjs'

export const PACKAGE = 'de.bahnsparer.app'
export const LANGUAGE = 'de-DE'
export const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`
export const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE}`
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'

const b64url = value => Buffer.from(value).toString('base64url')

export const credentials = async () => {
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

export const accessToken = async (serviceAccount, scope = SCOPE) => {
	const now = Math.floor(Date.now() / 1000)
	const claims = {
		iss: serviceAccount.client_email,
		scope,
		aud: 'https://oauth2.googleapis.com/token',
		iat: now,
		exp: now + 3600,
	}
	const signingInput = [
		b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
		b64url(JSON.stringify(claims)),
	].join('.')
	const signature = createSign('RSA-SHA256').update(signingInput).sign(serviceAccount.private_key)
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
		const reason = [body.error, body.error_description].filter(Boolean).join(': ')
		throw new Error(`token exchange failed: ${response.status}${reason ? ` ${reason}` : ''}`)
	}
	return body.access_token
}

/*
 * 30 s per JSON call; an image upload gets max(120 s, bytes at 256 KB/s);
 * `:commit` gets two minutes, because it is sent once and a false timeout would
 * fail a publish that went through. GET, PUT, PATCH and DELETE retry on
 * transient failures. Every POST - edits.insert, an image upload, :validate,
 * :commit - is sent once: an edit is a transaction, and the caller's
 * discard-and-rerun is the retry.
 */
const COMMIT_TIMEOUT_MS = 2 * 60_000

export const call = async (token, url, { method = 'GET', body, contentType } = {}) => {
	const response = await fetchWithPolicy(url, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			...(contentType ? { 'content-type': contentType } : {}),
		},
		body,
	}, url.endsWith(':commit') ? { timeoutMs: COMMIT_TIMEOUT_MS } : {})
	const text = await response.text()
	if (!response.ok) {
		throw new Error(`${method} ${url.replace(/\?.*/, '')} -> ${response.status} ${text}`)
	}
	return text ? JSON.parse(text) : {}
}
