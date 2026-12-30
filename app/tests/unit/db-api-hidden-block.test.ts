import { describe, expect, it, vi } from 'vitest'
import { createDbApi, resetVendoSession, VENDO_LATCH_TTL_MS } from '../../src/lib/db-api.js'
import { createBlockRecovery } from '../../src/lib/db-cookies.js'
import { createVendoApi } from '../../src/lib/db-vendo.js'
import { RequestTimeoutError } from '../../src/lib/request-policy.js'
import { defaultFareOptions, type Transport, type TransportRequest } from '../../src/lib/types.js'

// Pixel 7a, 2026-09-18: int.bahn.de answered this network with OPS_BLOCKED, and
// the Background Runner's Android fetch turned that 403 into a bare rejection
// carrying only the URL. The Vendo fallback never ran and every alert day failed.

const webRejects = (failure: () => Error): { transport: Transport, urls: string[] } => {
	const urls: string[] = []
	const transport: Transport = async (request: TransportRequest) => {
		urls.push(request.url)
		if (request.url.startsWith('https://int.bahn.de/')) throw failure()
		return { status: 200, body: '[]' }
	}
	return { transport, urls }
}

describe('createDbApi with a fetch that hides HTTP errors', () => {
	it('moves to the Vendo host when the web host rejects', async () => {
		const { transport, urls } = webRejects(() => new Error('https://int.bahn.de/web/api/reiseloesung/orte'))
		const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })

		await expect(api.locations('Berlin')).resolves.toEqual([])
		expect(urls.some(url => url.startsWith('https://app.services-bahn.de/'))).toBe(true)
	})

	it('stays on Vendo for the rest of the run once moved', async () => {
		const { transport, urls } = webRejects(() => new Error('rejected'))
		const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })
		await api.locations('Berlin')
		urls.length = 0

		await api.locations('Hamburg')
		expect(urls.every(url => url.startsWith('https://app.services-bahn.de/'))).toBe(true)
	})

	// A station lookup tries Vendo once on any failure (see the next block), so
	// "not a block" shows as: the run does not move, the next request asks the
	// web host again.
	it('does not read its own deadline as a block', async () => {
		const { transport, urls } = webRejects(() => new RequestTimeoutError('https://int.bahn.de/web/api/reiseloesung/orte', 15_000))
		const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })
		await api.locations('Berlin')
		urls.length = 0

		await api.locations('Hamburg')
		expect(urls[0]).toMatch(/^https:\/\/int\.bahn\.de\//)
	})

	it('keeps a rejection a rejection in the foreground, where statuses arrive intact', async () => {
		const { transport, urls } = webRejects(() => new Error('Failed to fetch'))
		const api = createDbApi({ transport, retries: 0 })
		await api.locations('Berlin')
		urls.length = 0

		await api.locations('Hamburg')
		expect(urls[0]).toMatch(/^https:\/\/int\.bahn\.de\//)
	})
})

