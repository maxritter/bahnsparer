// The dev relay that lets the browser build reach DB and the operator hosts.
// Split out of vite.config.ts; dev-only and never part of an app bundle.

import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { cookieHeader, curl, rememberCookies, sendsBody } from './vite.config.curl.js'

interface RemoteRule {
	paths?: readonly string[]
	exactPaths?: readonly string[]
	pathPatterns?: readonly RegExp[]
	methods: readonly string[]
}

// int.bahn.de is the pricing host; app.services-bahn.de is DB Navigator's Vendo
// backend, which the Bahnhof tab (live board, train-run) talks to; www.bahn.de
// serves the Wagenreihung (vehicle-sequence). All three must be relayable or
// those surfaces are dead in browser dev - they only work on the native build
// otherwise, which is exactly how "Bahnhof funktioniert nicht" slips past a
// device test.
const ALLOWED_REMOTE = new Map<string, RemoteRule>([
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
			'/Channels.Website.BFF.WEB/website/ticket/solutions',
			'/Channels.Website.BFF.WEB/website/reservation/create',
			'/Channels.Website.BFF.WEB/website/cart',
		],
		pathPatterns: [
			/^\/Channels\.Website\.BFF\.WEB\/website\/cart\/[^/]+(?:\/add)?$/,
		],
		methods: ['GET', 'POST', 'PUT', 'DELETE'],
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
	['graph.leoexpress.com', { exactPaths: ['/le'], methods: ['POST'] }],
	['govolta.nl', { paths: ['/api/flow/', '/en/boeken/'], methods: ['GET'] }],
	['brn-ybus-pubapi.sa.cz', { paths: ['/restapi/routes/'], methods: ['GET'] }],
	['www.nightjet.com', { paths: ['/nj-booking-ocp/destinations/'], methods: ['GET'] }],
])

const SBB_HOST = 'shop.sbb.ch'
const SBB_KEYS_PATH = '/offers/assets/keys/'
const SBB_OFFERS_PATH = '/zvs/offers/ir/api/anonymous/ip/trip-offers'

const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
	const chunks: Buffer[] = []
	req.on('data', c => chunks.push(c as Buffer))
	req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
	req.on('error', reject)
})

const relayParam = (req: IncomingMessage, name: string): string | null =>
	new URL(req.url ?? '', 'http://localhost').searchParams.get(name)

const parseTarget = (target: string | null): URL | null => {
	try {
		return new URL(target ?? '')
	} catch {
		return null
	}
}

const pathAllowed = (rule: RemoteRule, pathname: string): boolean =>
	Boolean(
		rule.paths?.some(path => pathname.startsWith(path)) ||
		rule.exactPaths?.includes(pathname) ||
		rule.pathPatterns?.some(pattern => pattern.test(pathname)),
	)

/** SBB's key path is read-only and its offer path write-only. */
const sbbMethodAllowed = ({ hostname, pathname }: URL, method: string): boolean => {
	if (hostname !== SBB_HOST) {
		return true
	}
	return (pathname.startsWith(SBB_KEYS_PATH) && method === 'GET') ||
		(pathname === SBB_OFFERS_PATH && method === 'POST')
}

const trenitaliaMethodAllowed = ({ hostname, pathname }: URL, method: string): boolean => {
	if (hostname !== 'www.lefrecce.it') {
		return true
	}
	if (
		pathname === '/Channels.Website.BFF.WEB/website/ticket/solutions' ||
		pathname === '/Channels.Website.BFF.WEB/website/reservation/create'
	) {
		return method === 'POST'
	}
	if (pathname === '/Channels.Website.BFF.WEB/website/cart') {
		return method === 'GET'
	}
	if (/^\/Channels\.Website\.BFF\.WEB\/website\/cart\/[^/]+\/add$/.test(pathname)) {
		return method === 'PUT'
	}
	if (/^\/Channels\.Website\.BFF\.WEB\/website\/cart\/[^/]+$/.test(pathname)) {
		return method === 'DELETE'
	}
	return false
}

const ruleAllows = (rule: RemoteRule | undefined, target: URL, method: string): boolean =>
	rule !== undefined && pathAllowed(rule, target.pathname) && rule.methods.includes(method)

const isAllowed = (target: URL, method: string): boolean =>
	target.protocol === 'https:' &&
	ruleAllows(ALLOWED_REMOTE.get(target.hostname), target, method) &&
	sbbMethodAllowed(target, method) &&
	trenitaliaMethodAllowed(target, method)

const forwardedHeaders = (raw: string | null): Record<string, string> => {
	try {
		return raw ? JSON.parse(raw) as Record<string, string> : {}
	} catch {
		return {}
	}
}

const relay = async (req: IncomingMessage, res: ServerResponse, target: URL, method: string): Promise<void> => {
	try {
		const rawBody = sendsBody(method) ? await readBody(req) : null
		const body = method === 'DELETE' && rawBody === '' ? null : rawBody
		const forward = forwardedHeaders(relayParam(req, 'h'))
		const cookies = cookieHeader(target.hostname)
		if (cookies) {
			forward.Cookie = cookies
		}
		const upstream = await curl(target.toString(), method, body, forward)
		rememberCookies(target.hostname, upstream.setCookies)
		res.setHeader('Content-Type', 'application/json; charset=utf-8')
		res.setHeader('x-upstream-status', String(upstream.status))
		res.end(upstream.body)
	} catch (error) {
		res.statusCode = 502
		res.end(String(error))
	}
}

// Dev-only. In the browser the app cannot reach DB at all: no endpoint sends
// Access-Control-Allow-Origin, and node's own HTTP client is answered with
// 403 OPS_BLOCKED because of its TLS fingerprint - hence curl. The native
// builds need none of this, which is the entire point of the architecture.
export const dbRelay = (): Plugin => ({
	name: 'db-dev-relay',
	configureServer (server) {
		server.middlewares.use('/__db_relay', async (req: IncomingMessage, res: ServerResponse) => {
			const target = parseTarget(relayParam(req, 'url'))
			if (!target) {
				res.statusCode = 400
				res.end('bad url')
				return
			}
			const method = req.method ?? 'GET'
			if (!isAllowed(target, method)) {
				res.statusCode = 403
				res.end(`host not allowed: ${target.hostname}`)
				return
			}
			await relay(req, res, target, method)
		})
	},
})
