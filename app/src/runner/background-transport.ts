// The Background Runner's one transport. Split out of background.ts so the
// runner's journey and price passes share it.

import { directTransport, isAndroidDbTransportUrl } from '../lib/transport.js'
import { BACKGROUND_REQUEST_POLICY, withRequestPolicy } from '../lib/request-policy.js'
import type { Transport, TransportRequest, TransportResponse } from '../lib/types.js'

// Every runner request is bounded: a native fetch that never answers would
// otherwise hold the whole background run until the OS ends it.
const runnerGlobals = globalThis as typeof globalThis & {
	_dbOfferRequest?: (request: TransportRequest) => void
	__dbOfferResult?: TransportResponse | { error: string }
}
const runnerTransport: Transport = async request => {
	const dbOfferRequest = runnerGlobals._dbOfferRequest
	if (!dbOfferRequest || !isAndroidDbTransportUrl(request.url)) {
		return directTransport(request)
	}

	dbOfferRequest(request)
	const result = runnerGlobals.__dbOfferResult
	delete runnerGlobals.__dbOfferResult
	if (!result) {
		throw new Error('Android DB offer transport returned no response')
	}
	if ('error' in result) {
		throw new Error(result.error)
	}
	return result
}
export const transport = withRequestPolicy(runnerTransport, BACKGROUND_REQUEST_POLICY)
