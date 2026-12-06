import type { SellerProviderFailure } from './seller-quotes.js'
import type { OebbDirectFareResolverOptions, OebbExactFareContext } from './seller-oebb.js'
import {
	INIT_ENDPOINT, TOKEN_ENDPOINT, getRequest, postRequest, requestJson, requestRaw, stationPayload,
	type DirectFailure,
} from './seller-oebb-transport.js'
import {
	INVALID_RESPONSE, failureValue, localApiInstant, objectValue, stringValue, validStation,
} from './seller-oebb-values.js'

export type Step<T> = { ok: true, value: T } | DirectFailure

/** One anonymous shop session scoped to the requested leg. */
export interface ShopSession {
	transport: OebbDirectFareResolverOptions['transport']
	accessToken: string
	departure: string
	from: Record<string, unknown>
	to: Record<string, unknown>
	context: OebbExactFareContext
}

export const ok = <T>(value: T): Step<T> => ({ ok: true, value })

export const stepFailure = (code: SellerProviderFailure['code'], retryable = false): DirectFailure =>
	({ ok: false, failure: failureValue(code, retryable) })

const anonymousToken = async (transport: ShopSession['transport']): Promise<Step<string>> => {
	const tokenResult = await requestJson(transport, getRequest(TOKEN_ENDPOINT))
	if (!tokenResult.ok) {
		return tokenResult
	}
	const accessToken = stringValue(objectValue(tokenResult.data)?.access_token)
	return accessToken && accessToken.length >= 100 && accessToken.length <= 4096
		? ok(accessToken)
		: stepFailure(INVALID_RESPONSE)
}

export const openSession = async (
	transport: ShopSession['transport'],
	context: OebbExactFareContext,
): Promise<Step<ShopSession>> => {
	const departure = localApiInstant(context.leg.departure)
	if (!departure || !validStation(context.origin) || !validStation(context.destination)) {
		return stepFailure(INVALID_RESPONSE)
	}
	const token = await anonymousToken(transport)
	if (!token.ok) {
		return token
	}
	const init = await requestRaw(transport, postRequest(INIT_ENDPOINT, {}, token.value))
	if (!init.ok) {
		return init
	}
	return ok({
		transport,
		accessToken: token.value,
		departure,
		from: stationPayload(context.origin),
		to: stationPayload(context.destination),
		context,
	})
}
