import { describe, expect, it, vi } from 'vitest'
import { watchDayRows } from '../../src/lib/watch-view.js'
import { alertNotificationId, checkWatches, formatAlertBody, formatAlertTitle, resolveAlertNotification, watchableFilters, watchedDays, type FareAlert } from '../../src/lib/watch-check.js'
import {
	defaultFareOptions, emptyWatchState, hasActiveFilters, MAX_REPEAT_WEEKS, noFilters, REGIONAL_PRODUCTS,
	type Connection, type DayFares, type Watch,
} from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { OperatorProvider } from '../../src/lib/operators.js'
import { resolveCorridor } from '../../src/lib/flix-route.js'
import { flixParty } from '../../src/lib/operator-flix.js'
import { makeConnection, makeDbApi, makeFareAlert, makeLeg } from '../support/factories.js'

const station = (name: string) => ({ id: `id-${name}`, extId: name, name })

const watch = (over: Partial<Watch> = {}): Watch => ({
	id: 'w1',
	origin: station('Berlin Hbf'),
	destination: station('Muenchen Hbf'),
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: 30,
	days: 7,
	createdAt: 0,
	...emptyWatchState(),
	...over,
})

// A bare leg: no category, train number or station ids for a check to key on.
const connection = (price: number): Connection => makeConnection({
	departure: '2026-08-19T06:00:00Z',
	arrival: '2026-08-19T10:00:00Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	price,
	refreshToken: undefined,
	legs: [makeLeg({
		line: 'ICE 1', product: 'ICE', category: null, number: null, from: 'A', to: 'B',
		fromExtId: null, toExtId: null, departure: '', arrival: '',
	})],
})

/** Returns the given price for every day asked about. */
const apiReturning = (priceByDay: Record<string, number | null>, fallback: number | null = null): DbApi => makeDbApi({
	bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_from, _to, isoDay): Promise<DayFares> => {
		const price = isoDay in priceByDay ? priceByDay[isoDay] : fallback
		return {
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [{
				from: '', to: '', price, isBest: false, partial: false,
				connections: price === null ? [] : [connection(price)],
			}],
		}
	}),
})

/** Every day priced the same, which is all a history test needs. */
const api20 = (price: number): DbApi => apiReturning({}, price)

const NOW = new Date('2026-08-19T09:00:00Z')

it('does not report a rise from an unverified legacy first-class supplement', async () => {
	const day = '2026-08-20'
	const watched = watch({
		options: { ...defaultFareOptions(), firstClass: true }, dates: [day], threshold: null,
		knownPrices: { [day]: 12.9 }, notifiedPrices: { [day]: 12.9 },
	})
	const result = await checkWatches(api20(17.99), [watched], { now: NOW })
	expect(result.alerts).toEqual([])
	expect(result.watches[0].knownPrices[day]).toBe(17.99)
	expect(result.watches[0].firstClassVerifiedFrom).toEqual({ [day]: NOW.getTime() })
})

describe('watch state', () => {
	it('starts with no exact-day freshness claims', () => {
		expect(emptyWatchState().lastSeenAt).toEqual({})
	})
})

