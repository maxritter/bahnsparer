import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'

type CdBrowserEventName = 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview'
type CdBrowserEvent = { id?: string, url?: string, detail?: Record<string, unknown> }

const safeUrl = (value: string | undefined): string => {
	if (!value) return ''
	try {
		const url = new URL(value)
		const path = url.pathname.replace(
			/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig,
			'{guid}',
		)
		return `${url.origin}${path}${url.search ? `?${[...url.searchParams.keys()].join('&')}` : ''}`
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
		for (const listener of this.#listeners.get(eventName) ?? []) listener(event)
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
			remove: async () => { listeners.delete(listener as (event: CdBrowserEvent) => void) },
		})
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
	const pending = new Map<string, PendingCommand>()
	let output = ''
	let stderr = ''
	let closed = false
	let closing = false
	let readySettled = false
	let resolveReady!: () => void
	let rejectReady!: (error: Error) => void
	const ready = new Promise<void>((resolveBridge, rejectBridge) => {
		resolveReady = resolveBridge
		rejectReady = rejectBridge
	})
	let client: ElectronCdBrowserClient
	const fail = (message: string): void => {
		if (closed) return
		closed = true
		const error = new Error(message)
		for (const request of pending.values()) request.reject(error)
		pending.clear()
		if (!readySettled) rejectReady(error)
	}
	child.stderr.setEncoding('utf8')
	child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4_000) })
	child.stdout.setEncoding('utf8')
	child.stdout.on('data', chunk => {
		output += chunk
		for (;;) {
			const newline = output.indexOf('\n')
			if (newline < 0) break
			const line = output.slice(0, newline)
			output = output.slice(newline + 1)
			let value: unknown
			try { value = JSON.parse(line) } catch { fail('Invalid CD benchmark browser response'); continue }
			if (!value || typeof value !== 'object' || Array.isArray(value)) {
				fail('Invalid CD benchmark browser response')
				continue
			}
			const message = value as Record<string, unknown>
			if (message.kind === 'ready') {
				if (!readySettled) {
					readySettled = true
					resolveReady()
				}
				continue
			}
			if (message.kind === 'diagnostic' && options.trace) {
				process.stdout.write(`[cd-browser-diagnostic] ${JSON.stringify(message.diagnostic)}\n`)
				continue
			}
			if (message.kind === 'event' && typeof message.eventName === 'string' &&
				message.event && typeof message.event === 'object' && !Array.isArray(message.event) &&
				['urlChangeEvent', 'browserPageLoaded', 'closeEvent', 'messageFromWebview']
					.includes(message.eventName)) {
				if (options.trace) {
					const event = message.event as CdBrowserEvent
					const kind = typeof event.detail?.kind === 'string' ? ` ${event.detail.kind}` : ''
					const error = typeof event.detail?.message === 'string' ? ` ${event.detail.message}` : ''
					const url = event.url ? ` ${safeUrl(event.url)}` : ''
					process.stdout.write(`[cd-browser] ${message.eventName}${url}${kind}${error}\n`)
				}
				client.emit(message.eventName as CdBrowserEventName, message.event as CdBrowserEvent)
				continue
			}
			if (message.kind !== 'response' || typeof message.id !== 'string') continue
			const request = pending.get(message.id)
			if (!request) continue
			pending.delete(message.id)
			if (typeof message.error === 'string') request.reject(new Error(message.error))
			else request.resolve(message.result)
		}
	})
	child.on('error', error => fail(error.message))
	child.on('exit', code => {
		if (!closed && !closing) {
			fail(`CD benchmark browser exited ${code}: ${stderr}`)
			return
		}
		closed = true
	})
	const command = async (kind: string, detail: Record<string, unknown> = {}): Promise<unknown> => {
		await ready
		if (closed || !child.stdin.writable) throw new Error('CD benchmark browser is closed')
		return new Promise((resolveCommand, reject) => {
			const id = randomBytes(16).toString('hex')
			pending.set(id, { resolve: resolveCommand, reject })
			child.stdin.write(`${JSON.stringify({ id, kind, ...detail })}\n`, error => {
				if (!error) return
				pending.delete(id)
				reject(error)
			})
		})
	}
	client = new ElectronCdBrowserClient(command)
	return {
		client,
		close: async () => {
			if (closed) return
			closing = true
			await command('shutdown').catch(() => undefined)
			if (closed) return
			await new Promise<void>(resolveClose => {
				const timer = setTimeout(() => {
					child.kill('SIGTERM')
					resolveClose()
				}, 5_000)
				child.once('exit', () => {
					clearTimeout(timer)
					resolveClose()
				})
				child.stdin.end()
			})
		},
	}
}
