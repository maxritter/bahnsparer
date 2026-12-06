import { createInterface } from 'node:readline'
import { app, session } from 'electron'
import { validateDbRequest } from '../desktop/security.mjs'

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
// One stalled provider answer must not hold the whole benchmark; it is
// reported as that request's error like any other failure. No retry: the
// benchmark measures what one request does.
const REQUEST_TIMEOUT_MS = 30_000
const mode = process.argv[2] === 'pkp' ? 'pkp' : 'oebb'
const ALLOWED_HOST = mode === 'pkp' ? 'api-gateway.intercity.pl' : 'shop.oebbtickets.at'

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const main = async () => {
	await app.whenReady()
	const transportSession = session.fromPartition(`bahnsparer-benchmark-${mode}-${process.pid}`, { cache: false })
	transportSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
	transportSession.setPermissionCheckHandler(() => false)
	send({ kind: 'ready', userAgent: transportSession.getUserAgent() })
	const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
	for await (const line of input) {
		let id = ''
		try {
			const value = JSON.parse(line)
			id = typeof value?.id === 'string' ? value.id : ''
			if (!/^[a-f0-9]{32}$/.test(id)) {
				throw new Error('invalid benchmark request id')
			}
			const request = validateDbRequest(value.request)
			if (new URL(request.url).hostname !== ALLOWED_HOST) {
				throw new Error('benchmark host is not allowed')
			}
			const response = await transportSession.fetch(request.url, {
				method: request.method,
				headers: request.headers,
				body: request.body ?? undefined,
				redirect: 'error',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			})
			const body = Buffer.from(await response.arrayBuffer())
			if (body.byteLength > MAX_RESPONSE_BYTES) {
				throw new Error('benchmark response is too large')
			}
			send({ id, status: response.status, body: body.toString('utf8') })
		} catch (error) {
			send({ id, error: error instanceof Error ? error.message.slice(0, 240) : 'request failed' })
		}
	}
	await Promise.allSettled([
		transportSession.clearStorageData(), transportSession.clearCache(), transportSession.clearAuthCache(),
	])
	app.quit()
}

void main().catch(error => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
	app.exit(1)
})