describe('checkWatches', () => {
	it.each([null, 25])('ignores a DB-listed Flix headline and alerts only on a complete %s fare', async ordinary => {
		const day = '2026-08-20'
		const listedFlix = connection(9.99)
		listedFlix.legs[0].line = 'FLX 20'
		const client = makeDbApi({
			bestPriceForDay: vi.fn(async () => ({
				isoDay: day,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 9.99, isBest: true, partial: false,
					connections: ordinary === null ? [listedFlix] : [listedFlix, connection(ordinary)],
				}],
			})),
		})
		const result = await checkWatches(client, [watch({ dates: [day] })], {
			now: NOW, daysPerRun: 1, spacingMs: 0,
		})
		expect(result.alerts.map(alert => alert.price)).toEqual(ordinary === null ? [] : [ordinary])
		expect(result.watches[0].knownPrices[day]).toBe(ordinary ?? undefined)
		expect(client.bestPriceForDay).toHaveBeenCalledTimes(1)
		expect(client.fareLadder).not.toHaveBeenCalled()
	})

	it('alerts when a fare is at or below the threshold', async () => {
		const api = apiReturning({}, 25)
		const { alerts } = await checkWatches(api, [watch({ threshold: 30 })], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(1)
		expect(alerts[0].price).toBe(25)
		expect(alerts[0].route).toBe('Berlin Hbf \u2192 Muenchen Hbf')
	})

	it('does not alert when the fare is above the threshold', async () => {
		const api = apiReturning({}, 45)
		const { alerts } = await checkWatches(api, [watch({ threshold: 30 })], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(0)
	})

	it('compares threshold in rounded integer cents at FX boundaries', async () => {
		const reached = await checkWatches(apiReturning({}, 20.9018), [watch({ threshold: 20.9 })], {
			daysPerRun: 1, spacingMs: 0, now: NOW,
		})
		expect(reached.alerts).toHaveLength(1)
		expect(reached.alerts[0].reason).toBe('threshold')

		const above = await checkWatches(apiReturning({}, 20.906), [watch({ threshold: 20.9 })], {
			daysPerRun: 1, spacingMs: 0, now: NOW,
		})
		expect(above.alerts).toHaveLength(0)
	})

	it('alerts exactly at the threshold', async () => {
		const api = apiReturning({}, 30)
		const { alerts } = await checkWatches(api, [watch({ threshold: 30 })], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(1)
	})

	it('does not repeat an alert for a fare that merely stays cheap', async () => {
		const api = apiReturning({}, 25)
		const first = await checkWatches(api, [watch()], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(first.alerts).toHaveLength(1)

		// Feed the updated state back in, as the runner does.
		const second = await checkWatches(api, [{ ...first.watches[0], cursor: 0 }], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(0)
	})

	it('refreshes the exact day timestamp when the complete fare is unchanged', async () => {
		const isoDay = '2026-09-04'
		const later = new Date('2026-08-19T09:45:00Z')
		const first = await checkWatches(
			apiReturning({}, 25),
			[watch({ dates: [isoDay] })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		const second = await checkWatches(
			apiReturning({}, 25),
			first.watches,
			{ daysPerRun: 1, spacingMs: 0, now: later },
		)

		expect(first.watches[0].lastSeenAt).toEqual({ [isoDay]: NOW.getTime() })
		expect(second.watches[0].lastSeenAt).toEqual({ [isoDay]: later.getTime() })
		expect(second.watches[0].observations?.[isoDay]).toHaveLength(1)
	})

	it('alerts again when the fare drops below the last announced price', async () => {
		const first = await checkWatches(apiReturning({}, 25), [watch()], { daysPerRun: 1, spacingMs: 0, now: NOW })
		const second = await checkWatches(
			apiReturning({}, 19),
			[{ ...first.watches[0], cursor: 0 }],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(second.alerts).toHaveLength(1)
		expect(second.alerts[0].price).toBe(19)
		expect(second.alerts[0].previousPrice).toBe(25)
	})

	it('does not restate a first new low as separate booking guidance', async () => {
		const dates = ['2026-09-04']
		const first = await checkWatches(
			apiReturning({}, 60),
			[watch({ threshold: null, dates })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		const second = await checkWatches(
			apiReturning({}, 40),
			[{ ...first.watches[0], cursor: 0 }],
			{ daysPerRun: 1, spacingMs: 0, now: new Date(NOW.getTime() + 60_000) },
		)

		expect(second.alerts[0].guidance).toBeNull()
		expect(formatAlertBody(second.alerts[0])).toMatch(/vorher 60,00 €\.$/)
		expect(formatAlertBody(second.alerts[0])).not.toMatch(/Tiefstpreis|Prognose/)
	})

	it('marks a return to an earlier low as a useful second chance', async () => {
		const dates = ['2026-09-04']
		const first = await checkWatches(
			apiReturning({}, 40),
			[watch({ threshold: null, dates })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		const rise = await checkWatches(
			apiReturning({}, 60),
			first.watches,
			{ daysPerRun: 1, spacingMs: 0, now: new Date(NOW.getTime() + 60_000) },
		)
		const returned = await checkWatches(
			apiReturning({}, 40),
			rise.watches,
			{ daysPerRun: 1, spacingMs: 0, now: new Date(NOW.getTime() + 120_000) },
		)

		expect(returned.alerts[0].guidance).toEqual({ kind: 'returned-low' })
		expect(formatAlertBody(returned.alerts[0])).toMatch(/Wieder beim beobachteten Tiefstpreis/)
	})

	it('warns when a threshold hit still sits above the previously observed low', async () => {
		const dates = ['2026-09-04']
		const first = await checkWatches(
			apiReturning({}, 40),
			[watch({ threshold: 55, dates })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		const rise = await checkWatches(
			apiReturning({}, 60),
			first.watches,
			{ daysPerRun: 1, spacingMs: 0, now: new Date(NOW.getTime() + 60_000) },
		)
		const lower = await checkWatches(
			apiReturning({}, 50),
			rise.watches,
			{ daysPerRun: 1, spacingMs: 0, now: new Date(NOW.getTime() + 120_000) },
		)

		expect(lower.alerts[0].guidance).toEqual({ kind: 'above-prior-low', difference: 10 })
		expect(formatAlertBody(lower.alerts[0])).toMatch(/10,00 € über früherem Tiefstpreis; keine Prognose/)
	})

	it('advances the cursor so a later run checks different days', async () => {
		const api = apiReturning({}, 99)
		const { watches } = await checkWatches(api, [watch({ days: 7 })], { daysPerRun: 3, spacingMs: 0, now: NOW })
		expect(watches[0].cursor).toBe(3)

		const { watches: next } = await checkWatches(api, watches, { daysPerRun: 3, spacingMs: 0, now: NOW })
		expect(next[0].cursor).toBe(6)
	})

	it('wraps the cursor around the end of the window', async () => {
		const api = apiReturning({}, 99)
		const { watches } = await checkWatches(api, [watch({ days: 7, cursor: 6 })], { daysPerRun: 3, spacingMs: 0, now: NOW })
		expect(watches[0].cursor).toBe(2)
	})

	it('only requests the slice, not the whole window', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(api, [watch({ days: 28 })], { daysPerRun: 4, spacingMs: 0, now: NOW })
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(4)
	})

	it('forgets prices for days that have passed', async () => {
		const stale = watch({
			knownPrices: { '2020-01-01': 10 },
			notifiedPrices: { '2020-01-01': 10 },
			lastSeenAt: { '2020-01-01': 1 },
		})
		const { watches } = await checkWatches(apiReturning({}, 99), [stale], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(watches[0].knownPrices['2020-01-01']).toBeUndefined()
		expect(watches[0].notifiedPrices['2020-01-01']).toBeUndefined()
		expect(watches[0].lastSeenAt?.['2020-01-01']).toBeUndefined()
	})

	it('ignores days the API returns no price for', async () => {
		const api = apiReturning({}, null)
		const { alerts, watches } = await checkWatches(api, [watch()], { daysPerRun: 2, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(0)
		expect(Object.keys(watches[0].knownPrices)).toHaveLength(0)
		expect(watches[0].lastSeenAt).toEqual({})
	})

	it('respects the watch filters when deciding what counts as a hit', async () => {
		// The only connection has one change, but the watch demands a direct train.
		const api: DbApi = makeDbApi({
			bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_f, _t, isoDay): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 20, isBest: false, partial: false,
					connections: [{ ...connection(20), durationMs: 9 * 3600_000 }],
				}],
			})),
		})
		const { alerts } = await checkWatches(
			api,
			[watch({ filters: { ...noFilters(), maxDurationHours: 4 } })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(alerts).toHaveLength(0)
	})

	it('keeps each watch independent', async () => {
		const api = apiReturning({}, 25)
		const { alerts } = await checkWatches(
			api,
			[watch({ id: 'a', threshold: 30 }), watch({ id: 'b', threshold: 10 })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(alerts.map(a => a.watchId)).toEqual(['a'])
	})
})

describe('watching exact travel days', () => {
	// The rolling window is wrong for the traveller who already knows the date:
	// it spends the request budget on days they will never book, and only comes
	// back to theirs when the cursor wraps.
	it('asks only about the days the watch names', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(
			api,
			[watch({ days: 28, dates: ['2026-09-04', '2026-09-11'] })],
			{ daysPerRun: 6, spacingMs: 0, now: NOW },
		)
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(2)
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked.sort()).toEqual(['2026-09-04', '2026-09-11'])
	})

	// The point of a dated watch: a handful of days fits inside one run's budget,
	// so the day the traveller cares about is re-priced every cycle instead of
	// waiting for a cursor to come back round a 28-day window.
	it('re-checks the same named days on every run', async () => {
		const api = apiReturning({}, 99)
		const dates = ['2026-09-01', '2026-09-04', '2026-09-11']
		const first = await checkWatches(api, [watch({ dates })], { daysPerRun: 6, spacingMs: 0, now: NOW })
		expect(Object.keys(first.watches[0].knownPrices).sort()).toEqual(dates)

		await checkWatches(api, first.watches, { daysPerRun: 6, spacingMs: 0, now: NOW })
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked.slice(3).sort()).toEqual(dates)
	})

	// More named days than one run can afford still rotates: the shared request
	// budget is not negotiable just because the days were typed by hand.
	it('falls back to a rotating slice when a watch names more days than a run affords', async () => {
		const api = apiReturning({}, 99)
		const dates = ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05']
		await checkWatches(api, [watch({ dates })], { daysPerRun: 2, spacingMs: 0, now: NOW })
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(2)
	})

	it('spends nothing once the travel day has passed', async () => {
		const api = apiReturning({}, 10)
		const { alerts } = await checkWatches(
			api,
			[watch({ dates: ['2026-08-18', '2020-01-01'], threshold: 999 })],
			{ daysPerRun: 6, spacingMs: 0, now: NOW },
		)
		expect(api.bestPriceForDay).not.toHaveBeenCalled()
		expect(alerts).toHaveLength(0)
	})

	it('checks an explicitly named travel day that is today through journeys', async () => {
		const client = apiReturning({}, null)
		vi.mocked(client.journeysAt).mockResolvedValue([{
			...connection(25),
			departure: '2026-08-19T12:00:00Z',
			arrival: '2026-08-19T16:00:00Z',
		}])
		const { watches } = await checkWatches(
			client,
			[watch({ dates: ['2026-08-19'], threshold: 30 })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(client.journeysAt).toHaveBeenCalled()
		expect(client.bestPriceForDay).not.toHaveBeenCalled()
		expect(watches[0].knownPrices['2026-08-19']).toBe(25)
	})

	it('ends today once no future departure remains', async () => {
		const client = apiReturning({}, null)
		vi.mocked(client.journeysAt).mockResolvedValue([])
		const first = await checkWatches(
			client,
			[watch({ dates: ['2026-08-19', '2026-08-20'] })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(first.watches[0].completedDays).toEqual(['2026-08-19'])
		expect(watchedDays(first.watches[0], '2026-08-19')).toEqual(['2026-08-20'])
	})
})

/**
 * A watch WITHOUT a limit reports every new low - that is the whole reason it
 * exists. The switch that used to turn this on is gone: it asked the traveller
 * to model the detection algorithm, and the answer follows from whether they
 * gave a limit at all.
 */
describe('alerting on any drop', () => {
	const dated = (over: Partial<Watch> = {}) =>
		watch({ dates: ['2026-09-04'], threshold: null, ...over })

	it('says nothing on the first run, when there is no previous price to fall from', async () => {
		const { alerts } = await checkWatches(apiReturning({}, 80), [dated()], { spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(0)
	})

	it('alerts on any new low when no limit was given', async () => {
		const first = await checkWatches(apiReturning({}, 80), [dated()], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 65), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(1)
		expect(second.alerts[0].reason).toBe('drop')
		expect(second.alerts[0].previousPrice).toBe(80)
	})

	it('stays quiet when the price rises or holds', async () => {
		const first = await checkWatches(apiReturning({}, 80), [dated()], { spacingMs: 0, now: NOW })
		const held = await checkWatches(apiReturning({}, 80), first.watches, { spacingMs: 0, now: NOW })
		expect(held.alerts).toHaveLength(0)
		const risen = await checkWatches(apiReturning({}, 95), first.watches, { spacingMs: 0, now: NOW })
		expect(risen.alerts).toHaveLength(0)
	})

	it('does not announce the same drop twice', async () => {
		const first = await checkWatches(apiReturning({}, 80), [dated()], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 65), first.watches, { spacingMs: 0, now: NOW })
		const third = await checkWatches(apiReturning({}, 65), second.watches, { spacingMs: 0, now: NOW })
		expect(third.alerts).toHaveLength(0)
	})

	it('still reports crossing the limit as a limit hit', async () => {
		const limited = watch({ dates: ['2026-09-04'], threshold: 20 })
		const first = await checkWatches(apiReturning({}, 80), [limited], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 15), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts[0].reason).toBe('threshold')
	})

	// A limit is a statement about which prices are worth a message. Reporting a
	// fall from 80 to 65 EUR against a 20 EUR limit is the app answering a
	// question the traveller did not ask, and the second such message is when
	// they stop reading the third.
	it('says nothing about a fall that stays above the limit', async () => {
		const limited = watch({ dates: ['2026-09-04'], threshold: 20 })
		const first = await checkWatches(apiReturning({}, 80), [limited], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 65), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(0)
	})
})

describe('alert text', () => {
	const alert: FareAlert = makeFareAlert({
		watchId: 'w', route: 'A \u2192 B', isoDay: '2026-08-09',
		price: 27.99, previousPrice: null, departure: null, threshold: 28, reason: 'threshold',
	})

	// The title is the news (PN1, 2026-08 design); the route moves into the
	// body, where a collapsed notification still shows it after the price.
	it('leads with what happened and the price', () => {
		expect(formatAlertTitle(alert)).toBe('Neuer Tiefstpreis: 27,99 €')
	})

	it('names the route, the day and how far under the limit the price sits', () => {
		expect(formatAlertBody(alert)).toBe('A \u2192 B, So, 9. Aug. \u00b7 0,01 € unter deinem Limit.')
	})

	it('does not invent a distance to a limit the price only met', () => {
		expect(formatAlertBody({ ...alert, price: 28 })).toBe('A \u2192 B, So, 9. Aug. \u00b7 genau dein Limit.')
	})

	it('mentions the previous price only when it actually dropped', () => {
		expect(formatAlertBody({ ...alert, previousPrice: 40 }))
			.toBe('A \u2192 B, So, 9. Aug. \u00b7 vorher 40,00 € \u00b7 0,01 € unter deinem Limit.')
		expect(formatAlertBody({ ...alert, previousPrice: 20 })).not.toContain('vorher')
	})

	// A drop above the limit must not claim the limit was met - that reads as
	// "buy now" for a fare the traveller said was too expensive.
	it('does not quote the limit for a drop that never reached it', () => {
		const body = formatAlertBody({ ...alert, price: 65, previousPrice: 80, reason: 'drop' })
		expect(body).toBe('A \u2192 B, So, 9. Aug. \u00b7 vorher 80,00 €.')
		expect(body).not.toContain('Limit')
	})

	// Without it the alert answers a different question than the one the person
	// with a 09:00 meeting asked, and does not say so.
	it('names the departure, so it is clear which train is meant', () => {
		// 06:00 UTC on 9 August is 08:00 in Berlin.
		const body = formatAlertBody({ ...alert, departure: '2026-08-09T06:00:00Z' })
		expect(body).toBe('A \u2192 B, So, 9. Aug., 08:00 \u00b7 0,01 € unter deinem Limit.')
	})

	it('reports a fall as a fall when there is no limit to compare against', () => {
		const body = formatAlertBody({ ...alert, threshold: null, previousPrice: 40, reason: 'drop' })
		expect(body).toBe('A \u2192 B, So, 9. Aug. \u00b7 vorher 40,00 €.')
		expect(body).not.toContain('Limit')
		expect(formatAlertBody({ ...alert, threshold: null, reason: 'drop' })).toBe('A \u2192 B, So, 9. Aug. \u00b7 Preis gefallen.')
	})

	// A price that came back is not a new low, and the title must not say so.
	it('names a returning low and a fall that stays above the earlier one as what they are', () => {
		const returned: FareAlert = {
			...alert, guidance: { kind: 'returned-low' },
		}
		expect(formatAlertTitle(returned)).toBe('Wieder am Tiefstpreis: 27,99 €')
		const above: FareAlert = {
			...alert, price: 30, guidance: { kind: 'above-prior-low', difference: 10 },
		}
		expect(formatAlertTitle(above)).toBe('Preis gefallen: 30,00 €')
		expect(formatAlertBody(above)).toMatch(/10,00 € über früherem Tiefstpreis; keine Prognose\./)
	})

	// A price-first title is the shape of good news, and on a fare
	// that just climbed it reads as one.
	it('does not dress a rise up as a price', () => {
		const risen: FareAlert = { ...alert, price: 69.9, previousPrice: 29.9, reason: 'rise' }
		expect(formatAlertTitle(risen)).toBe('Preis steigt: 69,90 € (+134 %)')
		expect(formatAlertBody(risen)).toBe('A \u2192 B, So, 9. Aug. \u00b7 vorher 29,90 €.')
		expect(formatAlertTitle({ ...risen, previousPrice: null })).toBe('Preis steigt: 69,90 €')
	})
})

describe('which train the price belongs to', () => {
	// The day carries six time-of-day intervals and the traveller is rarely free
	// across all of them, so the alert has to say which one it found.
	it('carries the departure of the connection it priced', async () => {
		const { alerts } = await checkWatches(apiReturning({}, 25), [watch()], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(alerts[0].departure).toBe('2026-08-19T06:00:00Z')
		expect(formatAlertBody(alerts[0])).toContain('08:00')
	})

	// A watch created under "Abfahrt ab 06:00" carries that window as a filter,
	// and the background check has to answer inside it or the alert means a
	// train the traveller cannot take.
	it('prices only inside the watch time window', async () => {
		// Berlin is UTC+2 in August: the first arrives 08:45, the second 13:15.
		const morning = { ...connection(19), departure: '2026-08-20T04:30:00Z', arrival: '2026-08-20T06:45:00Z' }
		const midday = { ...connection(9), departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T11:15:00Z' }
		const api: DbApi = makeDbApi({
			bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_f, _t, isoDay): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{ from: '', to: '', price: 9, isBest: true, partial: false, connections: [morning, midday] }],
			})),
		})
		// "I have to be there by 09:00": only the morning train qualifies, so the
		// cheaper 9 EUR midday fare must not be the one reported.
		const { alerts } = await checkWatches(
			api,
			[watch({ threshold: 30, filters: { ...noFilters(), arrivalBeforeMinutes: 9 * 60 } })],
			{ daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(alerts[0].price).toBe(19)
		expect(formatAlertBody(alerts[0])).toContain('06:30')
	})
})

describe('a watch without a price limit', () => {
	const limitless = (over: Partial<Watch> = {}) =>
		watch({ dates: ['2026-09-04'], threshold: null, ...over })

	// Someone who named the 14th of September cannot say what a good fare for it
	// is. Without a limit the watch has no other reason to ever speak, so the
	// drop alert is its behaviour rather than an option it might be missing.
	it('reports a new low without being asked for the drop option', async () => {
		const first = await checkWatches(apiReturning({}, 80), [limitless()], { spacingMs: 0, now: NOW })
		expect(first.alerts).toHaveLength(0)
		const second = await checkWatches(apiReturning({}, 65), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(1)
		expect(second.alerts[0].reason).toBe('drop')
	})

	it('never claims a fare met a limit it does not have', async () => {
		const first = await checkWatches(apiReturning({}, 80), [limitless()], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 1), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts[0].reason).toBe('drop')
		expect(formatAlertBody(second.alerts[0])).not.toContain('Limit')
	})
})

/**
 * Reported for a watch on FIXED days and for nothing else, and no longer a
 * switch. A named travel day cannot be swapped, so the cheap fare selling out
 * is the most actionable thing that can happen to it; a rolling window always
 * has another day, and there the same message is noise.
 */
describe('the cheap contingent selling out', () => {
	const dated = (over: Partial<Watch> = {}) =>
		watch({ dates: ['2026-09-04'], threshold: 20, ...over })

	it('stays quiet for a rolling window, where another day is always available', async () => {
		const rolling = watch({ days: 14, threshold: 20 })
		const first = await checkWatches(apiReturning({}, 29.9), [rolling], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts.filter(alert => alert.reason === 'rise')).toHaveLength(0)
	})

	// A weekday rule is a fixed set of travel days too - the commuter rides on
	// Mondays and cannot move that.
	it('reports it for a weekday rule as well', async () => {
		// One weekday, one week ahead: exactly one day, so both runs re-check it
		// rather than rotating onto a day with no previous price to rise from.
		const repeating = watch({ days: 14, threshold: 20, repeat: { weekdays: [0], weeks: 1 } })
		const first = await checkWatches(apiReturning({}, 29.9), [repeating], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts.some(alert => alert.reason === 'rise')).toBe(true)
	})

	it('reports a jump to the next price bucket', async () => {
		const first = await checkWatches(apiReturning({}, 29.9), [dated()], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(1)
		expect(second.alerts[0].reason).toBe('rise')
		expect(second.alerts[0].previousPrice).toBe(29.9)
	})

	// A different train happening to be cheapest today is not a contingent
	// selling out, and a notification for it is noise.
	it('ignores a wobble below the ratio', async () => {
		const first = await checkWatches(apiReturning({}, 29.9), [dated()], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 32.9), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts).toHaveLength(0)
	})

	it('says it once per step up, not once per run', async () => {
		const first = await checkWatches(apiReturning({}, 29.9), [dated()], { spacingMs: 0, now: NOW })
		const risen = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		const held = await checkWatches(apiReturning({}, 69.9), risen.watches, { spacingMs: 0, now: NOW })
		expect(held.alerts).toHaveLength(0)
		const higher = await checkWatches(apiReturning({}, 119.9), held.watches, { spacingMs: 0, now: NOW })
		expect(higher.alerts.map(a => a.reason)).toEqual(['rise'])
	})

	// The whole point of hearing that a fare is gone is hearing when it is back.
	it('lets the fare coming back be news again', async () => {
		const first = await checkWatches(apiReturning({}, 29.9), [dated()], { spacingMs: 0, now: NOW })
		const risen = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		const back = await checkWatches(apiReturning({}, 19.9), risen.watches, { spacingMs: 0, now: NOW })
		expect(back.alerts).toHaveLength(1)
		expect(back.alerts[0].reason).toBe('threshold')
		expect(back.alerts[0].price).toBe(19.9)
	})

	// One notification, not two contradicting each other in the same run.
	it('does not also call the risen fare a hit against the limit', async () => {
		const first = await checkWatches(apiReturning({}, 29.9), [dated({ threshold: 200 })], { spacingMs: 0, now: NOW })
		const second = await checkWatches(apiReturning({}, 69.9), first.watches, { spacingMs: 0, now: NOW })
		expect(second.alerts.map(a => a.reason)).toEqual(['rise'])
		const held = await checkWatches(apiReturning({}, 69.9), second.watches, { spacingMs: 0, now: NOW })
		expect(held.alerts).toHaveLength(0)
	})
})

describe('a recurring watch', () => {
	// NOW is Wednesday 2026-08-19, so a Mon/Thu rule two weeks out covers
	// exactly these four days.
	const monThu = (weeks: number) => watch({ repeat: { weekdays: [0, 3], weeks } })

	it('asks about the named weekdays and nothing else', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(api, [monThu(2)], { daysPerRun: 6, spacingMs: 0, now: NOW })
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked.sort()).toEqual(['2026-08-20', '2026-08-24', '2026-08-27', '2026-08-31'])
	})

	// The reason the rule exists rather than sixteen typed dates: a stored list
	// runs out and the watch falls silent, a rule is re-expanded from today.
	it('moves forward with the calendar instead of running out', async () => {
		const api = apiReturning({}, 99)
		const later = new Date('2026-10-19T09:00:00Z')
		await checkWatches(api, [monThu(2)], { daysPerRun: 6, spacingMs: 0, now: later })
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked.sort()).toEqual(['2026-10-22', '2026-10-26', '2026-10-29', '2026-11-02'])
	})

	// Past the timetable period DB sells nothing, so a longer rule would spend a
	// request per run on days that cannot be booked.
	it('reaches no further than the sales window allows', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(api, [monThu(52)], { daysPerRun: 99, spacingMs: 0, now: NOW })
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => String(call[2])).sort()
		expect(asked.length).toBe(MAX_REPEAT_WEEKS * 2)
		expect(asked[asked.length - 1] <= '2026-11-12').toBe(true)
	})

	// The budget is not negotiable just because the days came from a rule.
	it('still rotates through a slice rather than checking every day', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(api, [monThu(8)], { daysPerRun: 6, spacingMs: 0, now: NOW })
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(6)
	})

	it('outranks the dates the watch was created from', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(
			api,
			[watch({ dates: ['2026-09-04'], repeat: { weekdays: [0], weeks: 1 } })],
			{ daysPerRun: 6, spacingMs: 0, now: NOW },
		)
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked).toEqual(['2026-08-24'])
	})

	// An empty rule is not a watch that covers nothing; it is a watch with no
	// rule, and it falls back to the days it already had.
	it('falls back to its dates when the rule names no weekday', async () => {
		const api = apiReturning({}, 99)
		await checkWatches(
			api,
			[watch({ dates: ['2026-09-04'], repeat: { weekdays: [], weeks: 4 } })],
			{ daysPerRun: 6, spacingMs: 0, now: NOW },
		)
		const asked = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(asked).toEqual(['2026-09-04'])
	})
})

/**
 * What the run found, kept per day rather than rolled up.
 *
 * The old 60-point summary of window lows could say the price moved and
 * nothing else. The Merkliste has to show the fares themselves - times, changes,
 * lines - and let a point in the history be tapped, and neither is derivable
 * from a rollup.
 */
describe('observations', () => {
	it('records the observed fare for each day it checked', async () => {
		const api = apiReturning({ '2026-08-20': 42, '2026-08-21': 55 }, 99)
		const { watches } = await checkWatches(api, [watch({})], { daysPerRun: 2, spacingMs: 0, now: NOW })
		expect(watches[0].observations?.['2026-08-20']?.at(-1)?.price).toBe(42)
		expect(watches[0].observations?.['2026-08-21']?.at(-1)?.price).toBe(55)
	})

	it('carries the connection behind the price, so the table can render and book it', async () => {
		const { watches } = await checkWatches(api20(42), [watch({})], { daysPerRun: 1, spacingMs: 0, now: NOW })
		const stored = watches[0].observations?.['2026-08-20']?.at(-1)?.connection
		expect(stored?.departure).toBe('2026-08-19T06:00:00Z')
		expect(stored?.lines).toEqual(['ICE 1'])
		expect(stored?.changes).toBe(0)
	})

	it('adds no point when the same day comes back at the same price', async () => {
		const first = await checkWatches(api20(60), [watch({})], { daysPerRun: 1, spacingMs: 0, now: NOW })
		const soon = new Date(NOW.getTime() + 15 * 60_000)
		const second = await checkWatches(api20(60), [{ ...first.watches[0], cursor: 0 }], { daysPerRun: 1, spacingMs: 0, now: soon })
		expect(second.watches[0].observations?.['2026-08-20']).toHaveLength(1)
	})

	// The old rollup thinned by time, so a real move inside the hour was lost.
	// That move is exactly what this store exists to keep.
	it('adds a point as soon as the price moves, however soon after the last one', async () => {
		const first = await checkWatches(api20(60), [watch({})], { daysPerRun: 1, spacingMs: 0, now: NOW })
		const soon = new Date(NOW.getTime() + 10 * 60_000)
		const second = await checkWatches(api20(30), [{ ...first.watches[0], cursor: 0 }], { daysPerRun: 1, spacingMs: 0, now: soon })
		expect(second.watches[0].observations?.['2026-08-20']?.map(point => point.price)).toEqual([60, 30])
	})

	it('never stores a partial fare, which is not this route\'s price', async () => {
		const api: DbApi = makeDbApi({
			bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_f, _t, isoDay): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 5, isBest: true, partial: true,
					connections: [{ ...connection(5), hasPartialPrice: true }],
				}],
			})),
		})
		const { watches } = await checkWatches(api, [watch({})], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(watches[0].observations).toEqual({})
	})

	it('drops a day that has left the watched window', async () => {
		const stale = {
			'2026-08-01': [{ at: 1, price: 20, connection: null }],
			'2026-08-25': [{ at: 1, price: 90, connection: null }],
		}
		const { watches } = await checkWatches(
			apiReturning({}, 90),
			[watch({ dates: ['2026-08-25'], observations: stale })],
			{ daysPerRun: 6, spacingMs: 0, now: NOW },
		)
		expect(Object.keys(watches[0].observations ?? {})).toEqual(['2026-08-25'])
	})
})

