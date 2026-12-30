// The one piece that differs per runtime.
//
// DB sends no Access-Control-Allow-Origin on any endpoint (verified across
// int.bahn.de, www.bahn.de and app.services-bahn.de), so a browser tab cannot
// reach it at all. Both native contexts can:
//
//   WebView           - CapacitorHttp is enabled in capacitor.config, which
//                       patches fetch()/XMLHttpRequest onto the native HTTP
//                       stack, bypassing CORS entirely.
//   Background Runner - its own engine provides a natively-backed fetch().
//
// Both therefore also carry the OS TLS fingerprint rather than a scripting
// runtime's, which matters: DB answers node/undici and python-urllib with
// 403 OPS_BLOCKED on the first request, while curl and real browsers get 200
// from the same IP in the same second.

import type { Transport } from './types.js'

// Generated offer and Vendo URLs use their canonical HTTPS forms. Keep the
// matcher usable in the runner, whose Android JavaScript engine has no URL
// constructor.
export const isAndroidDbTransportUrl = (url: string): boolean =>
	/^https:\/\/(?:app\.services-bahn\.de\/mob\/|(?:int|www)\.bahn\.de\/web\/api\/angebote\/)/.test(url)
	&& !/(?:\/|%2f)(?:\.|%2e){2}(?:\/|%2f|$)/i.test(url)

/** Production. Plain fetch, which is native in both Capacitor contexts. */
export const directTransport: Transport = async ({ url, method, headers, body }) => {
	const carriesBody = method !== 'GET' && method !== 'HEAD' && body !== null
	const response = await fetch(url, {
		method,
		headers,
		body: carriesBody ? body : undefined,
		credentials: 'include',
	})
	return { status: response.status, body: await response.text() }
}

/** Dev only: routes through the vite middleware, which replays via curl. */
export const devRelayTransport: Transport = async ({ url, method, headers, body }) => {
	// Forward the caller's headers so the relay can replay them via curl - the
	// Vendo host rejects a request without its media type + X-App-Version.
	const relayUrl = `/__db_relay?url=${encodeURIComponent(url)}&h=${encodeURIComponent(JSON.stringify(headers ?? {}))}`
	const response = await fetch(relayUrl, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: method === 'GET' || method === 'HEAD' || body === null ? undefined : body,
	})
	const upstream = response.headers.get('x-upstream-status')
	return { status: upstream ? Number(upstream) : response.status, body: await response.text() }
}
