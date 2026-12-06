import { delay, plainObject } from './provider-benchmark-android-http-client-device.js'

export const CDP_TIMEOUT_MS = 45_000
const MAX_CDP_MESSAGE_BYTES = 8 * 1024 * 1024
const CONNECT_TIMEOUT_MS = 5000
const CLOSE_GRACE_MS = 3000
const INVALID_MESSAGE = Symbol('invalid CDP message')

interface CdpResponse {
	id?: number
	result?: Record<string, unknown>
	error?: unknown
}

interface CdpPending {
	resolve: (value: Record<string, unknown>) => void
	reject: (error: Error) => void
	timer: ReturnType<typeof setTimeout>
}

/** Parsed JSON for a bounded text frame; INVALID_MESSAGE for oversized, binary or malformed frames. */
const parseCdpMessage = (data: unknown): unknown => {
	if (typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > MAX_CDP_MESSAGE_BYTES) {
		return INVALID_MESSAGE
	}
	try {
		return JSON.parse(data) as unknown
	} catch {
		return INVALID_MESSAGE
	}
}

const waitForOpen = (socket: WebSocket): Promise<void> => new Promise<void>((resolveOpen, reject) => {
	let settled = false
	const fail = (message: string): void => {
		if (settled) {
			return
		}
		settled = true
		clearTimeout(timer)
		socket.close()
		reject(new Error(message))
	}
	const timer = setTimeout(() => fail('Android WebView debugger connection timed out'), CONNECT_TIMEOUT_MS)
	socket.addEventListener('open', () => {
		if (settled) {
			return
		}
		settled = true
		clearTimeout(timer)
		resolveOpen()
	}, { once: true })
	socket.addEventListener('error', () => {
		fail('Android WebView debugger connection failed')
	}, {
		once: true,
	})
})

/** Minimal Chrome DevTools Protocol client for one forwarded Android WebView page. */
export class CdpClient {
	readonly #socket: WebSocket
	readonly #pending = new Map<number, CdpPending>()
	readonly #eventListeners = new Set<(method: string, params: Record<string, unknown>) => void>()
	readonly #closeListeners = new Set<() => void>()
	#nextId = 1
	#closed = false

	private constructor (socket: WebSocket) {
		this.#socket = socket
		socket.addEventListener('message', event => {
			this.#message(event)
		})
		socket.addEventListener('error', () => {
			this.#fail('Android WebView debugger failed')
		})
		socket.addEventListener('close', () => {
			this.#fail('Android WebView debugger closed')
		})
	}

	static async connect (url: string): Promise<CdpClient> {
		const socket = new WebSocket(url)
		await waitForOpen(socket)
		return new CdpClient(socket)
	}

	#fail (message: string): void {
		if (this.#closed) {
			return
		}
		this.#closed = true
		for (const pending of this.#pending.values()) {
			clearTimeout(pending.timer)
			pending.reject(new Error(message))
		}
		this.#pending.clear()
		for (const listener of this.#closeListeners) {
			listener()
		}
		this.#closeListeners.clear()
		this.#eventListeners.clear()
	}

	#message (event: MessageEvent): void {
		const value = parseCdpMessage(event.data)
		if (value === INVALID_MESSAGE) {
			this.#fail('Android WebView debugger response is invalid')
			return
		}
		if (!plainObject(value)) {
			return
		}
		if (Number.isSafeInteger(value.id)) {
			this.#settle(value.id as number, value as CdpResponse)
		} else {
			this.#dispatchEvent(value)
		}
	}

	#dispatchEvent (value: Record<string, unknown>): void {
		if (typeof value.method !== 'string' || !plainObject(value.params)) {
			return
		}
		for (const listener of this.#eventListeners) {
			listener(value.method, value.params)
		}
	}

	#settle (id: number, response: CdpResponse): void {
		const pending = this.#pending.get(id)
		if (!pending) {
			return
		}
		this.#pending.delete(id)
		clearTimeout(pending.timer)
		if (response.error || !plainObject(response.result)) {
			pending.reject(new Error('Android WebView debugger command failed'))
			return
		}
		pending.resolve(response.result)
	}

	onEvent (listener: (method: string, params: Record<string, unknown>) => void): () => void {
		if (this.#closed) {
			return () => undefined
		}
		this.#eventListeners.add(listener)
		return () => {
			this.#eventListeners.delete(listener)
		}
	}

	onClose (listener: () => void): () => void {
		if (this.#closed) {
			listener()
			return () => undefined
		}
		this.#closeListeners.add(listener)
		return () => {
			this.#closeListeners.delete(listener)
		}
	}

	command (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
		if (this.#closed || this.#socket.readyState !== WebSocket.OPEN) {
			return Promise.reject(new Error('Android WebView debugger is closed'))
		}
		const id = this.#nextId
		this.#nextId += 1
		return new Promise((resolveCommand, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id)
				reject(new Error('Android WebView debugger command timed out'))
			}, CDP_TIMEOUT_MS)
			this.#pending.set(id, { resolve: resolveCommand, reject, timer })
			try {
				this.#socket.send(JSON.stringify({ id, method, params }))
			} catch {
				clearTimeout(timer)
				this.#pending.delete(id)
				reject(new Error('Android WebView debugger command could not be sent'))
			}
		})
	}

	async close (): Promise<void> {
		if (this.#closed) {
			return
		}
		const closed = new Promise<void>(resolveClosed => {
			this.#socket.addEventListener('close', () => resolveClosed(), { once: true })
		})
		this.#socket.close(1000, 'benchmark complete')
		await Promise.race([closed, delay(CLOSE_GRACE_MS)])
		this.#fail('Android WebView debugger closed')
	}
}

/** Evaluate an expression in the page and require a string result. */
export const evaluatedString = async (client: CdpClient, expression: string): Promise<string> => {
	const response = await client.command('Runtime.evaluate', {
		expression,
		awaitPromise: true,
		returnByValue: true,
		timeout: CDP_TIMEOUT_MS,
	})
	const result = plainObject(response.result) ? response.result : null
	if (response.exceptionDetails || result?.type !== 'string' || typeof result.value !== 'string') {
		throw new Error('Android WebView evaluation failed')
	}
	return result.value
}