describe('paused watches', () => {
	it('are returned untouched and cost no request', async () => {
		const api = apiReturning({}, 10)
		const paused = { ...watch({ threshold: 999 }), paused: true }
		const { watches, alerts } = await checkWatches(api, [paused], { daysPerRun: 3, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(0)
		expect(watches[0]).toBe(paused)
		expect(api.bestPriceForDay).not.toHaveBeenCalled()
	})
})

describe('partial fares', () => {
	it('never alerts on a price that covers only part of the route', async () => {
		const api: DbApi = makeDbApi({
			bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_f, _t, isoDay): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 5, isBest: true, partial: true,
					connections: [{ ...connection(5), hasPartialPrice: true }],
				}],
			})),
		})
		const { alerts } = await checkWatches(api, [watch({ threshold: 100 })], { daysPerRun: 1, spacingMs: 0, now: NOW })
		expect(alerts).toHaveLength(0)
	})
})

describe('resolving a tapped notification back to its day', () => {
	// The whole deep link rests on this: the OS hands back an id and nothing
	// else, so the day has to be recovered by hashing the candidates.
	const TODAY = '2026-08-06'
	const dated = watch({ id: 'w1', dates: ['2026-08-09', '2026-08-14'], days: 7 })

	it('finds the watch and the exact day behind an id', () => {
		const id = alertNotificationId('w1', '2026-08-14', 'drop')
		expect(resolveAlertNotification(id, [dated], TODAY))
			.toEqual({ watchId: 'w1', isoDay: '2026-08-14', reason: 'drop' })
	})

	it('resolves a rise alert too, which carries a different id for the same day', () => {
		const drop = alertNotificationId('w1', '2026-08-09', 'drop')
		const rise = alertNotificationId('w1', '2026-08-09', 'rise')
		expect(rise).not.toBe(drop)
		expect(resolveAlertNotification(rise, [dated], TODAY)?.isoDay).toBe('2026-08-09')
		// The rating invitation reads this to stay quiet after bad news (11a).
		expect(resolveAlertNotification(rise, [dated], TODAY)?.reason).toBe('rise')
		expect(resolveAlertNotification(drop, [dated], TODAY)?.reason).toBe('drop')
	})

	it('keeps the released ids for a key with an astral character', () => {
		// Values from v1.28.5's charCodeAt hash: an emoji contributes only its
		// high surrogate, and scheduled notifications still carry these ids.
		expect(alertNotificationId('w\u{1F686}1', '2026-08-14', 'drop')).toBe(622850036)
		expect(alertNotificationId('w\u{1F686}1', '2026-08-14', 'rise')).toBe(1451939191)
	})

	it('tells two watches on the same day apart', () => {
		const other = watch({ id: 'w2', dates: ['2026-08-09'], days: 7 })
		const id = alertNotificationId('w2', '2026-08-09', 'drop')
		expect(resolveAlertNotification(id, [dated, other], TODAY)?.watchId).toBe('w2')
	})

	it('returns nothing for an id no current watch can produce', () => {
		// Android's grouped summary carries no single alert's id, and a watch
		// deleted since the alert fired cannot be resolved either. Both must land
		// on "no day" rather than on the wrong one.
		expect(resolveAlertNotification(12345678, [dated], TODAY)).toBeNull()
		expect(resolveAlertNotification(alertNotificationId('gone', '2026-08-09', 'drop'), [dated], TODAY)).toBeNull()
	})

	it('produces a valid 32-bit notification id', () => {
		// A value outside this range is silently dropped by Android.
		for (const day of ['2026-08-09', '2026-12-31']) {
			const id = alertNotificationId('w1', day, 'drop')
			expect(Number.isInteger(id)).toBe(true)
			expect(id).toBeGreaterThanOrEqual(0)
			expect(id).toBeLessThan(2147483647)
		}
	})
})

