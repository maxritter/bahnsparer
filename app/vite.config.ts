import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { execFile } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36'
// int.bahn.de is the pricing host; app.services-bahn.de is DB Navigator's Vendo
// backend, which the Bahnhof tab (live board, train-run) talks to; www.bahn.de
// serves the Wagenreihung (vehicle-sequence). All three must be relayable or
// those surfaces are dead in browser dev - they only work on the native build
// otherwise, which is exactly how "Bahnhof funktioniert nicht" slips past a
// device test.
const ALLOWED_REMOTE = new Map<string, {
	paths?: readonly string[], exactPaths?: readonly string[], methods: readonly string[]
}>([
	['int.bahn.de', { paths: ['/web/api/'], methods: ['GET', 'POST'] }],
	['app.services-bahn.de', { paths: ['/mob/'], methods: ['GET', 'POST'] }],
	['www.bahn.de', { paths: ['/web/api/'], methods: ['GET', 'POST'] }],
	['www.cd.cz', { paths: ['/en/spojeni-a-jizdenka/'], methods: ['GET', 'POST'] }],
	['data-api.ecb.europa.eu', { paths: ['/service/data/EXR/'], methods: ['GET'] }],
	['www.ecb.europa.eu', { paths: ['/stats/eurofxref/'], methods: ['GET'] }],
	['api-gateway.intercity.pl', { paths: ['/server/public/endpoint/'], methods: ['POST'] }],
	['graphql.www.sbb.ch', { paths: ['/'], methods: ['POST'] }],
	['shop.sbb.ch', {
		paths: ['/offers/assets/keys/'],
		exactPaths: ['/zvs/offers/ir/api/anonymous/ip/trip-offers'],
		methods: ['GET', 'POST'],
	}],
	['jegy-a.mav.hu', { paths: ['/IK_API_PROD/api/'], methods: ['POST'] }],
	['www.lefrecce.it', {
		exactPaths: [
			'/Channels.Website.BFF.WEB/website/whitelist/enabled',
			'/Channels.Website.BFF.WEB/website/ticket/solutions',
		],
		methods: ['POST'],
	}],
	['shop.oebbtickets.at', {
		paths: [
			'/api/domain/v1/anonymousToken', '/api/domain/v1/initUserData',
			'/api/offer/v2/travelActions', '/api/hafas/v4/timetable',
			'/api/offer/v1/prices', '/api/offer/v6/offers',
		],
		methods: ['GET', 'POST'],
	}],
	['ipws.cdis.cz', { paths: ['/IP.svc/'], methods: ['POST'] }],
	['europeansleeperprod-api.azurewebsites.net', {
		exactPaths: ['/api/search/trains', '/api/search/availability'], methods: ['POST'],
	}],
	['boka.snalltaget.se', { exactPaths: ['/token/v2'], methods: ['GET'] }],
	['apiv2.snalltaget.se', { exactPaths: ['/orientation/searchjourney'], methods: ['POST'] }],
	['global.api.flixbus.com', { paths: ['/search/'], methods: ['GET'] }],
	['westbahn.at', { paths: ['/timetable/'], methods: ['POST'] }],
	['graph.leoexpress.com', { paths: ['/le'], methods: ['POST'] }],
	['govolta.nl', { paths: ['/api/live_calendar'], methods: ['GET'] }],
	['brn-ybus-pubapi.sa.cz', { exactPaths: ['/restapi/routes/search/simple'], methods: ['GET'] }],
])

const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
	const chunks: Buffer[] = []
	req.on('data', c => chunks.push(c as Buffer))
	req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
	req.on('error', reject)
})

const remoteCookies = new Map<string, Map<string, string>>()

const cookieHeader = (hostname: string): string | null => {
	const jar = remoteCookies.get(hostname)
	return jar && jar.size > 0
		? [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
		: null
}

const rememberCookies = (hostname: string, headers: string[]): void => {
	let jar = remoteCookies.get(hostname)
	if (!jar) {
		jar = new Map()
		remoteCookies.set(hostname, jar)
	}
	for (const header of headers) {
		const pair = header.split(';', 1)[0]
		const separator = pair.indexOf('=')
		if (separator <= 0) continue
		const name = pair.slice(0, separator).trim()
		const value = pair.slice(separator + 1).trim()
		if (/max-age=0/i.test(header) || value === '') jar.delete(name)
		else jar.set(name, value)
	}
}

const curl = (url: string, method: string, body: string | null, forward: Record<string, string> = {}) => new Promise<{
	status: number
	body: string
	setCookies: string[]
}>((resolve, reject) => {
	// Forward the caller's own headers - the Vendo host needs its media types +
	// X-App-Version, which the fare API never sent, so a fixed header set left
	// the whole Bahnhof tab broken in browser dev. Keep sensible defaults only
	// for headers the caller did not set.
	const args = ['-s', '--compressed', '-D', '-', '-w', '\n__STATUS__%{http_code}', '--max-time', '30']
	const sent = new Set<string>()
	for (const [key, value] of Object.entries(forward)) {
		if (!key || value == null) continue
		args.push('-H', `${key}: ${value}`)
		sent.add(key.toLowerCase())
	}
	if (!sent.has('accept')) args.push('-H', 'Accept: application/json')
	if (!sent.has('accept-language')) args.push('-H', 'Accept-Language: de')
	if (!sent.has('user-agent')) args.push('-H', `User-Agent: ${UA}`)
	if (method !== 'GET' && method !== 'HEAD') {
		args.push('-X', method)
		if (body !== null) args.push('--data-binary', '@-')
		if (body !== null && !sent.has('content-type')) {
			args.push('-H', 'Content-Type: application/json; charset=UTF-8')
		}
	}
	args.push(url)

	const child = execFile('curl', args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
		if (error) return reject(error)
		const statusIndex = stdout.lastIndexOf('\n__STATUS__')
		const payload = stdout.slice(0, statusIndex)
		let bodyIndex = 0
		const setCookies: string[] = []
		while (payload.slice(bodyIndex).startsWith('HTTP/')) {
			const unixEnd = payload.indexOf('\n\n', bodyIndex)
			const windowsEnd = payload.indexOf('\r\n\r\n', bodyIndex)
			const headerEnd = windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)
				? windowsEnd + 4
				: unixEnd >= 0 ? unixEnd + 2 : -1
			if (headerEnd < 0) break
			for (const line of payload.slice(bodyIndex, headerEnd).split(/\r?\n/)) {
				const match = /^set-cookie:\s*(.+)$/i.exec(line)
				if (match?.[1]) setCookies.push(match[1])
			}
			bodyIndex = headerEnd
		}
		resolve({
			status: Number(stdout.slice(statusIndex + 11)),
			body: payload.slice(bodyIndex),
			setCookies,
		})
	})
	if (method !== 'GET' && method !== 'HEAD' && body !== null) child.stdin?.end(body)
})

