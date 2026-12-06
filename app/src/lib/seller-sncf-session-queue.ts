import type { SncfApiSession, SncfApiSessionFactory } from './seller-sncf.js'
import type { TransportRequest, TransportResponse } from './types.js'

const ignore = (): undefined => undefined

/** Requests that run strictly one after another; a failed request never blocks the next one. */
export interface RequestQueue {
	request (request: TransportRequest): Promise<TransportResponse>
	/** Settles once every request queued so far has settled. */
	idle (): Promise<void>
}

export const createRequestQueue = (
	run: (request: TransportRequest) => Promise<TransportResponse>,
): RequestQueue => {
	let queue = Promise.resolve()
	return {
		request (request) {
			const pending = queue.then(() => run(request))
			queue = pending.then(ignore, ignore)
			return pending
		},
		idle: () => queue,
	}
}

/** Create sessions one at a time, in call order, even when an earlier creation fails. */
export const serializedSessionFactory = (
	create: () => Promise<SncfApiSession>,
): SncfApiSessionFactory => {
	let factoryQueue = Promise.resolve()
	return {
		createSession (): Promise<SncfApiSession> {
			const creating = factoryQueue.then(() => create())
			factoryQueue = creating.then(ignore, ignore)
			return creating
		},
	}
}

/** Serialized factory that closes the previous session before opening its replacement. */
export const replacingSessionFactory = (
	open: () => Promise<SncfApiSession>,
): SncfApiSessionFactory => {
	let active: SncfApiSession | null = null
	return serializedSessionFactory(async () => {
		if (active) {
			await active.close().catch(ignore)
		}
		active = await open()
		return active
	})
}

/** Close a session and ignore its close failure. */
export const closeQuietly = async (session: SncfApiSession): Promise<void> => {
	await session.close().catch(ignore)
}
