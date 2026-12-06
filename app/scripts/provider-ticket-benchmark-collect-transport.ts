import type { RequestPool } from '../src/lib/throttle.js'
import { RateLimitError } from '../src/lib/throttle.js'
import type { Transport, TransportRequest, TransportResponse } from '../src/lib/types.js'
import { cleanError } from './provider-benchmark-collect-shared.js'
import { cdTrace } from './provider-ticket-benchmark-collect-trace.js'

/** PKP's API gateway; it is reached through a native client when one is available. */
export const PKP_API_HOST = 'api-gateway.intercity.pl'

export interface TicketTransportOptions {
	providerId: string
	pool: RequestPool
	/** curl transport for everything without a native client. */
	fallback: Transport
	android: Transport | null
	electron: Transport | null
	trace: boolean
}

const isHttp2ProtocolError = (error: unknown): boolean => cleanError(error).includes('ERR_HTTP2_PROTOCOL_ERROR')

/** Electron's HTTP/2 session sometimes fails on PKP; curl then retries the request. */
const viaElectron = async (
	electron: Transport,
	fallback: Transport,
	request: TransportRequest,
): Promise<TransportResponse> => {
	try {
		return await electron(request)
	} catch (error) {
		if (!isHttp2ProtocolError(error)) {
			throw error
		}
		return fallback(request)
	}
}

const load = (options: TicketTransportOptions, request: TransportRequest): Promise<TransportResponse> => {
	const hostname = new URL(request.url).hostname
	const nativeProviderHost = options.providerId === 'pkp' && hostname === PKP_API_HOST
	if (nativeProviderHost && options.android) {
		return options.android(request)
	}
	if (nativeProviderHost && options.electron) {
		return viaElectron(options.electron, options.fallback, request)
	}
	return options.fallback(request)
}

const loadThrottled = (options: TicketTransportOptions, request: TransportRequest): Promise<TransportResponse> =>
	options.pool.run(async () => {
		const loaded = await load(options, request)
		if (loaded.status === 429) {
			throw new RateLimitError(loaded.status)
		}
		return loaded
	})

/** Throttled provider transport that routes PKP through its native client and traces on request. */
export const createTicketProviderTransport = (options: TicketTransportOptions): Transport => async request => {
	const tracePkp = options.trace && options.providerId === 'pkp'
	let response: TransportResponse
	try {
		response = await loadThrottled(options, request)
	} catch (error) {
		if (tracePkp) {
			process.stdout.write(`[pkp-trace] transport ${cleanError(error)}\n`)
		}
		throw error
	}
	if (tracePkp) {
		process.stdout.write(`[pkp-trace] ${new URL(request.url).pathname} ` +
			`${response.status} ${response.body.length} bytes\n`)
	}
	if (options.trace && options.providerId === 'cd') {
		cdTrace(request.url, response.status, response.body)
	}
	return response
}