// Dev-only. In the browser the app cannot reach DB at all: no endpoint sends
// Access-Control-Allow-Origin, and node's own HTTP client is answered with
// 403 OPS_BLOCKED because of its TLS fingerprint - hence curl. The native
// builds need none of this, which is the entire point of the architecture.
const dbRelay = (): Plugin => ({
	name: 'db-dev-relay',
	configureServer (server) {
		server.middlewares.use('/__db_relay', async (req: IncomingMessage, res: ServerResponse) => {
			const target = new URL(req.url ?? '', 'http://localhost').searchParams.get('url')
			let parsed: URL
			try {
				parsed = new URL(target ?? '')
			} catch {
				res.statusCode = 400
				return res.end('bad url')
			}
			const rule = ALLOWED_REMOTE.get(parsed.hostname)
			const method = req.method ?? 'GET'
			const pathAllowed = rule && (
				rule.paths?.some(path => parsed.pathname.startsWith(path)) ||
				rule.exactPaths?.includes(parsed.pathname)
			)
			const sbbMethodAllowed = parsed.hostname !== 'shop.sbb.ch' || (
				(parsed.pathname.startsWith('/offers/assets/keys/') && method === 'GET') ||
				(parsed.pathname === '/zvs/offers/ir/api/anonymous/ip/trip-offers' && method === 'POST')
			)
			if (parsed.protocol !== 'https:' ||
				!pathAllowed ||
				!rule.methods.includes(method) || !sbbMethodAllowed) {
				res.statusCode = 403
				return res.end(`host not allowed: ${parsed.hostname}`)
			}
			try {
				const body = method !== 'GET' && method !== 'HEAD' ? await readBody(req) : null
				const raw = new URL(req.url ?? '', 'http://localhost').searchParams.get('h')
				let forward: Record<string, string> = {}
				try {
					forward = raw ? JSON.parse(raw) as Record<string, string> : {}
				} catch {
					forward = {}
				}
				const cookies = cookieHeader(parsed.hostname)
				if (cookies) forward.Cookie = cookies
				const upstream = await curl(parsed.toString(), method, body, forward)
				rememberCookies(parsed.hostname, upstream.setCookies)
				res.setHeader('Content-Type', 'application/json; charset=utf-8')
				res.setHeader('x-upstream-status', String(upstream.status))
				res.end(upstream.body)
			} catch (error) {
				res.statusCode = 502
				res.end(String(error))
			}
		})
	},
})

// The only way to look inside an iOS WebView. WKWebView has no CDP, so the
// `webview-devtools-ios` MCP server bridges with chii instead - which works by
// the PAGE loading a script from the server, not by the server attaching to the
// page. See `bahnsparer-mobile-tooling.md`.
//
// ⛔ `apply: 'serve'` AND the env gate, both. `apply: 'serve'` keeps the tag out
// of `vite build`, so it can never reach a release; the env gate keeps an
// ordinary `npm run dev` from depending on a bridge that is usually not running,
// which would otherwise cost every dev run a 500 KB 404.
//
//   WEBVIEW_DEVTOOLS=1 npm run dev -- --host
//
// The host is resolved by the WEBVIEW, not by vite: on the iOS simulator
// 127.0.0.1 is already this machine, but a real device needs the LAN IP and the
// server started with --host=0.0.0.0.
const webviewDevtools = (): Plugin => ({
	name: 'webview-devtools-target',
	apply: 'serve',
	transformIndexHtml: () => process.env.WEBVIEW_DEVTOOLS
		? [{
			tag: 'script',
			attrs: { src: `http://${process.env.WEBVIEW_DEVTOOLS_HOST ?? '127.0.0.1'}:9333/target.js` },
			injectTo: 'head-prepend' as const,
		}]
		: [],
})

export default defineConfig({
	plugins: [react({ jsxImportSource: '#bahnsparer-i18n' }), dbRelay(), webviewDevtools()],
	build: {
		outDir: 'dist',
		minify: 'oxc',
		sourcemap: false,
		// The lazily loaded delay table has its own measured 600 KB ceiling in
		// scripts/build-delay-table.py. Keep Vite's warning aligned with that
		// contract; the 537 KB chunk is cached and never delays initial startup.
		chunkSizeWarningLimit: 600,
	},
})
