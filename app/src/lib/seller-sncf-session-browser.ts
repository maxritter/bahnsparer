import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import type { SncfApiSession } from './seller-sncf.js'
import { exactBffRequest } from './seller-sncf-session-bff.js'
import { browserFetchScript } from './seller-sncf-session-browser-script.js'
import {
	destroyBrowserSession, type BrowserSessionState,
} from './seller-sncf-session-browser-state.js'
import { SNCF_WARM_URL, warmUpBrowserSession } from './seller-sncf-session-browser-warmup.js'
import { createRequestQueue } from './seller-sncf-session-queue.js'
import type { TransportRequest, TransportResponse } from './types.js'

const SESSION_TOKEN = /^[a-f0-9]{64}$/
const TOKEN_BYTES = 32

export interface BrowserSessionOptions {
	client: SellerCheckoutBrowserClient
	now: () => number
	randomBytes: (length: number) => Uint8Array
	ttlMs: number
	timeoutMs: number
}

export const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const randomToken = (randomBytes: (length: number) => Uint8Array): string => {
	const bytes = randomBytes(TOKEN_BYTES)
	const token = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
	if (bytes.length !== TOKEN_BYTES || !SESSION_TOKEN.test(token)) {
		throw new Error('Invalid SNCF session token')
	}
	return token
}

interface BrowserRequestScope extends BrowserSessionOptions {
	state: BrowserSessionState
	channel: string
	expiresAt: number
}

/** Run one exact BFF fetch inside the hidden page and wait for its signed reply. */
const runBrowserRequest = async (
	scope: BrowserRequestScope,
	request: TransportRequest,
): Promise<TransportResponse> => {
	const { state } = scope
	const activeId = state.activeId
	if (state.closed || !activeId || scope.expiresAt <= scope.now()) {
		throw new Error('SNCF browser session expired')
	}
	const exact = exactBffRequest(request)
	const requestId = randomToken(scope.randomBytes)
	return new Promise<TransportResponse>((resolve, reject) => {
		const isPending = (): boolean => state.pending?.id === requestId
		const timer = setTimeout(() => {
			if (isPending()) {
				state.pending = null
				reject(new Error('SNCF browser request timed out'))
			}
		}, scope.timeoutMs)
		const failToStart = (error: unknown): void => {
			if (isPending()) {
				state.pending = null
				clearTimeout(timer)
				reject(error instanceof Error ? error : new Error('SNCF browser request failed'))
			}
		}
		state.pending = { id: requestId, resolve, reject, timer }
		void scope.client.executeScript({
			id: activeId,
			code: browserFetchScript(exact, scope.channel, requestId),
		}).catch(failToStart)
	})
}

/** Open a hidden warm SNCF page whose same-origin fetches carry the browser's own cookies. */
export const createBrowserSession = async (options: BrowserSessionOptions): Promise<SncfApiSession> => {
	const { client, now, randomBytes, ttlMs, timeoutMs } = options
	const channel = randomToken(randomBytes)
	const expiresAt = now() + ttlMs
	const state: BrowserSessionState = {
		activeId: null,
		currentUrl: SNCF_WARM_URL,
		closed: false,
		pending: null,
		handles: [],
	}
	const destroy = (closeView: boolean): Promise<void> => destroyBrowserSession(state, client, closeView)
	await warmUpBrowserSession({ state, client, channel, destroy }, timeoutMs)
	const scope: BrowserRequestScope = { ...options, state, channel, expiresAt }
	const queue = createRequestQueue(request => runBrowserRequest(scope, request))
	return {
		mode: 'same-origin-browser',
		expiresAt,
		request: queue.request,
		async close (): Promise<void> {
			await destroy(true)
			await queue.idle()
		},
	}
}
