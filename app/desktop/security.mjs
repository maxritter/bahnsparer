import { resolve, sep } from 'node:path'

const REMOTE_RULES = new Map([
	['int.bahn.de', { paths: ['/web/api/'], methods: ['GET', 'POST'] }],
	['app.services-bahn.de', { paths: ['/mob/'], methods: ['GET', 'POST'] }],
	['www.bahn.de', { paths: ['/web/api/'], methods: ['GET', 'POST'] }],
	['www.cd.cz', { paths: ['/en/spojeni-a-jizdenka/'], methods: ['GET', 'POST'] }],
	['data-api.ecb.europa.eu', { paths: ['/service/data/EXR/'], methods: ['GET'] }],
	['www.ecb.europa.eu', { paths: ['/stats/eurofxref/'], methods: ['GET'] }],
	['api-gateway.intercity.pl', { paths: ['/server/public/endpoint/'], methods: ['POST'] }],
	['jegy-a.mav.hu', { paths: ['/IK_API_PROD/api/'], methods: ['POST'] }],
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
])
// Akamai's bot-manager cookies are set on both registrable DB domains
// (`Domain=.bahn.de` and `Domain=.services-bahn.de`). Electron matches
// subdomains for a `domain` filter, so these two entries cover all DB hosts.
export const DB_COOKIE_DOMAIN = 'bahn.de'
export const DB_COOKIE_DOMAINS = ['bahn.de', 'services-bahn.de']
const REMOTE_HEADERS = new Set([
	'accept', 'accept-language', 'content-type', 'user-agent', 'x-app-version', 'x-correlation-id',
	'x-requested-with', 'x-requesttoken-cd', 'origin', 'referer',
	'apollographql-client-name', 'apollographql-client-origin', 'apollographql-client-version',
	'channel-id', 'content-language', 'kommlog-sender-app', 'process-id', 'request-id',
	'correlation-id', 'x-api-key', 'x-dynamic-key',
	'language', 'usersessionid',
	'x-currency', 'x-lang',
	'x-csrf-token',
	'accesstoken', 'channel',
])
const EXTERNAL_HOSTS = new Set([
	'apps.apple.com', 'bahn.de', 'bahnsparer.de', 'int.bahn.de', 'play.google.com',
	'ebilet.intercity.pl', 'govolta.nl', 'shop.flixbus.de',
	'booking.europeansleeper.eu', 'boka.snalltaget.se',
	'regiojet.com', 'westbahn.at', 'www.bahn.de', 'www.bahnsparer.de',
	'www.cd.cz', 'www.instagram.com', 'www.leoexpress.com', 'www.linkedin.com',
	'www.nightjet.com',
	// The Profil recommendation links (share.ts socialShareLinks); prefilled
	// share intents only, opened in the default browser.
	'wa.me', 't.me', 'x.com', 'www.facebook.com',
])
const MAIL_TARGETS = new Set(['mail@maxritter.net'])
const MAX_BODY_BYTES = 2 * 1024 * 1024

const record = value => typeof value === 'object' && value !== null && !Array.isArray(value)

const hasNoCredentialsOrPort = url => !url.username && !url.password && !url.port

export const isTrustedAppUrl = value => {
	if (typeof value !== 'string') {
		return false
	}
	try {
		const url = new URL(value)
		return url.protocol === 'app:' && url.hostname === 'bahnsparer' && hasNoCredentialsOrPort(url)
	} catch {
		return false
	}
}

const parseAllowedRemoteUrl = rawUrl => {
	if (typeof rawUrl !== 'string' || rawUrl.length > 8192) {
		throw new TypeError('invalid request URL')
	}
	let url
	try {
		url = new URL(rawUrl)
	} catch {
		throw new TypeError('invalid request URL')
	}
	const rule = REMOTE_RULES.get(url.hostname)
	const pathAllowed = Boolean(rule && (
		rule.paths?.some(path => url.pathname.startsWith(path)) ||
		rule.exactPaths?.includes(url.pathname) ||
		rule.pathPatterns?.some(pattern => pattern.test(url.pathname))
	))
	if (url.protocol !== 'https:' || !pathAllowed) {
		throw new TypeError('remote endpoint is not allowed')
	}
	if (url.username || url.password || (url.port && url.port !== '443')) {
		throw new TypeError('DB URL is not allowed')
	}
	return { url, rule }
}