/**
 * A watch may only carry filters the background run can actually apply.
 *
 * `minPunctualPercent` needs the 315 KB punctuality table, which the Background
 * Runner deliberately does not ship, and `cheapestUnderFilters` takes no lookup
 * to pass one through. Storing it on a watch therefore promised a narrowing that
 * never happened: the watch alerted on trains the day view hid.
 */
describe('filters a watch is allowed to keep', () => {
	it('drops the punctuality filter, which the background run cannot apply', () => {
		const kept = watchableFilters({ ...noFilters(), minPunctualPercent: 80 })
		expect(kept.minPunctualPercent).toBeNull()
	})

	it('keeps every filter the run can apply', () => {
		const asked = {
			...noFilters(),
			minPunctualPercent: 80,
			maxOccupancy: 2,
			excludeDisrupted: true,
			maxDurationHours: 6,
			departureAfterMinutes: 480,
			excludeBus: true,
			overnight: 'exclude' as const,
		}
		const kept = watchableFilters(asked)
		expect(kept).toEqual({ ...asked, minPunctualPercent: null })
	})

	it('alerts on a train the punctuality filter would have hidden, and says nothing false about it', async () => {
		// The bug this exists to prevent: the runner has no punctuality lookup, so
		// a stored 80 % filter silently matched everything. Stripping it makes the
		// watch honest rather than making the alert disappear.
		const api = apiReturning({}, 25)
		const asked = watchableFilters({ ...noFilters(), minPunctualPercent: 80 })
		const { alerts } = await checkWatches(
			api, [watch({ threshold: 30, filters: asked })], { daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		expect(alerts).toHaveLength(1)
		expect(hasActiveFilters(asked)).toBe(false)
	})
})

/**
 * The one circumstance that changes the decision, carried in the message.
 *
 * Both values ride in the response the price came from, so this costs no
 * request. It labels rather than suppresses: a cheap disrupted day is still
 * reported, with the reason, because whether 29.99 EUR is worth a diversion is
 * the traveller's call and not the app's.
 */
describe('context in an alert', () => {
	const withConnection = (over: Partial<Connection>): DbApi => makeDbApi({
		bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async (_from, _to, isoDay): Promise<DayFares> => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [{
				from: '', to: '', price: 25, isBest: false, partial: false,
				connections: [{ ...connection(25), ...over }],
			}],
		})),
	})

	const alertFrom = async (api: DbApi): Promise<FareAlert> => {
		const { alerts } = await checkWatches(
			api, [watch({ threshold: 30 })], { daysPerRun: 1, spacingMs: 0, now: NOW },
		)
		return alerts[0]
	}

	it('carries the occupancy of the connection the price belongs to', async () => {
		const alert = await alertFrom(withConnection({ occupancy: { first: 1, second: 1 } }))
		expect(alert.occupancy).toBe(1)
		expect(formatAlertBody(alert)).toMatch(/geringe Auslastung/)
	})

	it('names a major disruption instead of the occupancy', async () => {
		const alert = await alertFrom(withConnection({ disruption: 'HOCH', occupancy: { first: 1, second: 1 } }))
		expect(alert.disrupted).toBe(true)
		expect(formatAlertBody(alert)).toMatch(/Störung|Stoerung/)
		// One clause, never two - the notification is truncated when collapsed.
		expect(formatAlertBody(alert)).not.toMatch(/Auslastung/)
	})

	it('reports a price without inventing context DB did not give', async () => {
		// 0 is DB's own "no forecast", which is a value rather than an absence -
		// what matters is that it never reaches the text.
		const alert = await alertFrom(withConnection({ occupancy: null }))
		expect(alert.occupancy).toBe(0)
		expect(alert.disrupted).toBe(false)
		expect(formatAlertBody(alert)).not.toMatch(/Auslastung|St\\u00f6rung|Stoerung/)
	})

	it('says nothing for an alert stored before the field existed', () => {
		// `undefined` used to print "DB erwartete undefined Auslastung" - a missing
		// value must stay missing rather than becoming one.
		// Exactly the keys an alert of that build carried; everything added since
		// is absent from the stored object, as it is after JSON.parse.
		const storedKeys = new Set<string>([
			'watchId', 'route', 'isoDay', 'price', 'previousPrice', 'threshold', 'departure', 'reason',
		])
		const legacy: FareAlert = makeFareAlert({
			watchId: 'w1', route: 'A -> B', isoDay: '2026-08-20', price: 25,
			previousPrice: null, threshold: 30, departure: null, reason: 'threshold',
		})
		for (const key of Object.keys(legacy)) {
			if (!storedKeys.has(key)) {
				Reflect.deleteProperty(legacy, key)
			}
		}
		expect(new Set(Object.keys(legacy))).toEqual(storedKeys)
		expect(formatAlertBody(legacy)).not.toMatch(/undefined|Auslastung/)
	})

	it('still alerts on a disrupted day rather than hiding it', async () => {
		const alert = await alertFrom(withConnection({ disruption: 'HOCH' }))
		expect(alert.price).toBe(25)
	})

	it('keeps the price ahead of the context, so a truncated message still pays', async () => {
		const alert = await alertFrom(withConnection({ occupancy: { first: 1, second: 1 } }))
		const body = formatAlertBody(alert)
		expect(body.indexOf('25.00 EUR')).toBeLessThan(body.indexOf('Auslastung'))
	})

	it('ignores routine notices, which ride on every connection of the day', async () => {
		const alert = await alertFrom(withConnection({ disruption: 'NIEDRIG' }))
		expect(alert.disrupted).toBe(false)
	})
})

