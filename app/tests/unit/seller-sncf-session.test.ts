import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PluginListenerHandle } from '@capacitor/core'
import { describe, expect, it, vi } from 'vitest'
import type { SellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-runtime.js'
import {
	createSncfConnectBffSource, SNCF_CONNECT_ITINERARIES_ENDPOINT,
	SNCF_CONNECT_PUBLIC_BFF_KEY, type SncfSearchInput,
} from '../../src/lib/seller-sncf.js'
import {
	createSncfDirectApiSessionFactory, createSncfSameOriginApiSessionFactory,
	createSncfResilientApiSessionFactory,
	SNCF_DATADOME_ENDPOINT, SNCF_DATADOME_PUBLIC_SITE_KEY, SNCF_DATADOME_TAG_VERSION,
	type SncfPlatformRequest, type SncfRuntimeTelemetry,
} from '../../src/lib/seller-sncf-session.js'
import type { TransportRequest, TransportResponse } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(
	join(HERE, '..', 'fixtures', 'seller-sncf-frankfurt-paris.json'),
	'utf8',
)

const TELEMETRY: SncfRuntimeTelemetry = {
	userAgent: 'Mozilla/5.0 Bahnsparer-Test/1.0',
	language: 'de-DE',
	hardwareConcurrency: 8,
	deviceMemoryGb: 16,
	outerWidth: 1_440,
	outerHeight: 900,
	screenWidth: 1_440,
	screenHeight: 900,
	availableWidth: 1_440,
	availableHeight: 840,
	colorDepth: 24,
	devicePixelRatio: 2,
	timezone: 'Europe/Berlin',
	timezoneOffsetMinutes: -120,
	vendor: 'Apple Computer, Inc.',
	cookieEnabled: true,
	sessionStorageAvailable: true,
	localStorageAvailable: true,
	indexedDbAvailable: true,
}

const BFF_REQUEST: TransportRequest = {
	url: SNCF_CONNECT_ITINERARIES_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: 'application/json, text/plain, */*',
		'Accept-Language': 'en-GB,en;q=0.9',
		'Content-Type': 'application/json',
		Origin: 'https://www.sncf-connect.com',
		Referer: 'https://www.sncf-connect.com/en-en/',
		'x-api-env': 'production',
		'x-bff-key': SNCF_CONNECT_PUBLIC_BFF_KEY,
		'x-client-app-id': 'front-web',
		'x-client-channel': 'web',
		'x-market-locale': 'en_EN',
	},
	body: JSON.stringify({ itineraryId: '00000000-0000-4000-8000-000000000001' }),
}

const datadomeResponse = (value: string, maxAge = 600): TransportResponse => ({
	status: 200,
	body: JSON.stringify({ status: 200, cookie: `datadome=${value}; Max-Age=${maxAge}; Path=/; Secure` }),
})

const response = (status: number, body: string): TransportResponse => ({ status, body })

const cookieValue = (character: string): string => character.repeat(80)

const SEARCH_INPUT: SncfSearchInput = {
	origin: {
		id: 'RESARAIL_STA_8011068',
		searchLabel: 'Frankfurt (Main) Hbf',
		resultLabel: 'Frankfurt Am Main Hbf',
	},
	destination: {
		id: 'RESARAIL_STA_8711300',
		searchLabel: "Paris Gare de l'Est",
		resultLabel: 'Paris Est',
	},
	request: {
		origin: {
			identifiers: ['db:8000105', 'sncf:RESARAIL_STA_8011068'],
			displayName: 'Frankfurt (Main) Hbf',
		},
		destination: {
			identifiers: ['db:8700011', 'sncf:RESARAIL_STA_8711300'],
			displayName: 'Paris Est',
		},
		isoDay: '2026-10-13',
		travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: { identifiers: ['db:8000105', 'sncf:RESARAIL_STA_8011068'] },
			destination: { identifiers: ['db:8700011', 'sncf:RESARAIL_STA_8711300'] },
			departure: '2026-10-13T11:01:00+02:00',
			arrival: '2026-10-13T14:51:00+02:00',
			trainCategory: 'ICE',
			trainNumber: '9590',
		}] },
	},
}

