import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createCdReservationProvider } from '../../src/lib/cd-reservation-provider.js'
import {
	createCdReservationBookingResolver, createCdReservationCheckoutStore,
} from '../../src/lib/cd-reservation-checkout.js'
import { createDbApi } from '../../src/lib/db-api.js'
import { createProviderCheckoutInfrastructure } from '../../src/lib/provider-checkout.js'
import { createEcbCurrencyConverter } from '../../src/lib/reservation-providers.js'
import { seatReservationRequest } from '../../src/lib/seat-reservation.js'
import { createRequestPool } from '../../src/lib/throttle.js'
import { defaultFareOptions, type Connection, type Station, type Transport } from '../../src/lib/types.js'
import { createOperatorCheckoutElectronHarness } from '../../scripts/operator-checkout-smoke-electron.js'

const enabled = process.env.RESERVATION_LIVE_SMOKE === '1'
const suite = enabled ? describe : describe.skip
const checkoutEnabled = process.env.RESERVATION_CHECKOUT_LIVE_SMOKE === '1'
const exactDay = process.env.RESERVATION_LIVE_DAY
const exactTrain = process.env.RESERVATION_LIVE_TRAIN
const exactFrom = process.env.RESERVATION_LIVE_FROM
const exactTo = process.env.RESERVATION_LIVE_TO
const exactDeparture = process.env.RESERVATION_LIVE_DEPARTURE
const temporary = mkdtempSync(join(tmpdir(), 'bahnsparer-reservations-'))
const cookieJar = join(temporary, 'cookies.txt')

afterAll(() => rmSync(temporary, { recursive: true, force: true }))

const curlTransport: Transport = request => new Promise((resolve, reject) => {
	const args = [
		'-sS', '--compressed', '--max-time', '45', '-b', cookieJar, '-c', cookieJar,
		'-w', '\n__STATUS__%{http_code}', '-X', request.method,
	]
	for (const [name, value] of Object.entries(request.headers)) args.push('-H', `${name}: ${value}`)
	if (request.method === 'POST') args.push('--data-binary', '@-')
	args.push(request.url)
	const child = execFile('curl', args, { maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
		if (error) {
			reject(error)
			return
		}
		const marker = stdout.lastIndexOf('\n__STATUS__')
		resolve({ status: Number(stdout.slice(marker + 11)), body: stdout.slice(0, marker) })
	})
	if (request.method === 'POST') child.stdin?.end(request.body ?? '')
})

const berlinDay = (offset: number): string => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date())
	return new Date(new Date(`${today}T12:00:00Z`).getTime() + offset * 86_400_000).toISOString().slice(0, 10)
}

const directReservable = (connections: Connection[]): Connection | null => connections.find(connection =>
	connection.changes === 0 && seatReservationRequest(connection, false) !== null) ?? null

const cdLiveContext = async (pool: ReturnType<typeof createRequestPool>) => {
	const harness = checkoutEnabled
		? await createOperatorCheckoutElectronHarness(process.cwd())
		: null
	const infrastructure = harness ? createProviderCheckoutInfrastructure(harness.client) : null
	const resolveExactBooking = infrastructure?.cdReservationBooking ??
		createCdReservationBookingResolver(createCdReservationCheckoutStore())
	const provider = createCdReservationProvider({ transport: curlTransport, pool, resolveExactBooking })
	return {
		provider,
		verifyCheckout: async (href: string): Promise<void> => {
			if (!harness || !infrastructure?.runtime) return
			await harness.tracker.begin('cd-reservation')
			let opened = false
			try {
				await infrastructure.runtime.open(href)
				opened = true
			} finally {
				const id = harness.tracker.activeCheckoutId()
				if (id) await harness.client.close({ id }).catch(() => undefined)
			}
			const evidence = await harness.tracker.evidence(opened)
			expect(evidence).toMatchObject({
				oneUseHandoffConsumed: true,
				fareBoundReady: true,
				readyState: 'reservation',
				officialOriginBound: true,
				visibleAfterShow: true,
				openedWebViews: 1,
				shownWebViews: 1,
				closedWebViews: 1,
				activeAfterClose: 0,
				cartOrderPaymentRequests: 0,
			})
		},
		close: async (): Promise<void> => { await harness?.close() },
	}
}

