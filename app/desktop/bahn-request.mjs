import { Agent } from 'node:https'
import fetch, { Headers } from 'node-fetch'

const [opensslMajor, opensslMinor] = process.versions.openssl.split('.').map(Number)
const supportsHybridGroup = opensslMajor > 3 || (opensslMajor === 3 && opensslMinor >= 5)

const dbAgent = new Agent({
	keepAlive: true,
	ALPNProtocols: ['http/1.1'],
	ecdhCurve: supportsHybridGroup
		? 'X25519MLKEM768:X25519:P-256:P-384'
		: 'X25519:P-256:P-384',
})

/**
 * True only for the web API offer endpoints whose HTTP/1.1 Node TLS path avoids
 * Akamai's block on Chromium's default web offer requests. Vendo endpoints on
 * `app.services-bahn.de` are rejected by that Node path with 452 OPS_BLOCKED
 * and must go through Electron's Chromium network stack instead.
 */
export const isDbOfferUrl = rawUrl => {
	try {
		const url = new URL(rawUrl)
		if (url.protocol !== 'https:') {
			return false
		}
		return (
			(url.hostname === 'int.bahn.de' || url.hostname === 'www.bahn.de') &&
			url.pathname.startsWith('/web/api/angebote/')
		)
	} catch {
		return false
	}
}

/**
 * True for DB Navigator Vendo endpoints. They authenticate via headers or
 * Bearer tokens, never cookies, and sending stored Akamai `_abck` cookies
 * causes 452 OPS_BLOCKED on subsequent requests.
 */
export const isVendoUrl = rawUrl => {
	try {
		const url = new URL(rawUrl)
		return url.protocol === 'https:' &&
			url.hostname === 'app.services-bahn.de' &&
			url.pathname.startsWith('/mob/')
	} catch {
		return false
	}
}

export const requestDbOffer = async (request, timeoutMs) => {
	const headers = new Headers(request.headers)
	if (!headers.has('User-Agent')) {
		headers.set('User-Agent', 'Bahnsparer')
	}
	const response = await fetch(request.url, {
		method: request.method,
		headers,
		body: request.method === 'GET' || request.method === 'HEAD' || request.body === null
			? undefined : request.body,
		redirect: 'error',
		signal: AbortSignal.timeout(timeoutMs),
		agent: dbAgent,
	})
	return { status: response.status, body: await response.text() }
}
