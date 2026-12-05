import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import type { Transport } from '../src/lib/types.js'

export interface ElectronTransportBridge {
	transport: Transport
	userAgent: Promise<string>
	close (): Promise<void>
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
	const pending = new Map<string, {
		resolve: (value: { status: number, body: string }) => void
		reject: (error: Error) => void
	}>()
	let output = ''
	let stderr = ''
	let closed = false
	let resolveUserAgent!: (value: string) => void
	let rejectUserAgent!: (error: Error) => void
	const userAgent = new Promise<string>((resolveAgent, rejectAgent) => {
		resolveUserAgent = resolveAgent
		rejectUserAgent = rejectAgent
	})
	const fail = (message: string): void => {
		closed = true
		for (const request of pending.values()) request.reject(new Error(message))
		pending.clear()
		rejectUserAgent(new Error(message))
	}
	child.stderr.setEncoding('utf8')
	child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-2_000) })
	child.stdout.setEncoding('utf8')
	child.stdout.on('data', chunk => {
		output += chunk
		for (;;) {
			const newline = output.indexOf('\n')
			if (newline < 0) break
			const line = output.slice(0, newline)
			output = output.slice(newline + 1)
			let value: unknown
			try { value = JSON.parse(line) } catch { fail('Invalid Electron benchmark response'); continue }
			if (typeof value !== 'object' || value === null || Array.isArray(value)) {
				fail('Invalid Electron benchmark response')
				continue
			}
			const response = value as Record<string, unknown>
			if (response.kind === 'ready' && typeof response.userAgent === 'string' &&
				response.userAgent.length > 0 && response.userAgent.length <= 512) {
				resolveUserAgent(response.userAgent)
				continue
			}
			const id = typeof response.id === 'string' ? response.id : ''
			const request = pending.get(id)
			if (!request) continue
			pending.delete(id)
			if (typeof response.error === 'string') request.reject(new Error(response.error))
			else if (Number.isSafeInteger(response.status) && typeof response.body === 'string') {
				request.resolve({ status: response.status as number, body: response.body })
			} else request.reject(new Error('Invalid Electron benchmark response'))
		}
	})
	child.on('error', error => fail(error.message))
	child.on('exit', code => {
		if (!closed && code !== 0) fail(`Electron benchmark transport exited ${code}: ${stderr}`)
		closed = true
	})
	return {
		userAgent,
		transport: request => new Promise((resolveRequest, reject) => {
			if (closed || !child.stdin.writable) { reject(new Error('Electron benchmark transport closed')); return }
			const id = randomBytes(16).toString('hex')
			pending.set(id, { resolve: resolveRequest, reject })
			child.stdin.write(`${JSON.stringify({ id, request })}\n`, error => {
				if (!error) return
				pending.delete(id)
				reject(error)
			})
		}),
		close: () => new Promise(resolveClose => {
			if (closed) { resolveClose(); return }
			const timer = setTimeout(() => {
				child.kill('SIGTERM')
				resolveClose()
			}, 5_000)
			child.once('exit', () => {
				clearTimeout(timer)
				resolveClose()
			})
			child.stdin.end()
		}),
	}
}
