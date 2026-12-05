import { describe, expect, it } from 'vitest'
import { createDbApi } from '../../src/lib/db-api.js'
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
