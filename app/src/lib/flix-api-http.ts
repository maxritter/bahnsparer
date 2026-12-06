import { RateLimitError, type Meter } from './throttle.js'
import type { Transport, TransportResponse } from './types.js'

const RATE_LIMITED = 429
const RETRY_BASE_MS = 800

const send = async (transport: Transport, url: string, meter: Meter | undefined) => {
	try {
		return await transport({ url, method: 'GET', headers: { Accept: 'application/json' }, body: null })
	} catch (error) {
		if (meter) {
			meter.failed++
		}
		throw error
	}
}

const recordResponse = (meter: Meter | undefined, status: number, startedAt: number): void => {
	if (!meter) {
		return
	}
	if (status === RATE_LIMITED) {
		meter.rateLimited++
	}
	meter.record(Date.now() - startedAt)
}

const parseBody = (url: string, response: TransportResponse): unknown => {
	if (response.status === RATE_LIMITED) {
		throw new RateLimitError(response.status)
	}
	if (response.status !== 200) {
		throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
	}
	try {
		return JSON.parse(response.body)
	} catch {
		throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
	}
}

const isRateLimitError = (error: unknown): boolean => error instanceof Error && error.name === 'RateLimitError'

/** A JSON GET against Flix that retries only rate limits, with exponential backoff. */
export const createFlixCaller = ({ transport, meter, retries }: {
	transport: Transport
	meter?: Meter
	retries: number
}): (url: string) => Promise<unknown> => {
	const callOnce = async (url: string): Promise<unknown> => {
		const startedAt = Date.now()
		const response = await send(transport, url, meter)
		recordResponse(meter, response.status, startedAt)
		return parseBody(url, response)
	}

	return async (url: string): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await callOnce(url)
			} catch (error) {
				if (!isRateLimitError(error) || attempt >= retries) {
					throw error
				}
				await new Promise(resolve => setTimeout(resolve, RETRY_BASE_MS * (2 ** attempt)))
			}
		}
	}
}
