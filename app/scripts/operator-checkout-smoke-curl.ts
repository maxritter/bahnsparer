// A curl transport with its own cookie jar for the live operator scripts.

import { execFile } from 'node:child_process'
import type { Transport } from '../src/lib/types.js'

type TransportRequest = Parameters<Transport>[0]
type TransportResponse = Awaited<ReturnType<Transport>>

// The first curl on PATH.
const CURL = 'curl'
const STATUS_MARKER = '\n__STATUS__'
const CURL_ATTEMPTS = 3

const sendsBody = (request: TransportRequest): boolean =>
	request.body !== null && request.method !== 'GET' && request.method !== 'HEAD'

/** The end of the header block starting at `from`, for either line ending, or -1. */
const headerBlockEnd = (payload: string, from: number): number => {
	const unixEnd = payload.indexOf('\n\n', from)
	const windowsEnd = payload.indexOf('\r\n\r\n', from)
	if (windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)) {
		return windowsEnd + 4
	}
	return unixEnd >= 0 ? unixEnd + 2 : -1
}

/** Where the body starts after every `-D -` header block (redirects and 100s included). */
const bodyStart = (payload: string): number => {
	let bodyIndex = 0
	while (payload.slice(bodyIndex).startsWith('HTTP/')) {
		const headerEnd = headerBlockEnd(payload, bodyIndex)
		if (headerEnd < 0) {
			break
		}
		bodyIndex = headerEnd
	}
	return bodyIndex
}

const parseCurlOutput = (stdout: string): TransportResponse => {
	const statusIndex = stdout.lastIndexOf(STATUS_MARKER)
	if (statusIndex < 0) {
		throw new Error('curl response has no status marker')
	}
	const payload = stdout.slice(0, statusIndex)
	return { status: Number(stdout.slice(statusIndex + STATUS_MARKER.length)), body: payload.slice(bodyStart(payload)) }
}

const curlArguments = (cookieFile: string, request: TransportRequest, http1Hosts: ReadonlySet<string>): string[] => {
	const args = [
		'-sS', '--compressed', '--max-time', '60', '-b', cookieFile, '-c', cookieFile,
		'-D', '-', '-w', `${STATUS_MARKER}%{http_code}`, '-X', request.method,
	]
	if (http1Hosts.has(new URL(request.url).hostname)) {
		args.unshift('--http1.1')
	}
	for (const [name, value] of Object.entries(request.headers)) {
		args.push('-H', `${name}: ${value}`)
	}
	if (sendsBody(request)) {
		args.push('--data-binary', '@-')
	}
	args.push(request.url)
	return args
}

const curlOnce = (
	cookieFile: string,
	request: TransportRequest,
	http1Hosts: ReadonlySet<string>,
): Promise<TransportResponse> => new Promise((resolveRequest, reject) => {
	const args = curlArguments(cookieFile, request, http1Hosts)
	const child = execFile(CURL, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
		if (error) {
			reject(error)
			return
		}
		try {
			resolveRequest(parseCurlOutput(stdout))
		} catch (parseError) {
			reject(parseError)
		}
	})
	if (sendsBody(request)) {
		child.stdin?.end(request.body)
	}
})

/**
 * A transport through curl with one cookie jar, retried twice with backoff.
 * Hosts in `http1Hosts` are asked over HTTP/1.1.
 */
export const curlTransport = (cookieFile: string, http1Hosts: readonly string[] = []): Transport => {
	const forcedHttp1 = new Set(http1Hosts)
	return async request => {
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await curlOnce(cookieFile, request, forcedHttp1)
			} catch (error) {
				if (attempt >= CURL_ATTEMPTS) {
					throw error
				}
				await new Promise(resolveDelay => setTimeout(resolveDelay, 500 * (2 ** (attempt - 1))))
			}
		}
	}
}
