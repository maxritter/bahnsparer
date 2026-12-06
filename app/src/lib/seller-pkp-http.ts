import type { SellerProviderFailure } from './seller-quotes.js'
import type { Transport } from './types.js'
import { providerFailure } from './seller-pkp-values.js'

interface JsonSuccess {
	ok: true
	data: unknown
}

interface JsonFailure {
	ok: false
	failure: SellerProviderFailure
}

export type JsonResult = JsonSuccess | JsonFailure

const looksLikeChallenge = (body: string): boolean =>
	/captcha|akamai|access denied|verify you are human|sensor_data/i.test(body)

const responseFailure = (status: number, body: string): SellerProviderFailure => {
	if (status === 429) {
		return providerFailure('rate-limited', true)
	}
	if (status === 401 || status === 403) {
		return providerFailure(looksLikeChallenge(body) ? 'challenge' : 'blocked', false)
	}
	if (status >= 500) {
		return providerFailure('network', true)
	}
	return providerFailure('invalid-response', false)
}

/** POST a JSON body to PKP and classify any non-JSON or non-200 answer. */
export const requestJson = async (
	transport: Transport,
	endpoint: string,
	body: Record<string, unknown>,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url: endpoint,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/plain, */*',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
	} catch {
		return { ok: false, failure: providerFailure('network', true) }
	}
	if (response.status !== 200) {
		return { ok: false, failure: responseFailure(response.status, response.body) }
	}
	let data: unknown
	try {
		data = JSON.parse(response.body) as unknown
	} catch {
		return {
			ok: false,
			failure: providerFailure(looksLikeChallenge(response.body) ? 'challenge' : 'invalid-response', false),
		}
	}
	return { ok: true, data }
}
