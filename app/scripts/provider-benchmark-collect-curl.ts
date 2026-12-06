import { execFile } from 'node:child_process'
import type { Transport, TransportRequest, TransportResponse } from '../src/lib/types.js'

// The first curl on PATH.
const CURL = 'curl'
const STATUS_MARKER = '\n__STATUS__'
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const MAX_ATTEMPTS = 4
const RETRY_BASE_DELAY_MS = 500

export interface CurlTransportOptions {
	/** Hosts that only answer reliably over HTTP/1.1. */
	http1Hosts?: ReadonlySet<string>
}

const sendsBody = (request: TransportRequest): boolean =>
	request.body !== null && request.method !== 'GET' && request.method !== 'HEAD'

const curlArguments = (cookieFile: string, request: TransportRequest, options: CurlTransportOptions): string[] => {
	const args = [
		'-sS', '--compressed', '--max-time', '60', '-b', cookieFile, '-c', cookieFile,
		'-D', '-', '-w', `${STATUS_MARKER}%{http_code}`, '-X', request.method,
	]
	if (options.http1Hosts?.has(new URL(request.url).hostname)) {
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

/** End of the header block that starts at `from`, accepting LF or CRLF separators; -1 when open. */
const headerBlockEnd = (payload: string, from: number): number => {
	const unixEnd = payload.indexOf('\n\n', from)
	const windowsEnd = payload.indexOf('\r\n\r\n', from)
	if (windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)) {
		return windowsEnd + 4
	}
	return unixEnd >= 0 ? unixEnd + 2 : -1
}

/** Skip every dumped header block (redirects and 1xx responses included). */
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

const parseCurlOutput = (stdout: string): TransportResponse | null => {
	const statusIndex = stdout.lastIndexOf(STATUS_MARKER)
	if (statusIndex < 0) {
		return null
	}
	const payload = stdout.slice(0, statusIndex)
	return {
		status: Number(stdout.slice(statusIndex + STATUS_MARKER.length)),
		body: payload.slice(bodyStart(payload)),
	}
}

const curlOnce = (
	cookieFile: string,
	request: TransportRequest,
	options: CurlTransportOptions,
): Promise<TransportResponse> => new Promise((resolveRequest, reject) => {
	const args = curlArguments(cookieFile, request, options)
	const child = execFile(CURL, args, { maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout) => {
		if (error) {
			reject(error)
			return
		}
		const response = parseCurlOutput(stdout)
		if (!response) {
			reject(new Error('curl response has no status marker'))
			return
		}
		resolveRequest(response)
	})
	if (sendsBody(request)) {
		child.stdin?.end(request.body)
	}
})

/** curl transport with a shared cookie jar and exponential retry on transport failures. */
export const createCurlTransport = (
	cookieFile: string,
	options: CurlTransportOptions = {},
): Transport => async request => {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await curlOnce(cookieFile, request, options)
		} catch (error) {
			if (attempt >= MAX_ATTEMPTS - 1) {
				throw error
			}
			await new Promise(resolveDelay => setTimeout(resolveDelay, RETRY_BASE_DELAY_MS * (2 ** attempt)))
		}
	}
}
