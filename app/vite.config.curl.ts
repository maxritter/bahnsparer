// The dev relay's HTTP client: curl, because node's own client is answered
// with 403 OPS_BLOCKED by DB's TLS fingerprinting. Dev-only; imported by
// vite.config.db-relay.ts and never part of an app bundle.

import { execFile } from 'node:child_process'

export { cookieHeader, rememberCookies } from './vite.config.cookies.js'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36'

// The first curl on PATH: Homebrew and system curl differ in TLS behavior,
// and the relay depends on the developer's chosen build.
const CURL = 'curl'

const STATUS_MARKER = '\n__STATUS__'
const SET_COOKIE = 'set-cookie:'

export interface CurlResponse {
	status: number
	body: string
	setCookies: string[]
}

export const sendsBody = (method: string): boolean => method !== 'GET' && method !== 'HEAD'

/** Defaults only for headers the caller did not set. */
const DEFAULT_HEADERS: ReadonlyArray<[string, string]> = [
	['accept', 'Accept: application/json'],
	['accept-language', 'Accept-Language: de'],
	['user-agent', `User-Agent: ${UA}`],
]

/** The caller's own headers, and which names they cover. */
const forwardedArgs = (forward: Record<string, string>): { args: string[], sent: Set<string> } => {
	const args: string[] = []
	const sent = new Set<string>()
	for (const [key, value] of Object.entries(forward)) {
		if (key && value != null) {
			args.push('-H', `${key}: ${value}`)
			sent.add(key.toLowerCase())
		}
	}
	return { args, sent }
}

const bodyArgs = (method: string, body: string | null, sent: Set<string>): string[] => {
	if (!sendsBody(method)) {
		return []
	}
	if (body === null) {
		return ['-X', method]
	}
	const args = ['-X', method, '--data-binary', '@-']
	if (!sent.has('content-type')) {
		args.push('-H', 'Content-Type: application/json; charset=UTF-8')
	}
	return args
}

const curlArgs = (url: string, method: string, body: string | null, forward: Record<string, string>): string[] => {
	const { args: headerArgs, sent } = forwardedArgs(forward)
	const defaults = DEFAULT_HEADERS
		.filter(([name]) => !sent.has(name))
		.flatMap(([, header]) => ['-H', header])
	return [
		'-s', '--compressed', '-D', '-', '-w', `${STATUS_MARKER}%{http_code}`, '--max-time', '30',
		...headerArgs,
		...defaults,
		...bodyArgs(method, body, sent),
		url,
	]
}

/** Where one header block ends, whichever line ending it uses, or -1. */
const headerBlockEnd = (payload: string, from: number): number => {
	const unixEnd = payload.indexOf('\n\n', from)
	const windowsEnd = payload.indexOf('\r\n\r\n', from)
	if (windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)) {
		return windowsEnd + 4
	}
	return unixEnd >= 0 ? unixEnd + 2 : -1
}

const setCookieOf = (line: string): string | null => {
	if (!line.toLowerCase().startsWith(SET_COOKIE)) {
		return null
	}
	const value = line.slice(SET_COOKIE.length).trimStart()
	return value === '' ? null : value
}

/** Splits curl's `-D -` output into the final body and every Set-Cookie seen on the way. */
const parseCurlOutput = (stdout: string): CurlResponse => {
	const statusIndex = stdout.lastIndexOf(STATUS_MARKER)
	const payload = stdout.slice(0, statusIndex)
	let bodyIndex = 0
	const setCookies: string[] = []
	while (payload.slice(bodyIndex).startsWith('HTTP/')) {
		const headerEnd = headerBlockEnd(payload, bodyIndex)
		if (headerEnd < 0) {
			break
		}
		for (const line of payload.slice(bodyIndex, headerEnd).split(/\r?\n/)) {
			const cookie = setCookieOf(line)
			if (cookie) {
				setCookies.push(cookie)
			}
		}
		bodyIndex = headerEnd
	}
	return {
		status: Number(stdout.slice(statusIndex + STATUS_MARKER.length)),
		body: payload.slice(bodyIndex),
		setCookies,
	}
}

export const curl = (url: string, method: string, body: string | null, forward: Record<string, string> = {}) => new Promise<CurlResponse>((resolve, reject) => {
	// Forward the caller's own headers - the Vendo host needs its media types +
	// X-App-Version, which the fare API never sent, so a fixed header set left
	// the whole Bahnhof tab broken in browser dev. Keep sensible defaults only
	// for headers the caller did not set.
	const child = execFile(CURL, curlArgs(url, method, body, forward), { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
		if (error) {
			reject(error)
			return
		}
		resolve(parseCurlOutput(stdout))
	})
	if (sendsBody(method) && body !== null) {
		child.stdin?.end(body)
	}
})