describe('createDbApi with an Android edge response', () => {
	it('moves to Vendo when the web fare endpoint returns a plain 403', async () => {
		const urls: string[] = []
		const transport: Transport = async request => {
			urls.push(request.url)
			return request.url.startsWith('https://int.bahn.de/')
				? { status: 403, body: '<html>Access Denied</html>' }
				: { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
		}
		const api = createDbApi({ transport, retries: 0 })

		await expect(api.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions()))
			.resolves.toMatchObject({ isoDay: '2026-11-21', intervals: [] })
		expect(urls).toEqual([
			'https://int.bahn.de/web/api/angebote/tagesbestpreis',
			'https://app.services-bahn.de/mob/angebote/tagesbestpreis',
		])
	})

	it('latches Vendo across subsequent createDbApi searches and expires after the TTL', async () => {
		vi.useFakeTimers()
		try {
			const urls: string[] = []
			const transport: Transport = async request => {
				urls.push(request.url)
				return request.url.startsWith('https://int.bahn.de/')
					? { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
					: { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
			}
			await createDbApi({ transport, retries: 0 })
				.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions())
			urls.length = 0

			// Second search builds a new client, yet goes straight to Vendo with zero int.bahn.de requests.
			await createDbApi({ transport, retries: 0 })
				.bestPriceForDay('from', 'to', '2026-11-22', defaultFareOptions())
			expect(urls).toEqual(['https://app.services-bahn.de/mob/angebote/tagesbestpreis'])

			// After the session TTL expires, a new search probes int.bahn.de again.
			vi.advanceTimersByTime(VENDO_LATCH_TTL_MS)
			urls.length = 0
			await createDbApi({ transport, retries: 0 })
				.bestPriceForDay('from', 'to', '2026-11-23', defaultFareOptions())
			expect(urls).toEqual([
				'https://int.bahn.de/web/api/angebote/tagesbestpreis',
				'https://app.services-bahn.de/mob/angebote/tagesbestpreis',
			])

			resetVendoSession()
			urls.length = 0
			const webHealthy: Transport = async request => {
				urls.push(request.url)
				return { status: 200, body: '{"intervalle":[]}' }
			}
			await createDbApi({ transport: webHealthy, retries: 0 })
				.bestPriceForDay('from', 'to', '2026-11-24', defaultFareOptions())
			expect(urls).toEqual(['https://int.bahn.de/web/api/angebote/tagesbestpreis'])
		} finally {
			vi.useRealTimers()
		}
	})

	it('gives Vendo its own Cronet cookie reset on a later 452 OPS_BLOCKED after int.bahn.de blocked earlier', async () => {
		let webClears = 0
		let vendoClears = 0
		let vendoAttempts = 0
		const onBlocked = createBlockRecovery(async () => { webClears++; return true })
		const onVendoBlocked = createBlockRecovery(async () => { vendoClears++; return true })
		const urls: string[] = []
		const transport: Transport = async request => {
			urls.push(request.url)
			if (request.url.startsWith('https://int.bahn.de/')) {
				return { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
			}
			vendoAttempts++
			if (vendoAttempts === 2) {
				return { status: 452, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
			}
			return { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
		}

		// Search 1: int.bahn.de blocks, spends onBlocked, latches Vendo, Vendo succeeds.
		await createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked })
			.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions())
		expect(webClears).toBe(1)
		expect(vendoClears).toBe(0)

		// Search 2: starts directly on Vendo, hits a transient 452, resets cookies once and succeeds.
		urls.length = 0
		await expect(
			createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked })
				.bestPriceForDay('from', 'to', '2026-11-22', defaultFareOptions()),
		).resolves.toMatchObject({ isoDay: '2026-11-22', intervals: [] })
		expect(vendoClears).toBe(1)
		expect(urls).toEqual([
			'https://app.services-bahn.de/mob/angebote/tagesbestpreis',
			'https://app.services-bahn.de/mob/angebote/tagesbestpreis',
		])
	})

	it('does not latch Vendo when Vendo also fails during fallback', async () => {
		const urls: string[] = []
		let firstAttempt = true
		const transport: Transport = async request => {
			urls.push(request.url)
			if (firstAttempt) {
				return request.url.startsWith('https://int.bahn.de/')
					? { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
					: { status: 503, body: 'unavailable' }
			}
			return { status: 200, body: '{"intervalle":[]}' }
		}
		await expect(
			createDbApi({ transport, retries: 0 })
				.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions()),
		).rejects.toThrow(/HTTP 503/)

		firstAttempt = false
		urls.length = 0
		await createDbApi({ transport, retries: 0 })
			.bestPriceForDay('from', 'to', '2026-11-22', defaultFareOptions())
		expect(urls).toEqual(['https://int.bahn.de/web/api/angebote/tagesbestpreis'])
	})

	it('still falls back to Vendo for a web station lookup even if a concurrent search latches Vendo', async () => {
		let releaseLookup = (): void => {}
		const lookupGate = new Promise<void>(resolve => { releaseLookup = resolve })
		const lookupUrls: string[] = []
		const transport: Transport = async request => {
			if (request.url.includes('/orte') || request.url.includes('/location/search')) {
				lookupUrls.push(request.url)
				if (request.url.startsWith('https://int.bahn.de/')) {
					await lookupGate
					throw new RequestTimeoutError(request.url, 20_000)
				}
				return { status: 200, body: JSON.stringify([{ name: 'Berlin Hbf', locationId: 'A=1@L=8011160@', evaNr: '8011160' }]) }
			}
			return request.url.startsWith('https://int.bahn.de/')
				? { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
				: { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
		}

		const lookupApi = createDbApi({ transport, retries: 0 })
		const searchApi = createDbApi({ transport, retries: 0 })
		const pendingLookup = lookupApi.locations('Berlin')
		await searchApi.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions())
		releaseLookup()

		await expect(pendingLookup).resolves.toMatchObject([{ name: 'Berlin Hbf' }])
		expect(lookupUrls).toEqual([
			'https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=Berlin&typ=ALL&limit=6',
			'https://app.services-bahn.de/mob/location/search',
		])
	})

	it('keeps the web-recovery cooldown across new clients until a real Vendo response succeeds', async () => {
		let webClears = 0
		let vendoClears = 0
		const onBlocked = createBlockRecovery(async () => { webClears++; return true })
		const onVendoBlocked = createBlockRecovery(async () => { vendoClears++; return true })
		const blockedTransport: Transport = async () => ({
			status: 452,
			body: '{"status":"ERROR","code":"OPS_BLOCKED"}',
		})

		await expect(
			createDbApi({ transport: blockedTransport, retries: 0, onBlocked, onVendoBlocked })
				.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions()),
		).rejects.toMatchObject({ name: 'BlockedError' })
		expect(webClears).toBe(1)
		expect(vendoClears).toBe(0)

		// A new client right after web cleared cookies (and a no-network reservationPrice call)
		// must not spend Vendo recovery before a real Vendo response succeeds.
		const nextApi = createDbApi({ transport: blockedTransport, retries: 0, onBlocked, onVendoBlocked })
		await expect(nextApi.reservationPrice?.({} as never, defaultFareOptions())).resolves.toBeNull()
		await expect(
			nextApi.bestPriceForDay('from', 'to', '2026-11-22', defaultFareOptions()),
		).rejects.toMatchObject({ name: 'BlockedError' })
		// Board/train-run Vendo client shares the exact same cooldown.
		const boardApi = createVendoApi({ transport: blockedTransport, retries: 0, onBlocked: onVendoBlocked })
		await expect(boardApi.departures('8011160')).rejects.toMatchObject({ name: 'BlockedError' })
		expect(vendoClears).toBe(0)
	})

	it('does not latch Vendo on a no-network reservationPrice fallback and never retries Vendo locations twice', async () => {
		const urls: string[] = []
		const transport: Transport = async request => {
			urls.push(request.url)
			if (request.url.includes('/recon')) {
				return { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
			}
			if (request.url.includes('/location/search')) {
				return { status: 503, body: 'unavailable' }
			}
			if (request.url.includes('/orte')) {
				return { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
			}
			return { status: 200, body: '{"intervalle":[]}' }
		}
		const api = createDbApi({ transport, retries: 0 })
		const connection = {
			departure: '2026-11-21T08:00:00',
			arrival: '2026-11-21T12:00:00',
			refreshToken: 'tok',
			legs: [{ category: 'ICE', number: '1', fromExtId: '1', toExtId: '2', departure: '2026-11-21T08:00:00', arrival: '2026-11-21T12:00:00' }],
		}
		await expect(api.reservationPrice?.(connection as never, defaultFareOptions())).resolves.toBeNull()
		urls.length = 0
		await createDbApi({ transport, retries: 0 })
			.bestPriceForDay('from', 'to', '2026-11-21', defaultFareOptions())
		expect(urls).toEqual(['https://int.bahn.de/web/api/angebote/tagesbestpreis'])

		// Overlapping reservationPrice fallback + Vendo station lookup on the same client
		// still must not latch Vendo for subsequent fare searches.
		let releaseLookup = (): void => {}
		const lookupGate = new Promise<void>(resolve => { releaseLookup = resolve })
		const concurrentTransport: Transport = async request => {
			urls.push(request.url)
			if (request.url.includes('/recon')) {
				return { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
			}
			if (request.url.includes('/orte')) {
				throw new RequestTimeoutError(request.url, 20_000)
			}
			if (request.url.includes('/location/search')) {
				await lookupGate
				return { status: 200, body: JSON.stringify([{ name: 'Berlin Hbf', locationId: 'A=1@L=8011160@', evaNr: '8011160' }]) }
			}
			return { status: 200, body: '{"intervalle":[]}' }
		}
		const sharedClient = createDbApi({ transport: concurrentTransport, retries: 0 })
		const pendingLookup = sharedClient.locations('Berlin')
		const pendingReservation = sharedClient.reservationPrice?.(connection as never, defaultFareOptions())
		releaseLookup()
		await Promise.all([pendingLookup, pendingReservation])
		urls.length = 0
		await createDbApi({ transport: concurrentTransport, retries: 0 })
			.bestPriceForDay('from', 'to', '2026-11-22', defaultFareOptions())
		expect(urls).toEqual(['https://int.bahn.de/web/api/angebote/tagesbestpreis'])

		// When web locations is blocked and Vendo locations returns 503, Vendo is attempted only once.
		urls.length = 0
		await expect(createDbApi({ transport, retries: 0 }).locations('Berlin')).rejects.toThrow(/HTTP 503/)
		expect(urls).toEqual([
			'https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=Berlin&typ=ALL&limit=6',
			'https://app.services-bahn.de/mob/location/search',
		])
	})
})

// Report, 2026-09-21: no suggestions appeared, then the form asked to pick a
// station "aus der Liste". A failed lookup used to end in an empty field.
describe('station lookup survives one failing backend', () => {
	const vendoStation = JSON.stringify([{ name: 'Hannover Hbf', locationId: 'A=1@O=Hannover Hbf@L=8000152@', evaNr: '8000152' }])

	it('asks Vendo when the web host times out', async () => {
		const transport: Transport = async request => {
			if (request.url.startsWith('https://int.bahn.de/')) throw new RequestTimeoutError(request.url, 20_000)
			return { status: 200, body: vendoStation }
		}
		const api = createDbApi({ transport, retries: 0 })

		expect((await api.locations('Hannover'))[0]?.name).toBe('Hannover Hbf')
	})

	it('asks Vendo when the web host answers with something that is not a station list', async () => {
		const transport: Transport = async request => request.url.startsWith('https://int.bahn.de/')
			? { status: 200, body: '{"challenge":true}' }
			: { status: 200, body: vendoStation }
		const api = createDbApi({ transport, retries: 0 })

		expect((await api.locations('Hannover'))[0]?.name).toBe('Hannover Hbf')
	})

	it('still fails when both backends fail, so the field can say so', async () => {
		const transport: Transport = async () => { throw new Error('offline') }
		const api = createDbApi({ transport, retries: 0 })

		await expect(api.locations('Hannover')).rejects.toThrow('offline')
	})

	it('leaves a rate limit to the caller instead of spending a second request', async () => {
		const urls: string[] = []
		const transport: Transport = async request => {
			urls.push(request.url)
			return { status: 429, body: '' }
		}
		const api = createDbApi({ transport, retries: 0 })

		await expect(api.locations('Hannover')).rejects.toThrow()
		expect(urls.every(url => url.startsWith('https://int.bahn.de/'))).toBe(true)
	})
})