suite('live reservation providers', () => {
	it.runIf(Boolean(exactDay && exactTrain && exactFrom && exactTo && exactDeparture))(
		'prepares the exact reported reservation handoff without booking', async () => {
			const db = createDbApi({ transport: curlTransport, retries: 0 })
			const pool = createRequestPool({ concurrency: 1, spacingMs: 500, retries: 1, burst: 12 })
			const live = await cdLiveContext(pool)
			try {
				const [from, to] = await Promise.all([
					db.locations(exactFrom!, { limit: 8 }),
					db.locations(exactTo!, { limit: 8 }),
				])
				const origin = from.find(station => station.name === exactFrom)
				const destination = to.find(station => station.name === exactTo)
				if (!origin || !destination) throw new Error('Exact smoke station not found')
				const connections = await pool.run(() => db.journeysAt(
					origin.id,
					destination.id,
					`${exactDay}T${exactDeparture}:00`,
					defaultFareOptions(),
				))
				const connection = connections.find(candidate => candidate.legs.length === 1 &&
					candidate.legs[0]?.number === exactTrain &&
					candidate.legs[0]?.departure.slice(11, 16) === exactDeparture)
				const request = connection && seatReservationRequest(connection, false)
				if (!request) throw new Error('Exact reservable connection not found')
				const quote = await live.provider.quote(request)
				process.stdout.write(`${JSON.stringify({
					day: exactDay, train: exactTrain, departure: exactDeparture,
					from: exactFrom, to: exactTo, quote: quote.kind,
				})}\n`)
				expect(quote.kind).toBe('available')
				if (quote.kind !== 'available') return
				expect(quote.booking.automation).toBe('same-origin-webview')
				expect(quote.booking.precision).toBe('fare')
				await live.verifyCheckout(quote.booking.url)
			} finally {
				await live.close()
			}
		}, 90_000,
	)

	it('compares several exact German long-distance connections without booking', async () => {
		const db = createDbApi({ transport: curlTransport, retries: 0 })
		const pool = createRequestPool({ concurrency: 1, spacingMs: 500, retries: 1, burst: 30 })
		const live = await cdLiveContext(pool)
		const cd = live.provider
		const converter = createEcbCurrencyConverter({ transport: curlTransport, pool })
		const options = defaultFareOptions()
		const day = berlinDay(14)
		const stationCache = new Map<string, Station>()
		const station = async (name: string): Promise<Station> => {
			const cached = stationCache.get(name)
			if (cached) return cached
			const found = (await db.locations(name, { limit: 8 })).find(item => item.name === name)
			if (!found) throw new Error(`Station nicht gefunden: ${name}`)
			stationCache.set(name, found)
			return found
		}
		const routes = [
			['Berlin Hbf', 'Frankfurt(Main)Hbf'],
			['Berlin Hbf', 'M\u00fcnchen Hbf'],
			['Berlin Hbf', 'Hamburg Hbf'],
			['K\u00f6ln Hbf', 'Hamburg Hbf'],
			['Frankfurt(Main)Hbf', 'Berlin Hbf'],
			['M\u00fcnchen Hbf', 'Berlin Hbf'],
			['Hamburg Hbf', 'K\u00f6ln Hbf'],
			['Hannover Hbf', 'Berlin Hbf'],
		] as const
		const results: Array<{
			route: string
			db: number | null
			cd: number | null
			euro: number | null
			match?: { train: string, departure: string, originId: string | null, destinationId: string | null }
		}> = []
		let checkoutHref: string | null = null

		try {
			for (const [fromName, toName] of routes) {
				const [from, to] = await Promise.all([station(fromName), station(toName)])
				const connection = directReservable(await pool.run(() =>
					db.journeysAt(from.id, to.id, `${day}T07:00:00`, options)))
				if (!connection) {
					results.push({ route: `${fromName} -> ${toName}`, db: null, cd: null, euro: null })
					continue
				}
				const request = seatReservationRequest(connection, false)
				if (!request) continue
				const [dbPrice, cdQuote] = await Promise.all([
					pool.run(() => db.reservationPrice?.(connection, options) ?? Promise.resolve(null)),
					cd.quote(request),
				])
				const converted = cdQuote.kind === 'available'
					? await converter.toEuro(cdQuote.price)
					: null
				if (cdQuote.kind === 'available' && checkoutHref === null) {
					checkoutHref = cdQuote.booking.url
				}
				results.push({
					route: `${fromName} -> ${toName}`,
					db: dbPrice,
					cd: cdQuote.kind === 'available' ? cdQuote.price.amount : null,
					euro: converted?.amount ?? null,
					match: {
						train: request.train.line,
						departure: request.train.departure,
						originId: request.train.fromExtId,
						destinationId: request.train.toExtId,
					},
				})
			}
			if (checkoutHref) await live.verifyCheckout(checkoutHref)

			process.stdout.write(`${JSON.stringify({ day, results })}\n`)
			expect(results.filter(result => result.db !== null).length).toBeGreaterThanOrEqual(6)
			expect(results.filter(result => result.cd !== null).length).toBeGreaterThanOrEqual(5)
			expect(results.filter(result => result.db !== null && result.euro !== null)
				.every(result => result.euro! < result.db!)).toBe(true)
		} finally {
			await live.close()
		}
	}, 120_000)
})