/**
 * The competing-operator half of a background run.
 *
 * The runner is where this is dangerous: it has its own budget per user every
 * fifteen minutes, and a notification id collision means one alert silently
 * erases another. Both are asserted here rather than hoped for.
 */
describe('FlixTrain in the background check', () => {
	// Real coordinates, because the route gate matches on them and nothing
	// happens at all without a resolvable corridor.
	const geo = (name: string, lat: number, lon: number) => ({ id: `id-${name}`, extId: name, name, lat, lon })
	const BERLIN = geo('Berlin Hbf', 52.525589, 13.369549)
	const KOELN = geo('Koeln Hbf', 50.943125, 6.958729)
	const MUENCHEN = geo('Muenchen Hbf', 48.140229, 11.558339)

	/**
	 * A stub provider serving only routes the real gate resolves.
	 *
	 * Written against the OperatorProvider contract, not against Flix, so a
	 * second provider does not invalidate these and a change to the contract
	 * does - which is the right way round.
	 */
	const flixReturning = (price: number | null, departureStation = 'Berlin Hbf'): OperatorProvider[] => {
		const day = vi.fn(async () => (price === null ? [] : [{
			id: 'stub-trip',
			providerId: 'stub',
			operator: 'FlixTrain',
			departure: '2026-08-19T07:00:00Z',
			arrival: '2026-08-19T12:00:00Z',
			durationMs: 5 * 3600_000,
			price,
			changes: 0,
			departureStation,
			arrivalStation: 'Koeln Hbf',
			departureStopId: 'berlin',
			arrivalStopId: 'koeln',
		}]))
		return [{
			id: 'stub',
			name: 'FlixTrain',
			matchesLeg: leg => /(^|\b)flx(?:train)?\b/i.test(leg.line) ||
				/flix/i.test(leg.operator ?? ''),
			serves: (origin, destination) => (
				resolveCorridor(origin, destination) ? { providerId: 'stub' } : null
			),
			blocks: options => (flixParty(options) as { blocker?: 'party' | 'first-class' }).blocker ?? null,
			day,
			bookingLink: () => ({ href: 'https://example.invalid/book', precision: 'route-day' }),
		}]
	}

	// Threshold null so the DB half never fires; these assertions are about the
	// Flix half alone.
	const served = (over = {}) => watch({ origin: BERLIN, destination: KOELN, threshold: null, ...over })

	it('alerts when the other operator is meaningfully cheaper', async () => {
		const flixApi = flixReturning(20)
		const { alerts } = await checkWatches(apiReturning({}, 60), [served()], { spacingMs: 0, operators: flixApi })

		const operatorAlerts = alerts.filter(alert => alert.reason === 'operator')
		expect(operatorAlerts.length).toBeGreaterThan(0)
		expect(operatorAlerts[0].operatorPrice).toBe(20)
		expect(operatorAlerts[0].price).toBe(60)
		expect(operatorAlerts[0].operatorName).toBe('FlixTrain')
	})

	it('keeps a provider-only day in Preisalarme and applies the price limit', async () => {
		const { alerts, watches } = await checkWatches(
			apiReturning({}, null),
			[served({ threshold: 30 })],
			{ spacingMs: 0, daysPerRun: 1, operators: flixReturning(20) },
		)

		expect(alerts).toHaveLength(1)
		expect(alerts[0]).toMatchObject({
			reason: 'threshold',
			price: 20,
			operatorPrice: 20,
			operatorName: 'FlixTrain',
		})
		expect(formatAlertTitle(alerts[0])).toContain('20,00 \u20ac bei FlixTrain')
		const isoDay = Object.keys(watches[0].knownPrices)[0]
		expect(watches[0].knownPrices[isoDay]).toBe(20)
		expect(watches[0].observations?.[isoDay]?.[0]).toMatchObject({
			price: 20,
			connection: { lines: ['FlixTrain'] },
		})
	})

	it('keeps foreign currency and ECB provenance on an approximate provider alert', async () => {
		const providers = flixReturning(43.25)
		const base = (await providers[0].day(
			{ providerId: 'stub' }, '2026-08-19', defaultFareOptions(),
		))[0]
		vi.mocked(providers[0].day).mockResolvedValue([{
			...base,
			operator: 'Sn\u00e4llt\u00e5get',
			originalPrice: { amount: 499, currency: 'SEK' },
			priceApproximation: {
				source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376,
				cardOrIssuerFxFeesExcluded: true,
			},
		}])

		const { alerts, watches } = await checkWatches(
			apiReturning({}, null),
			[served({ threshold: 50 })],
			{ spacingMs: 0, daysPerRun: 1, operators: providers },
		)

		expect(formatAlertTitle(alerts[0])).toContain('499 SEK (ca. 43,25 \u20ac) bei Sn\u00e4llt\u00e5get')
		const isoDay = Object.keys(watches[0].observations ?? {})[0]
		expect(watches[0].observations?.[isoDay]?.[0].provider).toMatchObject({
			name: 'Sn\u00e4llt\u00e5get',
			originalPrice: { amount: 499, currency: 'SEK' },
			approximation: { source: 'ECB', observedOn: '2026-08-24' },
		})
	})

	it('does not store or alert on a DB-listed FlixTrain when its provider is hidden', async () => {
		const flixApi = flixReturning(20)
		const client = apiReturning({}, 9.99)
		vi.mocked(client.bestPriceForDay).mockImplementation(async (_from, _to, isoDay) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [{
				from: '',
				to: '',
				price: 9.99,
				isBest: true,
				partial: false,
				connections: [{
					...connection(9.99),
					legs: [{
						...connection(9.99).legs[0],
						line: 'FLX 20',
						operator: 'FlixTrain GmbH',
					}],
				}],
			}],
		}))
		const hidden = served({
			threshold: 30,
			filters: { ...noFilters(), hiddenOperators: ['stub'] },
		})

		const { alerts, watches } = await checkWatches(
			client, [hidden], { spacingMs: 0, daysPerRun: 1, operators: flixApi },
		)

		expect(alerts).toEqual([])
		expect(watches[0].knownPrices).toEqual({})
		expect(watches[0].observations).toEqual({})
		expect(watches[0].altFares).toEqual({})
		expect(flixApi[0].day).not.toHaveBeenCalled()
	})

	it('stays quiet when the gap is not worth waking somebody for', async () => {
		const flixApi = flixReturning(58)
		const { alerts } = await checkWatches(apiReturning({}, 60), [served()], { spacingMs: 0, operators: flixApi })

		expect(alerts.filter(alert => alert.reason === 'operator')).toHaveLength(0)
	})

	it('does not alert on a carrier fare starting at another station', async () => {
		const flixApi = flixReturning(20, 'Berlin Suedkreuz')
		const client = apiReturning({}, 60)
		const { alerts, watches } = await checkWatches(
			client, [served()], { spacingMs: 0, operators: flixApi },
		)

		expect(alerts.filter(alert => alert.reason === 'operator')).toHaveLength(0)
		expect(Object.keys(watches[0].altFares ?? {})).toHaveLength(0)
		// Endpoint completion is foreground-only; the background budget pays no
		// DB request to turn this carrier fare into a journey total.
		expect(client.journeysAt).not.toHaveBeenCalled()
	})

	// One day in the window and one day per run, so both runs price the SAME
	// day. With the default rotating slice the second run moves on to different
	// days and would "pass" this by never re-asking - which tests the cursor,
	// not the dedup.
	const sameDayTwice = { spacingMs: 0, daysPerRun: 1 }

	it('announces one competing fare once, not once per run', async () => {
		const flixApi = flixReturning(20)
		const one = served({ days: 1 })
		const first = await checkWatches(apiReturning({}, 60), [one], { ...sameDayTwice, operators: flixApi })
		expect(first.alerts.filter(alert => alert.reason === 'operator')).toHaveLength(1)

		// Second run, same day, same prices, carrying the first run's state.
		const second = await checkWatches(apiReturning({}, 60), first.watches, { ...sameDayTwice, operators: flixApi })
		expect(second.alerts.filter(alert => alert.reason === 'operator')).toHaveLength(0)
	})

	it('speaks again when the competing fare drops further', async () => {
		const one = served({ days: 1 })
		const first = await checkWatches(apiReturning({}, 60), [one],
			{ ...sameDayTwice, operators: flixReturning(20) })
		const second = await checkWatches(apiReturning({}, 60), first.watches,
			{ ...sameDayTwice, operators: flixReturning(12) })

		expect(second.alerts.filter(alert => alert.reason === 'operator')).toHaveLength(1)
	})

	it('spends nothing on a route the other operator does not serve', async () => {
		const flixApi = flixReturning(20)
		const unserved = watch({ origin: BERLIN, destination: MUENCHEN, threshold: null })
		const { alerts } = await checkWatches(apiReturning({}, 60), [unserved], { spacingMs: 0, operators: flixApi })

		expect(flixApi[0].day).not.toHaveBeenCalled()
		expect(alerts.filter(alert => alert.reason === 'operator')).toHaveLength(0)
	})

	it('never prices more days than the run budget allows', async () => {
		const flixApi = flixReturning(20)
		await checkWatches(apiReturning({}, 60), [served({ days: 28 })], { spacingMs: 0, daysPerRun: 4, operators: flixApi })

		// The same rotating slice as the DB half, so a watch cannot multiply its
		// own request load by being long.
		expect(flixApi[0].day).toHaveBeenCalledTimes(4)
	})

	it('refuses the comparison for a party it cannot express, without asking', async () => {
		const flixApi = flixReturning(20)
		const unsupported = served({
			options: {
				...defaultFareOptions(),
				travellers: [{ type: 'ERWACHSENER' as const, bahncard: null }, { type: 'HUND' as const, bahncard: null }],
			},
		})
		const { alerts } = await checkWatches(apiReturning({}, 60), [unsupported], { spacingMs: 0, operators: flixApi })

		expect(flixApi[0].day).not.toHaveBeenCalled()
		expect(alerts.filter(alert => alert.reason === 'operator')).toHaveLength(0)
	})

	it('behaves exactly as before when no competing client is supplied', async () => {
		const { alerts } = await checkWatches(apiReturning({}, 20), [watch({ threshold: 30 })], { spacingMs: 0 })

		expect(alerts.every(alert => alert.reason !== 'operator')).toBe(true)
		expect(alerts.length).toBeGreaterThan(0)
	})

	it('gives a competing-fare alert its own notification id', () => {
		// Three different pieces of news about one day. A shared id means the
		// second one to arrive silently replaces the first on the phone.
		const ids = ['drop', 'rise', 'operator'].map(reason => alertNotificationId('w1', '2026-08-19', reason))
		expect(new Set(ids).size).toBe(3)
	})

	it('resolves a tapped competing-fare alert back to its watch and day', () => {
		const target = served({ days: 7 })
		// A day the watch actually covers - '2026-08-19' is not necessarily in
		// its rolling window, and hardcoding one would make this pass or fail on
		// the date rather than on the lookup.
		const day = watchedDays(target, '2026-08-19')[0]
		const id = alertNotificationId(target.id, day, 'operator')
		const resolved = resolveAlertNotification(id, [target], '2026-08-19')

		// The reason travels with the hit since 1.22.0 (11a): a cheaper provider
		// is good news, a rise is not.
		expect(resolved).toEqual({ watchId: target.id, isoDay: day, reason: 'operator' })
	})

	it('names both prices in the message, because the saving is the point', () => {
		const alert: FareAlert = {
			watchId: 'w1', route: 'Berlin Hbf \u2192 Koeln Hbf', isoDay: '2026-08-19',
			price: 60, previousPrice: null, departure: null, threshold: null,
			reason: 'operator', occupancy: null, disrupted: false,
			operatorPrice: 20, operatorName: 'FlixTrain',
		}
		expect(formatAlertTitle(alert)).toContain('20,00 € bei FlixTrain')
		expect(formatAlertBody(alert)).toContain('40,00 € g\u00fcnstiger')
		expect(formatAlertBody(alert)).toContain('60,00 € bei der DB')
	})

	it('applies the watch time window to competing operator trips', async () => {
		const day = '2026-08-20'
		const provider: OperatorProvider = {
			id: 'stub',
			name: 'FlixTrain',
			serves: (origin, destination) => {
				const corridor = resolveCorridor(origin, destination)
				return corridor ? { providerId: 'stub', ...corridor } : null
			},
			blocks: options => (flixParty(options) ? null : 'party'),
			day: vi.fn(async () => [
				{
					id: 'night-cheap',
					providerId: 'stub',
					operator: 'FlixTrain',
					departure: '2026-08-20T23:00:00+02:00',
					arrival: '2026-08-21T03:30:00+02:00',
					durationMs: 4.5 * 3600_000,
					price: 9.99,
					changes: 0,
					departureStation: 'Berlin Hbf',
					arrivalStation: 'Koeln Hbf',
					departureStopId: 'berlin',
					arrivalStopId: 'koeln',
				},
				{
					id: 'daytime',
					providerId: 'stub',
					operator: 'FlixTrain',
					departure: '2026-08-20T11:00:00+02:00',
					arrival: '2026-08-20T15:30:00+02:00',
					durationMs: 4.5 * 3600_000,
					price: 19.99,
					changes: 0,
					departureStation: 'Berlin Hbf',
					arrivalStation: 'Koeln Hbf',
					departureStopId: 'berlin',
					arrivalStopId: 'koeln',
				},
			]),
			bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
		}
		const timed = served({
			dates: [day],
			filters: { ...noFilters(), departureAfterMinutes: 9 * 60, departureBeforeMinutes: 15 * 60 },
		})

		const dbAtTen = makeDbApi({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 60, isBest: true, partial: false,
					connections: [makeConnection({
						departure: '2026-08-20T10:00:00+02:00',
						arrival: '2026-08-20T14:00:00+02:00',
						durationMs: 4 * 3600_000,
						changes: 0,
						price: 60,
						legs: [makeLeg({
							line: 'ICE 1', product: 'ICE', category: null, number: null, from: 'A', to: 'B',
							fromExtId: null, toExtId: null, departure: '', arrival: '',
						})],
					})],
				}],
			})),
		})
		const { watches, alerts } = await checkWatches(dbAtTen, [timed], {
			spacingMs: 0, daysPerRun: 1, now: NOW, operators: [provider],
		})
		expect(watches[0].altFares?.[day]?.price).toBe(19.99)
		expect(watches[0].altFares?.[day]?.departure).toBe('2026-08-20T11:00:00+02:00')
		expect(alerts.find(alert => alert.reason === 'operator')?.operatorPrice).toBe(19.99)
	})

	it.each([
		['Nur ICE', { products: ['ICE'] as Watch['options']['products'] }],
		['Nur Nahverkehr', { products: [...REGIONAL_PRODUCTS] }],
		['Nur D-Ticket ohne Reisenden-Flag', { deutschlandTicketOnly: true }],
	])('skips competing operators when the watch restricts to %s', async (_label, optionPatch) => {
		const day = '2026-08-20'
		const daySpy = vi.fn(async () => [{
			id: 'flix-1',
			providerId: 'flix',
			operator: 'FlixTrain',
			departure: '2026-08-20T11:00:00+02:00',
			arrival: '2026-08-20T15:30:00+02:00',
			durationMs: 4.5 * 3600_000,
			price: 9.99,
			changes: 0,
			departureStation: 'Berlin Hbf',
			arrivalStation: 'Koeln Hbf',
			departureStopId: 'berlin',
			arrivalStopId: 'koeln',
		}])
		const provider: OperatorProvider = {
			id: 'flix',
			name: 'FlixTrain',
			products: ['EC_IC'],
			serves: () => ({ providerId: 'flix' }),
			blocks: () => null,
			day: daySpy,
			bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
		}
		const restricted = watch({
			origin: station('Berlin Hbf'),
			destination: station('Koeln Hbf'),
			dates: [day],
			options: { ...defaultFareOptions(), ...optionPatch },
		})

		const { watches, alerts } = await checkWatches(apiReturning({}, 60), [restricted], {
			spacingMs: 0, daysPerRun: 1, now: NOW, operators: [provider],
		})
		expect(daySpy).not.toHaveBeenCalled()
		expect(watches[0].altFares).toEqual({})
		expect(alerts.filter(alert => alert.reason === 'operator')).toEqual([])
	})

	it('prunes legacy excluded operator altFares on check and hides them immediately in watchDayRows (M8)', async () => {
		const day = '2026-08-20'
		const seeded = watch({
			origin: station('Berlin Hbf'),
			destination: station('Koeln Hbf'),
			dates: [day],
			options: { ...defaultFareOptions(), products: ['ICE'] },
			altFares: {
				[day]: {
					price: 9.99,
					operator: 'FlixTrain',
					departure: '2026-08-20T11:00:00+02:00',
					durationMs: 4.5 * 3600_000,
					changes: 0,
					departureStation: 'Berlin Hbf',
				},
			},
		})
		expect(watchDayRows(seeded, '2026-08-19')[0].altFare).toBeNull()
		const { watches } = await checkWatches(apiReturning({}, 60), [seeded], {
			spacingMs: 0, daysPerRun: 1, now: NOW, operators: [],
		})
		expect(watches[0].altFares).toEqual({})
	})
})
