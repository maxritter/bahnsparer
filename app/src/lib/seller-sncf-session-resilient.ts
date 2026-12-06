import type { SncfApiSession, SncfApiSessionFactory } from './seller-sncf.js'
import { exactBffRequest } from './seller-sncf-session-bff.js'
import {
	closeQuietly, createRequestQueue, serializedSessionFactory, type RequestQueue,
} from './seller-sncf-session-queue.js'
import type { TransportRequest, TransportResponse } from './types.js'

export interface SncfResilientApiSessionFactoryOptions {
	direct: SncfApiSessionFactory
	sameOrigin: SncfApiSessionFactory
}

/** Thrown when the direct platform transport itself fails, so the browser fallback may help. */
export class SncfDirectUnavailableError extends Error {}

export const directAccessFailure = (response: TransportResponse): boolean =>
	response.status === 401 || response.status === 403

const directTransportFailure = (error: unknown): boolean =>
	error instanceof SncfDirectUnavailableError

const sessionInMode = async (
	factory: SncfApiSessionFactory,
	mode: SncfApiSession['mode'],
	invalidModeMessage: string,
): Promise<SncfApiSession> => {
	const session = await factory.createSession()
	if (session.mode === mode) {
		return session
	}
	await closeQuietly(session)
	throw new Error(invalidModeMessage)
}

const openSameOriginSession = (factory: SncfApiSessionFactory): Promise<SncfApiSession> =>
	sessionInMode(factory, 'same-origin-browser', 'Invalid SNCF same-origin session mode')

const openDirectSession = (factory: SncfApiSessionFactory): Promise<SncfApiSession> =>
	sessionInMode(factory, 'fingerprinted-direct', 'Invalid SNCF direct session mode')

interface ResilientSessionOptions {
	initial: SncfApiSession
	/** Open the same-origin replacement and remember that mode for later sessions. */
	reopen (): Promise<SncfApiSession>
	onClose (session: SncfApiSession): void
}

/** A session that switches once from the direct API to the same-origin browser on rejection. */
class ResilientSncfSession implements SncfApiSession {
	private current: SncfApiSession
	private closed = false
	private switched: boolean
	private readonly queue: RequestQueue
	private readonly options: ResilientSessionOptions

	constructor (options: ResilientSessionOptions) {
		this.options = options
		this.current = options.initial
		this.switched = options.initial.mode === 'same-origin-browser'
		this.queue = createRequestQueue(request => this.run(request))
	}

	get mode (): SncfApiSession['mode'] {
		return this.current.mode
	}

	get expiresAt (): number | undefined {
		return this.current.expiresAt
	}

	request (request: TransportRequest): Promise<TransportResponse> {
		return this.queue.request(request)
	}

	async close (): Promise<void> {
		if (this.closed) {
			return
		}
		this.closed = true
		await this.queue.idle()
		try {
			await this.current.close()
		} finally {
			this.options.onClose(this)
		}
	}

	private async switchToSameOrigin (): Promise<void> {
		if (this.switched) {
			return
		}
		await closeQuietly(this.current)
		this.current = await this.options.reopen()
		this.switched = true
	}

	private async retryOnSameOrigin (request: TransportRequest): Promise<TransportResponse> {
		await this.switchToSameOrigin()
		return this.current.request(request)
	}

	private async requestWithAccessFallback (request: TransportRequest): Promise<TransportResponse> {
		const response = await this.current.request(request)
		if (!this.switched && directAccessFailure(response)) {
			return this.retryOnSameOrigin(request)
		}
		return response
	}

	private async run (request: TransportRequest): Promise<TransportResponse> {
		if (this.closed) {
			throw new Error('SNCF session expired')
		}
		exactBffRequest(request)
		try {
			return await this.requestWithAccessFallback(request)
		} catch (error) {
			if (this.switched || !directTransportFailure(error)) {
				throw error
			}
			return this.retryOnSameOrigin(request)
		}
	}
}

/** Prefer the direct API, then remember one same-origin fallback after TLS or access rejection. */
export const createSncfResilientApiSessionFactory = ({
	direct,
	sameOrigin,
}: SncfResilientApiSessionFactoryOptions): SncfApiSessionFactory => {
	let preferSameOrigin = false
	let active: SncfApiSession | null = null
	const reopen = async (): Promise<SncfApiSession> => {
		const session = await openSameOriginSession(sameOrigin)
		preferSameOrigin = true
		return session
	}
	const open = async (): Promise<SncfApiSession> => {
		if (preferSameOrigin) {
			return openSameOriginSession(sameOrigin)
		}
		try {
			return await openDirectSession(direct)
		} catch (error) {
			if (!directTransportFailure(error)) {
				throw error
			}
			return reopen()
		}
	}
	const onClose = (session: SncfApiSession): void => {
		if (active === session) {
			active = null
		}
	}
	return serializedSessionFactory(async () => {
		const previous = active
		active = null
		if (previous) {
			await closeQuietly(previous)
		}
		const session = new ResilientSncfSession({ initial: await open(), reopen, onClose })
		active = session
		return session
	})
}