const isAnonymousSnallAuthorization = (url, normalizedName) =>
	url.hostname === 'apiv2.snalltaget.se' &&
	url.pathname === '/orientation/searchjourney' &&
	normalizedName === 'authorization'

const validateRemoteHeaders = (url, rawHeaders) => {
	if (!record(rawHeaders)) {
		throw new TypeError('request headers must be an object')
	}
	const headers = {}
	for (const [name, headerValue] of Object.entries(rawHeaders)) {
		const normalizedName = name.toLowerCase()
		const snallAuth = isAnonymousSnallAuthorization(url, normalizedName)
		if (!REMOTE_HEADERS.has(normalizedName) && !snallAuth) {
			throw new TypeError(`request header is not allowed: ${name}`)
		}
		if (typeof headerValue !== 'string' || headerValue.length > 2048) {
			throw new TypeError('invalid request header')
		}
		if (snallAuth && !/^Bearer [A-Za-z0-9._~-]{20,2000}$/.test(headerValue)) {
			throw new TypeError('invalid anonymous Snalltåget token')
		}
		headers[name] = headerValue
	}
	return headers
}

const validateRemoteBody = (method, body) => {
	if (body !== null && typeof body !== 'string') {
		throw new TypeError('request body must be text or null')
	}
	if (method === 'GET' && body !== null) {
		throw new TypeError('GET requests cannot carry a body')
	}
	if (typeof body === 'string' && Buffer.byteLength(body) > MAX_BODY_BYTES) {
		throw new TypeError('request body is too large')
	}
}

const isTrenitaliaMethodAllowed = (url, method) => {
	if (url.hostname !== 'www.lefrecce.it') {
		return true
	}
	if (
		url.pathname === '/Channels.Website.BFF.WEB/website/ticket/solutions' ||
		url.pathname === '/Channels.Website.BFF.WEB/website/reservation/create'
	) {
		return method === 'POST'
	}
	if (url.pathname === '/Channels.Website.BFF.WEB/website/cart') {
		return method === 'GET'
	}
	if (/^\/Channels\.Website\.BFF\.WEB\/website\/cart\/[^/]+\/add$/.test(url.pathname)) {
		return method === 'PUT'
	}
	if (/^\/Channels\.Website\.BFF\.WEB\/website\/cart\/[^/]+$/.test(url.pathname)) {
		return method === 'DELETE'
	}
	return false
}

export const validateDbRequest = value => {
	if (!record(value)) {
		throw new TypeError('desktop request must be an object')
	}
	const { url, rule } = parseAllowedRemoteUrl(value.url)
	if (!['GET', 'POST', 'PUT', 'DELETE'].includes(value.method)) {
		throw new TypeError('request method is not allowed')
	}
	if (!rule.methods.includes(value.method) || !isTrenitaliaMethodAllowed(url, value.method)) {
		throw new TypeError('request method is not allowed for endpoint')
	}
	const headers = validateRemoteHeaders(url, value.headers)
	validateRemoteBody(value.method, value.body)
	return { url: url.toString(), method: value.method, headers, body: value.body }
}

export const safeExternalUrl = value => {
	if (typeof value !== 'string') {
		return null
	}
	let url
	try {
		url = new URL(value)
	} catch {
		return null
	}
	if (url.protocol === 'https:' && EXTERNAL_HOSTS.has(url.hostname) && !url.username && !url.password) {
		return value
	}
	if (url.protocol === 'mailto:' && MAIL_TARGETS.has(url.pathname.toLowerCase())) {
		return value
	}
	return null
}

export const resolveAppAsset = (rendererRoot, requestUrl) => {
	if (typeof rendererRoot !== 'string' || typeof requestUrl !== 'string') {
		throw new TypeError('invalid app asset request')
	}
	// URL normalisation removes encoded dot segments before pathname validation.
	// Reject them from the original input so they cannot become an unexpected file.
	if (/%2e/i.test(requestUrl)) {
		throw new TypeError('encoded dot segments are not allowed')
	}
	const url = new URL(requestUrl)
	if (url.protocol !== 'app:' || url.hostname !== 'bahnsparer') {
		throw new TypeError('invalid app origin')
	}
	const pathname = decodeURIComponent(url.pathname)
	if (pathname.includes('\0')) {
		throw new TypeError('invalid app asset path')
	}
	const root = resolve(rendererRoot)
	const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
	const asset = resolve(root, relative)
	if (asset !== root && !asset.startsWith(`${root}${sep}`)) {
		throw new TypeError('app asset escapes the renderer bundle')
	}
	return asset
}
