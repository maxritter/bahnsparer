import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import { SNCF_ORIGIN, validResponse } from './seller-sncf-session-bff.js'
import type { TransportResponse } from './types.js'

const RESPONSE_KIND = 'bahnsparer-sncf-session-response'
const INVALID_BROWSER_RESPONSE = 'Invalid SNCF browser response'
const WARM_PATHS = new Set(['/en-en', '/en-en/'])

export interface PendingBrowserRequest {
	id: string
	resolve: (response: TransportResponse) => void
	reject: (error: Error) => void
	timer: ReturnType<typeof setTimeout>
}

/** Mutable state shared by one hidden SNCF browser session and its listeners. */
export interface BrowserSessionState {
	activeId: string | null
	currentUrl: string
	closed: boolean
	pending: PendingBrowserRequest | null
	readonly handles: PluginListenerHandle[]
}

export type BrowserMessageEvent = { id?: string, detail?: Record<string, unknown> }

const hasNoCredentialsOrQuery = (url: URL): boolean =>
	url.username === '' && url.password === '' && url.search === '' && url.hash === ''

/** Only the bare SNCF Connect English home page may host the hidden fetch. */
export const warmUrl = (value: string): boolean => {
	try {
		const parsed = new URL(value)
		return parsed.origin === SNCF_ORIGIN && hasNoCredentialsOrQuery(parsed) && WARM_PATHS.has(parsed.pathname)
	} catch {
		return false
	}
}

/** True when an event names a different browser than the one this session opened. */
export const isForeignBrowser = (state: BrowserSessionState, id: string | undefined): boolean =>
	state.activeId !== null && id !== undefined && id !== state.activeId

const rejectPending = (state: BrowserSessionState, message: string): void => {
	const current = state.pending
	state.pending = null
	if (!current) {
		return
	}
	clearTimeout(current.timer)
	current.reject(new Error(message))
}

/** Close the session once: fail its pending request, drop listeners and optionally the hidden view. */
export const destroyBrowserSession = async (
	state: BrowserSessionState,
	client: SellerCheckoutBrowserClient,
	closeView: boolean,
): Promise<void> => {
	if (state.closed) {
		return
	}
	state.closed = true
	rejectPending(state, 'SNCF browser session closed')
	await Promise.all(state.handles.splice(0).map(handle => handle.remove().catch(() => undefined)))
	if (closeView && state.activeId) {
		await client.close({ id: state.activeId }).catch(() => undefined)
	}
	state.activeId = null
}

const detailAnswers = (
	detail: Record<string, unknown> | undefined,
	channel: string,
	requestId: string,
): detail is Record<string, unknown> =>
	detail?.providerId === 'sncf' && detail.channel === channel && detail.requestId === requestId

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value)

const settleBrowserResponse = (pending: PendingBrowserRequest, detail: Record<string, unknown>): void => {
	const { status, body } = detail
	if (detail.kind !== RESPONSE_KIND || !isSafeInteger(status) || typeof body !== 'string') {
		pending.reject(new Error(INVALID_BROWSER_RESPONSE))
		return
	}
	try {
		pending.resolve(validResponse({ status, body }))
	} catch (error) {
		pending.reject(error instanceof Error ? error : new Error(INVALID_BROWSER_RESPONSE))
	}
}

/** Settle the pending request from its own signed page message; ignore every other message. */
export const handleBrowserMessage = (
	state: BrowserSessionState,
	channel: string,
	event: BrowserMessageEvent,
): void => {
	const current = state.pending
	if (!state.activeId || isForeignBrowser(state, event.id) || !current) {
		return
	}
	if (!detailAnswers(event.detail, channel, current.id)) {
		return
	}
	state.pending = null
	clearTimeout(current.timer)
	settleBrowserResponse(current, event.detail)
}
