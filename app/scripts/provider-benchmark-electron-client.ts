import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import type { Transport } from '../src/lib/types.js'
import {
	JsonLineReader, endChildProcess, parseJsonObjectLine, writeJsonRequest,
} from './provider-benchmark-electron-client-lines.js'

export interface ElectronTransportBridge {
	transport: Transport
	userAgent: Promise<string>
	close (): Promise<void>
}

interface PendingRequest {
	resolve: (value: { status: number, body: string }) => void
	reject: (error: Error) => void
}

const INVALID_RESPONSE = 'Invalid Electron benchmark response'
const MAX_USER_AGENT_LENGTH = 512
const STDERR_TAIL_LENGTH = 2000
const CLOSE_TIMEOUT_MS = 5000

const readyUserAgent = (response: Record<string, unknown>): string | null => {
	const { kind, userAgent } = response
	if (kind !== 'ready' || typeof userAgent !== 'string') {
		return null
	}
	return userAgent.length > 0 && userAgent.length <= MAX_USER_AGENT_LENGTH ? userAgent : null
}

const settleRequest = (request: PendingRequest, response: Record<string, unknown>): void => {
	if (typeof response.error === 'string') {
		request.reject(new Error(response.error))
	} else if (Number.isSafeInteger(response.status) && typeof response.body === 'string') {
		request.resolve({ status: response.status as number, body: response.body })
	} else {
		request.reject(new Error(INVALID_RESPONSE))
	}
}

/** One Electron child process speaking the JSON-lines benchmark protocol. */
class ElectronBridgeConnection {
	private readonly pending = new Map<string, PendingRequest>()
	private readonly reader = new JsonLineReader(line => this.handleLine(line))
	private stderr = ''
	private closed = false
	private resolveUserAgent: (value: string) => void = () => undefined
	private rejectUserAgent: (error: Error) => void = () => undefined
	readonly userAgent: Promise<string>

	constructor (private readonly child: ChildProcessWithoutNullStreams) {
		this.userAgent = new Promise<string>((resolveAgent, rejectAgent) => {
			this.resolveUserAgent = resolveAgent
			this.rejectUserAgent = rejectAgent
		})
		child.stderr.setEncoding('utf8')
		child.stderr.on('data', chunk => {
			this.stderr = `${this.stderr}${chunk}`.slice(-STDERR_TAIL_LENGTH)
		})
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', chunk => this.reader.push(String(chunk)))
		child.on('error', error => this.fail(error.message))
		child.on('exit', code => {
			if (!this.closed && code !== 0) {
				this.fail(`Electron benchmark transport exited ${code}: ${this.stderr}`)
			}
			this.closed = true
		})
	}

	private fail (message: string): void {
		this.closed = true
		for (const request of this.pending.values()) {
			request.reject(new Error(message))
		}
		this.pending.clear()
		this.rejectUserAgent(new Error(message))
	}

	private handleLine (line: string): void {
		const response = parseJsonObjectLine(line)
		if (!response) {
			this.fail(INVALID_RESPONSE)
			return
		}
		const userAgent = readyUserAgent(response)
		if (userAgent !== null) {
			this.resolveUserAgent(userAgent)
			return
		}
		const id = typeof response.id === 'string' ? response.id : ''
		const request = this.pending.get(id)
		if (!request) {
			return
		}
		this.pending.delete(id)
		settleRequest(request, response)
	}

	readonly transport: Transport = request => new Promise((resolveRequest, reject) => {
		if (this.closed || !this.child.stdin.writable) {
			reject(new Error('Electron benchmark transport closed'))
			return
		}
		const id = randomBytes(16).toString('hex')
		writeJsonRequest(this.child, this.pending, id, { resolve: resolveRequest, reject }, { id, request })
	})

	async close (): Promise<void> {
		if (this.closed) {
			return
		}
		await endChildProcess(this.child, CLOSE_TIMEOUT_MS)
	}
}

/** Persistent JSON-lines bridge to Electron's native Chromium session.fetch. */
export const createElectronOebbTransport = (
	appRoot: string,
	scriptDirectory: string,
	mode: 'oebb' | 'pkp' = 'oebb',
): ElectronTransportBridge => {
	const executable = resolve(appRoot, 'node_modules/.bin/electron')
	const bridgeScript = resolve(scriptDirectory, 'provider-benchmark-electron-bridge.mjs')
	const child = spawn(executable, [bridgeScript, mode], {
		cwd: appRoot,
		stdio: ['pipe', 'pipe', 'pipe'],
		env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
	})
	const connection = new ElectronBridgeConnection(child)
	return {
		userAgent: connection.userAgent,
		transport: connection.transport,
		close: () => connection.close(),
	}
}
