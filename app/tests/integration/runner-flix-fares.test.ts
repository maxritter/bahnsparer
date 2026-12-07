// @vitest-environment node

import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultFareOptions, noFilters, type TransportRequest, type WatchConfig } from '../../src/lib/types.js'
import type { RawJourney } from '../../src/lib/db-api-raw.js'

const travelDay = '2026-12-14'
const fixtures = JSON.parse(readFileSync(new URL('../fixtures/flix-db-launch.json', import.meta.url), 'utf8')) as {
	db: Record<'mixed' | 'ice', RawJourney>
}

type Handler = (
	resolve: (result?: unknown) => void,
	reject: (error?: unknown) => void,
	args: Record<string, unknown>,
) => void

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

const station = (name: string, extId: string) => ({ id: `A=1@L=${extId}@`, extId, name })

it('runs the saved-watch event without storing or notifying an unconfirmed Flix day headline', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
	vi.setSystemTime(new Date('2026-12-07T08:00:00Z'))
	const events = new Map<string, Handler>()
	const stored = new Map<string, string>()
	const notifications = vi.fn()
	vi.stubGlobal('CapacitorKV', {
		get: (key: string) => ({ value: stored.get(key) }),
		set: (key: string, value: string) => stored.set(key, value),
	})
	vi.stubGlobal('CapacitorNotifications', { schedule: notifications })
	vi.stubGlobal('addEventListener', (event: string, handler: Handler) => events.set(event, handler))

	const routes = {
		mixed: [station('Berlin Hbf', '8098160'), station('Stuttgart Hbf', '8000096')],
		ice: [station('Heidelberg Hbf', '8000156'), station('Stuttgart Hbf', '8000096')],
	}
	const providerCalls: string[] = []
	const offerRequests: TransportRequest[] = []
	vi.stubGlobal('fetch', async (input: string) => {
		providerCalls.push(input)
		throw new Error('No external operator supports this test party')
	})
	vi.stubGlobal('_dbOfferRequest', (request: TransportRequest) => {
		offerRequests.push(request)
		const { abfahrtsHalt } = JSON.parse(request.body ?? '{}')
		const mixed = abfahrtsHalt === routes.mixed[0].id
		const journey = fixtures.db[mixed ? 'mixed' : 'ice']
		const price = { betrag: mixed ? 61.37 : 17.99 }
		Object.assign(globalThis, { __dbOfferResult: {
			status: 200,
			body: JSON.stringify({ intervalle: [{
				ab: `${travelDay}T12:00:00`,
				bis: `${travelDay}T23:59:59`,
				preis: price,
				bestpreis: true,
				teilpreis: false,
				verbindungen: [
					{ verbindung: journey, abPreis: price, klasse: 'KLASSE_2', teilpreis: false },
					...(mixed ? [{
						verbindung: journey,
						abPreis: { betrag: 17.99 },
						klasse: 'KLASSE_2',
						teilpreis: true,
					}] : []),
				],
			}, ...(mixed ? [{
				ab: `${travelDay}T23:59:59`, bis: `${travelDay}T23:59:59`,
				preis: { betrag: 17.99 }, bestpreis: false, teilpreis: false,
				verbindungen: [{ abPreis: { betrag: 17.99 }, klasse: 'KLASSE_2', teilpreis: false,
					verbindung: { ...fixtures.db.ice, verbindungsAbschnitte: fixtures.db.ice.verbindungsAbschnitte?.map(s => ({ ...s, originCancelled: true })) } }],
			}, { ab: `${travelDay}T08:00:00`, bis: `${travelDay}T09:00:00`,
				preis: { betrag: 10 }, bestpreis: false, teilpreis: false, verbindungen: [] }] : [])] }),
		} })
	})
	await import('../../src/runner/background.js')
	const dispatch = (name: string, args: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
		const event = events.get(name)
		if (!event) throw new Error(`Missing runner event: ${name}`)
		event(resolve, reject, args)
	})
	const config = (key: keyof typeof routes): WatchConfig => {
		const [origin, destination] = routes[key]
		return {
			id: key, origin, destination, days: 1, dates: [travelDay], threshold: 100, createdAt: Date.now(),
			options: key === 'ice' ? defaultFareOptions() : { ...defaultFareOptions(), travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KIND', age: 12, bahncard: null },
			] },
			filters: noFilters(),
		}
	}

	await dispatch('saveWatches', { watches: [config('mixed'), config('ice')], daysPerRun: 1, locale: 'de' })
	const checked = dispatch('checkPrices')
	await vi.runAllTimersAsync()
	await expect(checked).resolves.toMatchObject({ watches: 2, alerts: 1, low: 17.99 })
	const persisted = await dispatch('loadWatches') as { watches: Array<Record<string, unknown>> }
	expect(persisted).toMatchObject({
		watches: [
			{ id: 'mixed', knownPrices: {}, observations: {} },
			{ id: 'ice', knownPrices: { [travelDay]: 17.99 }, observations: { [travelDay]: [{ price: 17.99 }] } },
		],
	})
	expect(persisted.watches[0].knownPrices).toEqual({})
	expect(persisted.watches[0].observations).toEqual({})
	expect(notifications).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ title: expect.stringContaining('17,99') })])
	expect(providerCalls).toEqual([])
	expect(offerRequests.map(request => request.url)).toEqual([
		'https://int.bahn.de/web/api/angebote/tagesbestpreis',
		'https://int.bahn.de/web/api/angebote/tagesbestpreis',
	])
})