const uuids = (): (() => string) => {
	let sequence = 0
	return () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`
}

interface FakeBrowser extends SellerCheckoutBrowserClient {
	emitLoaded (id?: string, url?: string): void
	emitUrl (url: string, id?: string): void
	emitMessage (detail: Record<string, unknown>, id?: string): void
}

const fakeBrowser = (): FakeBrowser => {
	const listeners = new Map<string, Array<(event: never) => void>>()
	let sequence = 0
	const add = (event: string, listener: (value: never) => void): Promise<PluginListenerHandle> => {
		listeners.set(event, [...(listeners.get(event) ?? []), listener])
		return Promise.resolve({
			remove: vi.fn(async () => {
				listeners.set(event, (listeners.get(event) ?? []).filter(value => value !== listener))
			}),
		})
	}
	return {
		openWebView: vi.fn(async () => ({ id: `sncf-webview-${++sequence}` })),
		executeScript: vi.fn(async () => undefined),
		show: vi.fn(async () => undefined),
		close: vi.fn(async () => undefined),
		addListener: add as FakeBrowser['addListener'],
		emitLoaded: (id = `sncf-webview-${sequence}`, url) =>
			(listeners.get('browserPageLoaded') ?? []).forEach(listener => listener({ id, url } as never)),
		emitUrl: (url, id = `sncf-webview-${sequence}`) =>
			(listeners.get('urlChangeEvent') ?? []).forEach(listener => listener({ id, url } as never)),
		emitMessage: (detail, id = `sncf-webview-${sequence}`) =>
			(listeners.get('messageFromWebview') ?? []).forEach(listener => listener({ id, detail } as never)),
	}
}

const scriptTokens = (code: string): { channel: string, requestId: string } => {
	const match = /channel:"([a-f0-9]{64})",providerId:'sncf',requestId:"([a-f0-9]{64})"/.exec(code)
	if (!match?.[1] || !match[2]) throw new Error('session tokens missing')
	return { channel: match[1], requestId: match[2] }
}

const bytes = (): ((length: number) => Uint8Array) => {
	let value = 0
	return length => new Uint8Array(length).fill(++value)
}

describe('SNCF API sessions', () => {
	it('scopes one bounded DataDome cookie to the exact BFF request', async () => {
		const requests: SncfPlatformRequest[] = []
		const platform = {
			request: vi.fn(async request => {
				requests.push(request)
				return requests.length === 1
					? datadomeResponse(cookieValue('A'))
					: response(200, '{"ok":true}')
			}),
		}
		const factory = createSncfDirectApiSessionFactory({
			platform, telemetry: () => TELEMETRY, now: () => 1_000,
		})
		const session = await factory.createSession()
		expect(JSON.stringify(session)).not.toContain(cookieValue('A'))
		expect(await session.request(BFF_REQUEST)).toEqual({ status: 200, body: '{"ok":true}' })

		expect(requests.map(request => request.url)).toEqual([
			SNCF_DATADOME_ENDPOINT, SNCF_CONNECT_ITINERARIES_ENDPOINT,
		])
		expect(requests[0]?.headers.Cookie).toBeUndefined()
		expect(requests[0]?.referrer).toBe('https://www.sncf-connect.com/en-en/')
		expect(requests[0]?.headers['x-bff-key']).toBeUndefined()
		expect(requests[1]?.headers.Cookie).toBe(`datadome=${cookieValue('A')}`)
		expect(requests[1]?.headers['x-bff-key']).toBe(SNCF_CONNECT_PUBLIC_BFF_KEY)
		expect(requests[1]?.headers['User-Agent']).toBe(TELEMETRY.userAgent)

		const form = new URLSearchParams(requests[0]?.body ?? '')
		expect(form.get('ddk')).toBe(SNCF_DATADOME_PUBLIC_SITE_KEY)
		expect(form.get('ddv')).toBe(SNCF_DATADOME_TAG_VERSION)
		expect(form.get('request')).toBe('/')
		expect(JSON.parse(form.get('jsData') ?? '{}')).toMatchObject({
			ua: TELEMETRY.userAgent,
			br_w: TELEMETRY.screenWidth,
			tzp: TELEMETRY.timezone,
			jset: 1,
		})

		await expect(session.request({ ...BFF_REQUEST, url: 'https://evil.example/itineraries' }))
			.rejects.toThrow('Invalid SNCF BFF request')
		expect(requests).toHaveLength(2)
		await session.close()
		await expect(session.request(BFF_REQUEST)).rejects.toThrow('expired')
	})

	it('reuses the healthy cookie and refreshes exactly once after a challenge', async () => {
		const requests: SncfPlatformRequest[] = []
		const answers = [
			datadomeResponse(cookieValue('A')),
			response(403, '<html>DataDome captcha</html>'),
			datadomeResponse(cookieValue('B')),
			response(200, FIXTURE),
			response(200, FIXTURE),
		]
		const factory = createSncfDirectApiSessionFactory({
			platform: { request: async request => {
				requests.push(request)
				const answer = answers.shift()
				if (!answer) throw new Error('unexpected request')
				return answer
			} },
			telemetry: () => TELEMETRY,
			now: () => 1_000,
		})
		const source = createSncfConnectBffSource({ sessions: factory, randomUuid: uuids(), now: () => 1_000 })
		expect((await source.search(SEARCH_INPUT)).kind).toBe('success')
		expect((await source.search(SEARCH_INPUT)).kind).toBe('success')

		expect(requests.filter(request => request.url === SNCF_DATADOME_ENDPOINT)).toHaveLength(2)
		const bff = requests.filter(request => request.url === SNCF_CONNECT_ITINERARIES_ENDPOINT)
		expect(bff).toHaveLength(3)
		expect(bff.map(request => request.headers.Cookie)).toEqual([
			`datadome=${cookieValue('A')}`,
			`datadome=${cookieValue('B')}`,
			`datadome=${cookieValue('B')}`,
		])
	})

	it.each([
		['malformed JSON', '{'],
		['wrong cookie', JSON.stringify({ status: 200, cookie: `session=${cookieValue('A')}` })],
		['wrong status', JSON.stringify({ status: 403, cookie: `datadome=${cookieValue('A')}` })],
		['expired cookie', JSON.stringify({
			status: 200, cookie: `datadome=${cookieValue('A')}; Max-Age=0`,
		})],
	])('rejects %s telemetry without creating a BFF session', async (_label, body) => {
		const factory = createSncfDirectApiSessionFactory({
			platform: { request: async () => response(200, body) },
			telemetry: () => TELEMETRY,
			now: () => 1_000,
		})
		await expect(factory.createSession()).rejects.toThrow()
	})

	it('expires a direct session at the cookie bound', async () => {
		let now = 1_000
		const requests: SncfPlatformRequest[] = []
		const factory = createSncfDirectApiSessionFactory({
			platform: { request: async request => {
				requests.push(request)
				return datadomeResponse(cookieValue('A'), 2)
			} },
			telemetry: () => TELEMETRY,
			now: () => now,
		})
		const session = await factory.createSession()
		expect(session.expiresAt).toBe(3_000)
		now = 3_001
		await expect(session.request(BFF_REQUEST)).rejects.toThrow('expired')
		expect(requests).toHaveLength(1)
	})

	it('serializes factory sessions and closes the replaced direct session', async () => {
		const releases: Array<(value: TransportResponse) => void> = []
		const platform = {
			request: vi.fn(() => new Promise<TransportResponse>(resolve => releases.push(resolve))),
		}
		const factory = createSncfDirectApiSessionFactory({
			platform, telemetry: () => TELEMETRY, now: () => 1_000,
		})
		const firstPending = factory.createSession()
		const secondPending = factory.createSession()
		await vi.waitFor(() => expect(releases).toHaveLength(1))
		releases[0]?.(datadomeResponse(cookieValue('A')))
		const first = await firstPending
		await vi.waitFor(() => expect(releases).toHaveLength(2))
		releases[1]?.(datadomeResponse(cookieValue('B')))
		await secondPending
		expect(platform.request).toHaveBeenCalledTimes(2)
		await expect(first.request(BFF_REQUEST)).rejects.toThrow('expired')
	})

	it('falls back once after direct access rejection and remembers the working mode', async () => {
		const closeDirect = vi.fn(async () => undefined)
		const closeBrowser = vi.fn(async () => undefined)
		const direct = {
			createSession: vi.fn(async () => ({
				mode: 'fingerprinted-direct' as const,
				request: vi.fn(async () => response(403, '<html>DataDome captcha</html>')),
				close: closeDirect,
			})),
		}
		const sameOrigin = {
			createSession: vi.fn(async () => ({
				mode: 'same-origin-browser' as const,
				request: vi.fn(async () => response(200, '{"browser":true}')),
				close: closeBrowser,
			})),
		}
		const factory = createSncfResilientApiSessionFactory({ direct, sameOrigin })
		const first = await factory.createSession()
		expect(first.mode).toBe('fingerprinted-direct')
		expect(await first.request(BFF_REQUEST)).toEqual({ status: 200, body: '{"browser":true}' })
		expect(first.mode).toBe('same-origin-browser')
		expect(closeDirect).toHaveBeenCalledTimes(1)
		await first.close()

		const second = await factory.createSession()
		expect(second.mode).toBe('same-origin-browser')
		expect(direct.createSession).toHaveBeenCalledTimes(1)
		expect(sameOrigin.createSession).toHaveBeenCalledTimes(2)
		await second.close()
	})

	it('falls back after direct transport failure but not after malformed protocol data', async () => {
		const sameOriginSession = {
			mode: 'same-origin-browser' as const,
			request: vi.fn(async () => response(200, '{"browser":true}')),
			close: vi.fn(async () => undefined),
		}
		const sameOrigin = { createSession: vi.fn(async () => sameOriginSession) }
		const unavailableDirect = createSncfDirectApiSessionFactory({
			platform: { request: async () => { throw new TypeError('fetch failed') } },
			telemetry: () => TELEMETRY,
		})
		const resilient = createSncfResilientApiSessionFactory({
			direct: unavailableDirect, sameOrigin,
		})
		const fallback = await resilient.createSession()
		expect(fallback.mode).toBe('same-origin-browser')
		expect(sameOrigin.createSession).toHaveBeenCalledTimes(1)
		await fallback.close()

		const malformedDirect = createSncfDirectApiSessionFactory({
			platform: { request: async () => response(200, '{') },
			telemetry: () => TELEMETRY,
		})
		const failClosedBrowser = { createSession: vi.fn(async () => sameOriginSession) }
		const failClosed = createSncfResilientApiSessionFactory({
			direct: malformedDirect, sameOrigin: failClosedBrowser,
		})
		await expect(failClosed.createSession()).rejects.toThrow('Invalid SNCF telemetry response')
		expect(failClosedBrowser.createSession).not.toHaveBeenCalled()
	})

	it('does not hide a malformed direct BFF response behind the browser fallback', async () => {
		let requestCount = 0
		const direct = createSncfDirectApiSessionFactory({
			platform: { request: async () => {
				requestCount += 1
				return requestCount === 1
					? datadomeResponse(cookieValue('A'))
					: { status: 99, body: '{}' }
			} },
			telemetry: () => TELEMETRY,
		})
		const sameOrigin = { createSession: vi.fn(async () => ({
			mode: 'same-origin-browser' as const,
			request: vi.fn(async () => response(200, '{}')),
			close: vi.fn(async () => undefined),
		})) }
		const session = await createSncfResilientApiSessionFactory({ direct, sameOrigin }).createSession()
		await expect(session.request(BFF_REQUEST)).rejects.toThrow('Invalid SNCF platform response')
		expect(sameOrigin.createSession).not.toHaveBeenCalled()
		await session.close()
	})

	it('closes a replaced resilient session before creating the next one', async () => {
		const firstClose = vi.fn(async () => undefined)
		const direct = {
			createSession: vi.fn()
				.mockResolvedValueOnce({
					mode: 'fingerprinted-direct' as const,
					request: vi.fn(async () => response(200, '{}')),
					close: firstClose,
				})
				.mockResolvedValueOnce({
					mode: 'fingerprinted-direct' as const,
					request: vi.fn(async () => response(200, '{}')),
					close: vi.fn(async () => undefined),
				}),
		}
		const sameOrigin = { createSession: vi.fn() }
		const factory = createSncfResilientApiSessionFactory({ direct, sameOrigin })
		const first = await factory.createSession()
		const second = await factory.createSession()
		expect(firstClose).toHaveBeenCalledTimes(1)
		await expect(first.request(BFF_REQUEST)).rejects.toThrow('expired')
		await second.close()
	})

	it('uses a hidden warm same-origin page for JSON fetch without UI interaction', async () => {
		const client = fakeBrowser()
		const factory = createSncfSameOriginApiSessionFactory({
			client, randomBytes: bytes(), now: () => 1_000, timeoutMs: 1_000,
		})
		const creating = factory.createSession()
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalledTimes(1))
		client.emitLoaded()
		const session = await creating

		const first = session.request(BFF_REQUEST)
		const second = session.request(BFF_REQUEST)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(1))
		const firstScript = vi.mocked(client.executeScript).mock.calls[0]?.[0].code ?? ''
		for (const forbidden of ['/login', '/cart', '/order', '/payment', '.click(']) {
			expect(firstScript).not.toContain(forbidden)
		}
		expect(firstScript).toContain(SNCF_DATADOME_ENDPOINT)
		expect(firstScript).toContain("document.readyState!=='complete'")
		expect(firstScript).not.toContain("innerText||'').trim().length<100")
		expect(firstScript).toContain('setTimeout(resolve,2000)')
		expect(firstScript).toContain('document.cookie=rawCookie')
		expect(firstScript).toContain("startsWith('datadome=')")
		expect(firstScript).toContain("stage='bff'")
		expect(firstScript).toContain("kind:'bahnsparer-sncf-session-error',stage")
		expect(firstScript).toContain('datadome=[A-Za-z0-9._~-]')
		expect(firstScript).not.toContain("'Cookie':")
		expect(firstScript).toContain(SNCF_CONNECT_ITINERARIES_ENDPOINT)
		expect(firstScript).toContain("credentials:'include'")
		const firstTokens = scriptTokens(firstScript)
		client.emitMessage({
			...firstTokens,
			providerId: 'sncf',
			kind: 'bahnsparer-sncf-session-response',
			status: 200,
			body: '{"first":true}',
		})
		expect(await first).toEqual({ status: 200, body: '{"first":true}' })

		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(2))
		const secondScript = vi.mocked(client.executeScript).mock.calls[1]?.[0].code ?? ''
		const secondTokens = scriptTokens(secondScript)
		client.emitMessage({
			...secondTokens,
			providerId: 'sncf',
			kind: 'bahnsparer-sncf-session-response',
			status: 403,
			body: '<html>DataDome captcha</html>',
		})
		expect(await second).toEqual({ status: 403, body: '<html>DataDome captcha</html>' })

		expect(client.openWebView).toHaveBeenCalledWith({
			url: 'https://www.sncf-connect.com/en-en',
			hidden: true,
			persistWebViewData: true,
			openBlankTargetInWebView: true,
		})
		expect(client.show).not.toHaveBeenCalled()
		await session.close()
		expect(client.close).toHaveBeenCalledWith({ id: 'sncf-webview-1' })
	})

	it('fails closed on malformed browser messages and off-origin navigation', async () => {
		const client = fakeBrowser()
		const factory = createSncfSameOriginApiSessionFactory({
			client, randomBytes: bytes(), timeoutMs: 1_000,
		})
		const creating = factory.createSession()
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitLoaded()
		const session = await creating
		const requesting = session.request(BFF_REQUEST)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalled())
		const code = vi.mocked(client.executeScript).mock.calls[0]?.[0].code ?? ''
		client.emitMessage({
			...scriptTokens(code),
			providerId: 'sncf',
			kind: 'bahnsparer-sncf-session-response',
			status: '200',
			body: '{}',
		})
		await expect(requesting).rejects.toThrow('Invalid SNCF browser response')

		client.emitUrl('https://accounts.sncf-connect.com/login')
		await vi.waitFor(() => expect(client.close).toHaveBeenCalledWith({ id: 'sncf-webview-1' }))
		await expect(session.request(BFF_REQUEST)).rejects.toThrow('expired')
	})

	it('rejects an off-origin page-loaded event during hidden warmup', async () => {
		const client = fakeBrowser()
		const factory = createSncfSameOriginApiSessionFactory({
			client, randomBytes: bytes(), timeoutMs: 1_000,
		})
		const creating = factory.createSession()
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitLoaded(undefined, 'https://accounts.sncf-connect.com/login')
		await expect(creating).rejects.toThrow('left its warm page')
		expect(client.close).toHaveBeenCalledWith({ id: 'sncf-webview-1' })
	})

	it('does not accept an early load event from another hidden browser', async () => {
		const client = fakeBrowser()
		// A holder keeps the opener's type: a closure assignment to a local `let`
		// is invisible to control-flow narrowing, which would type it as never.
		const opener: { finish: ((value: { id: string }) => void) | null } = { finish: null }
		vi.mocked(client.openWebView).mockImplementationOnce(() =>
			new Promise(resolve => { opener.finish = resolve }))
		const factory = createSncfSameOriginApiSessionFactory({
			client, randomBytes: bytes(), timeoutMs: 1_000,
		})
		const creating = factory.createSession()
		const settled = vi.fn()
		void creating.then(() => settled('resolved'), () => settled('rejected'))
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitLoaded('another-webview')
		const finishOpen = opener.finish
		if (!finishOpen) throw new Error('missing browser opener')
		finishOpen({ id: 'sncf-webview-1' })
		await new Promise(resolve => setTimeout(resolve, 0))
		expect(settled).not.toHaveBeenCalled()

		client.emitLoaded('sncf-webview-1')
		const session = await creating
		await session.close()
	})

	it('allows only the exact BFF method, headers and bounded JSON body', async () => {
		const client = fakeBrowser()
		const factory = createSncfSameOriginApiSessionFactory({
			client, randomBytes: bytes(), timeoutMs: 1_000,
		})
		const creating = factory.createSession()
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitLoaded()
		const session = await creating

		await expect(session.request({ ...BFF_REQUEST, method: 'GET' })).rejects.toThrow('Invalid SNCF')
		await expect(session.request({
			...BFF_REQUEST,
			headers: { ...BFF_REQUEST.headers, Authorization: 'Bearer forbidden' },
		})).rejects.toThrow('Invalid SNCF')
		await expect(session.request({ ...BFF_REQUEST, body: '{' })).rejects.toThrow('Invalid SNCF')
		expect(client.executeScript).not.toHaveBeenCalled()
		await session.close()
	})
})
