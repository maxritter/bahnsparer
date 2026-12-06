import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import {
	JsonLineReader, endChildProcess, parseJsonObjectLine, writeJsonRequest,
} from './provider-benchmark-electron-client-lines.js'

type CdBrowserEventName = 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview'
type CdBrowserEvent = { id?: string, url?: string, detail?: Record<string, unknown> }

const safeUrl = (value: string | undefined): string => {
	if (!value) {
		return ''
	}
	try {
		const url = new URL(value)
		const path = url.pathname.replaceAll(
			/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig,
			'{guid}',
		)
		const query = url.search ? `?${[...url.searchParams.keys()].join('&')}` : ''
		return `${url.origin}${path}${query}`
	} catch {
		return 'invalid-url'
	}
}

interface PendingCommand {
	resolve: (value: unknown) => void
	reject: (error: Error) => void
}

export interface ElectronCdBrowserBridge {
	client: SellerCheckoutBrowserClient
	close (): Promise<void>
}

class ElectronCdBrowserClient implements SellerCheckoutBrowserClient {
	readonly #command: (kind: string, detail?: Record<string, unknown>) => Promise<unknown>
	readonly #listeners = new Map<CdBrowserEventName, Set<(event: CdBrowserEvent) => void>>()

	constructor (command: (kind: string, detail?: Record<string, unknown>) => Promise<unknown>) {
		this.#command = command
	}

	emit (eventName: CdBrowserEventName, event: CdBrowserEvent): void {
		for (const listener of this.#listeners.get(eventName) ?? []) {
			listener(event)
		}
	}

	async openWebView (options: {
		url: string
		hidden: boolean
		persistWebViewData: boolean
		openBlankTargetInWebView: boolean
	}): Promise<{ id: string }> {
		const value = await this.#command('open', { options })
		if (!value || typeof value !== 'object' || Array.isArray(value) ||
			typeof (value as Record<string, unknown>).id !== 'string') {
			throw new Error('Invalid CD benchmark browser identifier')
		}
		return { id: (value as { id: string }).id }
	}

	async executeScript (options: { id: string, code: string }): Promise<void> {
		await this.#command('executeScript', { browserId: options.id, code: options.code })
	}

	async show (): Promise<void> {
		throw new Error('CD benchmark browser cannot be shown')
	}

	async close (options: { id: string }): Promise<unknown> {
		return this.#command('close', { browserId: options.id })
	}

