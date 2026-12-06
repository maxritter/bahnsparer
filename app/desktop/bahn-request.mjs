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

export const isDbOfferUrl = rawUrl => {
	try {
		const url = new URL(rawUrl)
		if (url.protocol !== 'https:') {
			return false
		}
		return (
			url.hostname === 'app.services-bahn.de' && url.pathname.startsWith('/mob/angebote/')
		) || (
			(url.hostname === 'int.bahn.de' || url.hostname === 'www.bahn.de') &&
			url.pathname.startsWith('/web/api/angebote/')
		)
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