	addListener (
		eventName: 'urlChangeEvent' | 'closeEvent',
		listener: (event: { id?: string, url: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'browserPageLoaded',
		listener: (event: { id?: string, url?: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'messageFromWebview',
		listener: (event: { id?: string, detail?: Record<string, unknown> }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: CdBrowserEventName,
		listener: (event: never) => void,
	): Promise<PluginListenerHandle> {
		const listeners = this.#listeners.get(eventName) ?? new Set()
		listeners.add(listener as (event: CdBrowserEvent) => void)
		this.#listeners.set(eventName, listeners)
		return Promise.resolve({
			remove: async () => {
				listeners.delete(listener as (event: CdBrowserEvent) => void)
			},
		})
	}
}

const INVALID_RESPONSE = 'Invalid CD benchmark browser response'
const STDERR_TAIL_LENGTH = 4000
const CLOSE_TIMEOUT_MS = 5000
const EVENT_NAMES: ReadonlySet<string> = new Set<CdBrowserEventName>([
	'urlChangeEvent', 'browserPageLoaded', 'closeEvent', 'messageFromWebview',
])

const objectRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const browserEvent = (
	message: Record<string, unknown>,
): { eventName: CdBrowserEventName, event: CdBrowserEvent } | null => {
	const { eventName, event } = message
	if (message.kind !== 'event' || typeof eventName !== 'string' || !objectRecord(event)) {
		return null
	}
	return EVENT_NAMES.has(eventName)
		? { eventName: eventName as CdBrowserEventName, event: event as CdBrowserEvent }
		: null
}

const traceSuffix = (value: unknown): string => typeof value === 'string' ? ` ${value}` : ''

const traceEvent = (eventName: CdBrowserEventName, event: CdBrowserEvent): void => {
	const kind = traceSuffix(event.detail?.kind)
	const error = traceSuffix(event.detail?.message)
	const url = event.url ? ` ${safeUrl(event.url)}` : ''
	process.stdout.write(`[cd-browser] ${eventName}${url}${kind}${error}\n`)
}

/** One Electron child process speaking the CD browser JSON-lines protocol. */
class CdBridgeConnection {
	private readonly pending = new Map<string, PendingCommand>()
	private readonly reader = new JsonLineReader(line => this.handleLine(line))
	private stderr = ''
	private closed = false
	private closing = false
	private readySettled = false
	private resolveReady: () => void = () => undefined
	private rejectReady: (error: Error) => void = () => undefined
	private readonly ready: Promise<void>
	readonly client: ElectronCdBrowserClient

	constructor (
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly trace: boolean,
	) {
		this.ready = new Promise<void>((resolveBridge, rejectBridge) => {
			this.resolveReady = resolveBridge
			this.rejectReady = rejectBridge
		})
		this.client = new ElectronCdBrowserClient((kind, detail) => this.command(kind, detail))
		child.stderr.setEncoding('utf8')
		child.stderr.on('data', chunk => {
			this.stderr = `${this.stderr}${chunk}`.slice(-STDERR_TAIL_LENGTH)
		})
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', chunk => this.reader.push(String(chunk)))
		child.on('error', error => this.fail(error.message))
		child.on('exit', code => {
			if (!this.closed && !this.closing) {
				this.fail(`CD benchmark browser exited ${code}: ${this.stderr}`)
				return
			}
			this.closed = true
		})
	}

	private fail (message: string): void {
		if (this.closed) {
			return
		}
		this.closed = true
		const error = new Error(message)
		for (const request of this.pending.values()) {
			request.reject(error)
		}
		this.pending.clear()
		if (!this.readySettled) {
			this.rejectReady(error)
		}
	}

	private handleLine (line: string): void {
		const message = parseJsonObjectLine(line)
		if (!message) {
			this.fail(INVALID_RESPONSE)
			return
		}
		if (message.kind === 'ready') {
			this.markReady()
			return
		}
		if (message.kind === 'diagnostic' && this.trace) {
			process.stdout.write(`[cd-browser-diagnostic] ${JSON.stringify(message.diagnostic)}\n`)
			return
		}
		const event = browserEvent(message)
		if (event) {
			if (this.trace) {
				traceEvent(event.eventName, event.event)
			}
			this.client.emit(event.eventName, event.event)
			return
		}
		if (message.kind === 'response' && typeof message.id === 'string') {
			this.settle(message.id, message)
		}
	}

	private markReady (): void {
		if (!this.readySettled) {
			this.readySettled = true
			this.resolveReady()
		}
	}

	private settle (id: string, message: Record<string, unknown>): void {
		const request = this.pending.get(id)
		if (!request) {
			return
		}
		this.pending.delete(id)
		if (typeof message.error === 'string') {
			request.reject(new Error(message.error))
		} else {
			request.resolve(message.result)
		}
	}

	async command (kind: string, detail: Record<string, unknown> = {}): Promise<unknown> {
		await this.ready
		if (this.closed || !this.child.stdin.writable) {
			throw new Error('CD benchmark browser is closed')
		}
		return new Promise((resolveCommand, reject) => {
			const id = randomBytes(16).toString('hex')
			writeJsonRequest(this.child, this.pending, id, { resolve: resolveCommand, reject }, { id, kind, ...detail })
		})
	}

	async close (): Promise<void> {
		if (this.closed) {
			return
		}
		this.closing = true
		await this.command('shutdown').catch(() => undefined)
		if (this.closed) {
			return
		}
		await endChildProcess(this.child, CLOSE_TIMEOUT_MS)
	}
}

/** Isolated JSON-lines bridge to one-use hidden Electron CD browser sessions. */
export const createElectronCdBrowserBridge = (
	appRoot: string,
	scriptDirectory: string,
	options: { trace?: boolean } = {},
): ElectronCdBrowserBridge => {
	const executable = resolve(appRoot, 'node_modules/.bin/electron')
	const bridgeScript = resolve(scriptDirectory, 'provider-benchmark-cd-bridge.mjs')
	const child = spawn(executable, [bridgeScript, ...(options.trace ? ['--trace'] : [])], {
		cwd: appRoot,
		stdio: ['pipe', 'pipe', 'pipe'],
		env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
	})
	const connection = new CdBridgeConnection(child, Boolean(options.trace))
	return {
		client: connection.client,
		close: () => connection.close(),
	}
}
