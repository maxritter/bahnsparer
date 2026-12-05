import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { addDays, todayInBerlin } from '../../src/lib/calendar.js'
import { alertNotificationId } from '../../src/lib/watch-check.js'
import { claimNotificationId } from '../../src/lib/journeys.js'
import { delayNotificationId } from '../../src/lib/journey-delay.js'
import { arrivalAlarmIdForLeg } from '../../src/lib/notifications.js'
import userEvent from '@testing-library/user-event'
import { shortDate } from '../../src/lib/labels.js'

/**
 * Tapping a price alert has to land on the fare the alert was about.
 *
 * Three things stood between the notification and that fare.
 *
 * The first was native and is fixed in the Android project:
 * @capacitor/background-runner gave its notifications a content intent Android
 * could not resolve, so the tap opened nothing at all - measured on a Pixel 7a,
 * API 37, `result code=-91`.
 *
 * The second is the retained-event race below. Capacitor holds a
 * `localNotificationActionPerformed` event until the FIRST listener attaches
 * (`retainUntilConsumed: true`), and on a cold start - the normal case, since
 * the alert arrives with the app long gone - that listener used to be created
 * on mount, while the watches were still being read from storage. It consumed
 * the event, resolved the id against an empty list, and dropped the traveller
 * on the watch list instead.
 *
 * The third is where the tap goes. It used to rebuild a one-day calendar on the
 * SEARCH tab, which answers a different question: the traveller came from a
 * notification about a watch and arrived somewhere the watch is not. It now
 * opens that watch's own card on the fares the background run found, with the
 * day the alert quoted marked.
 */

const { TRAVEL_DAY, WATCH_ID, WATCH, RUNNER_WATCH, CLAIM_JOURNEY, LIVE_JOURNEY, OTHER_JOURNEY, platform } = vi.hoisted(() => {
	// Recomputed inside the factory because vi.mock hoists above the imports.
	const day = (offset: number): string => {
		const date = new Date(Date.now() + offset * 86400_000)
		return date.toISOString().slice(0, 10)
	}
	const travel = day(21)
	const other = day(22)
	const id = 'w-alert'
	const claimDay = day(-1)
	const live = (id: string, minutes: number) => ({
		id, createdAt: Date.now(), farePaidEur: null, lastCheckedAt: null,
		legs: [{
			line: id === 'j-live' ? 'ICE 691' : 'ICE 1000', category: 'ICE', number: id === 'j-live' ? '691' : '1000',
			from: 'Berlin Hbf', to: id === 'j-live' ? 'Muenchen Hbf' : 'Hamburg Hbf',
			// No origin id: notification fixtures never request live rail data.
			fromExtId: null, toExtId: id === 'j-live' ? '8000261' : '8002549',
			departure: new Date(Date.now() + minutes * 60_000).toISOString(),
			arrival: new Date(Date.now() + (minutes + 120) * 60_000).toISOString(),
			actualArrival: null, cancelled: false,
		}],
	})
	const config = {
		id,
		origin: { id: 'A=1@O=Koeln Hbf@', extId: '8000207', name: 'Koeln Hbf' },
		destination: { id: 'A=1@O=Hamburg Hbf@', extId: '8002549', name: 'Hamburg Hbf' },
		options: {
			firstClass: false,
			travellers: [{ type: 'ERWACHSENER', bahncard: null }],
			products: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
			bikeCarriage: false,
			deutschlandTicketOnly: false,
			maxTransfers: null,
			minTransferMinutes: null,
			via: [],
			arriveBy: false,
		},
		filters: {
			maxDurationHours: null, departureAfterMinutes: null, arrivalBeforeMinutes: null,
			excludeBus: false, maxOccupancy: null, minPunctualPercent: null,
			maxTransferWaitMinutes: null, overnight: 'any', excludeDisrupted: false,
		},
		threshold: null,
		days: 2,
		dates: [travel, other],
		createdAt: Date.now(),
	}
	const connection = (departure: string) => ({
		departure: `${travel}T${departure}:00`,
		arrival: `${travel}T20:00:00`,
		durationMs: 4 * 3600_000,
		changes: 0,
		lines: ['ICE 1000'],
		occupancy: 2,
		disruption: null,
	})
	return {
		LIVE_JOURNEY: live('j-live', 120),
		OTHER_JOURNEY: live('j-other', 60),
		platform: { value: 'android' },
		TRAVEL_DAY: travel,
		OTHER_DAY: other,
		WATCH_ID: id,
		WATCH: config,
		// What the runner owns: the fares it actually found. The cheapest day is
		// deliberately NOT the alert's day, so a card that merely opens on its own
		// best fare cannot pass this test.
		RUNNER_WATCH: {
			...config,
			knownPrices: { [travel]: 59.99, [other]: 29.99 },
			notifiedPrices: {},
			notifiedRises: {},
			cursor: 0,
			lastCheckedAt: Date.now(),
			observations: {
				[travel]: [{ at: Date.now() - 3600_000, price: 59.99, connection: connection('16') }],
				[other]: [{ at: Date.now() - 3600_000, price: 29.99, connection: connection('09') }],
			},
		},
		CLAIM_JOURNEY: {
			id: 'j-claim', createdAt: Date.now() - 2 * 86400_000, farePaidEur: null, lastCheckedAt: Date.now(),
			legs: [{
				line: 'ICE 691', category: 'ICE', number: '691',
				from: 'Berlin Hbf', to: 'Muenchen Hbf', fromExtId: '8011160', toExtId: '8000261',
				departure: `${claimDay}T08:00:00+02:00`, arrival: `${claimDay}T12:00:00+02:00`,
				actualArrival: `${claimDay}T13:13:00+02:00`, cancelled: false,
			}],
		},
	}
})

/** The id Capacitor is holding, delivered to whoever subscribes first. */
let retainedTapId: number | null = null
let deliveredToSubscription = -1
let subscriptions = 0
const tapHandlers = new Set<(payload: unknown) => void>()
const tap = (id: number) => act(() => {
	for (const handler of tapHandlers) handler({ notification: { id } })
})

// Native, because the tap listener only exists on a device - that is the whole
// subject of this test.
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => platform.value },
	CapacitorHttp: { request: vi.fn() },
	registerPlugin: vi.fn(() => ({ setTheme: vi.fn(async () => undefined) })),
}))
vi.mock('@capacitor/app', () => ({
	App: {
		addListener: vi.fn(async () => ({ remove: vi.fn() })),
		// The real plugin has this; the app reads it for a share that cold-starts it.
		getLaunchUrl: vi.fn(async () => null),
	},
}))
vi.mock('@capacitor/background-runner', () => ({
	BackgroundRunner: {
			// The observations live in CapacitorKV, which the WebView cannot read, so
		// this round trip is the only way the fares reach the card.
		dispatchEvent: vi.fn(async ({ event }: { event: string }) => (
				event === 'loadWatches' ? { watches: [RUNNER_WATCH] }
					: event === 'loadJourneys' ? { journeys: [CLAIM_JOURNEY, OTHER_JOURNEY, LIVE_JOURNEY] } : {}
		)),
	},
}))
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		// Deliberately a resolved promise rather than a synchronous return: the
		// race only exists because the watches arrive a tick after mount.
		get: vi.fn(async ({ key }: { key: string }) => ({
			// A stored watch/ride belongs to an existing user. Without this state
			// the fixture opened first-run onboarding and used to reach the
			// intentionally hidden navigation behind the modal.
			value: key === 'bahnsparer.watches' ? JSON.stringify([WATCH])
				: key === 'bahnsparer.journeys' ? JSON.stringify([CLAIM_JOURNEY, OTHER_JOURNEY, LIVE_JOURNEY])
					: key === 'bahnsparer.state' ? JSON.stringify({ onboardedAt: Date.now() }) : null,
		})),
		set: vi.fn(async () => {}),
	},
}))
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		checkPermissions: vi.fn(async () => ({ display: 'granted' })),
		schedule: vi.fn(),
		cancel: vi.fn(async () => undefined),
		getPending: vi.fn(async () => ({ notifications: [] })),
		addListener: vi.fn(async (_event: string, handler: (payload: unknown) => void) => {
			subscriptions += 1
			tapHandlers.add(handler)
			// `retainUntilConsumed: true` means Capacitor hands the pending tap to
			// the FIRST listener to attach, synchronously, inside addListener. A
			// test that fires it later never reproduces the bug, because by then
			// the watches have loaded.
			if (retainedTapId !== null) {
				deliveredToSubscription = subscriptions
				const id = retainedTapId
				retainedTapId = null
				handler({ notification: { id } })
			}
			return { remove: vi.fn(() => { tapHandlers.delete(handler) }) }
		}),
	},
}))

vi.mock('../../src/lib/db-api.js', async () => {
	const actual = await vi.importActual<typeof import('../../src/lib/db-api.js')>('../../src/lib/db-api.js')
	return {
		...actual,
		createDbApi: () => ({
			locations: vi.fn(async () => []),
			journeysAt: vi.fn(async () => []),
			fareLadder: vi.fn(async () => []),
			bestPriceForDay: vi.fn(async (_f: string, _t: string, isoDay: string) => ({
				isoDay, messages: [], lastBookableDay: null, intervals: [],
			})),
		}),
	}
})

const { App } = await import('../../src/App.js')

beforeEach(() => {
	localStorage.clear()
	retainedTapId = alertNotificationId(WATCH_ID, TRAVEL_DAY, 'drop')
	deliveredToSubscription = -1
	subscriptions = 0
	tapHandlers.clear()
})

describe.each(['android', 'ios'])('%s notification taps', nativePlatform => {
	beforeEach(() => { platform.value = nativePlatform })
	describe('tapping a price alert', () => {
		it('opens the watch on the day the alert was about', async () => {
			render(<App />)

			// The dedicated price-alert tab - not the search tab, and not a rebuilt
			// one-day calendar somewhere else.
			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Preise/ }).getAttribute('aria-selected')).toBe('true')
			}, { timeout: 5000 })

			// The fares the run found are open, without a tap.
			const marked = await waitFor(() => {
				const found = document.querySelector('[aria-current="true"]')
				expect(found).not.toBeNull()
				return found as HTMLElement
			}, { timeout: 5000 })

			// The alert's own day, with the fare and the train the run stored for it -
			// and NOT the watch's cheapest day, which is a different one.
			expect(marked.textContent).toContain(shortDate(TRAVEL_DAY))
			expect(marked.textContent).toContain('59,99')
			expect(marked.textContent).toContain('ICE 1000')

			// The retained-event race: the listener that consumed the tap has to be one
			// created after the watches loaded.
			expect(deliveredToSubscription).toBeGreaterThan(0)
		}, 20_000)

		it('falls back to the list when the id belongs to no watch any more', async () => {
			retainedTapId = alertNotificationId('gone', addDays(todayInBerlin(), 3), 'drop')
			render(<App />)

			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Preise/ }).getAttribute('aria-selected')).toBe('true')
			}, { timeout: 5000 })
			expect(document.querySelector('[aria-current="true"]')).toBeNull()
		}, 20_000)
	})

	describe('tapping a claim-ready notification', () => {
		it('opens the recorded journey and its prepared claim facts', async () => {
			retainedTapId = claimNotificationId(CLAIM_JOURNEY.id)
			render(<App />)

			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Fahrten/ }).getAttribute('aria-selected')).toBe('true')
			}, { timeout: 5000 })
			expect(await screen.findByRole('heading', { name: 'M\u00f6gliche Entsch\u00e4digung' })).toBeTruthy()
			expect(screen.getByRole('link', { name: 'Zum DB-Antrag' })).toBeTruthy()
		}, 20_000)
	})

	describe('arrival and delay notifications', () => {
		it.each(['arrival', 'delay'])('opens the exact live journey on a cold %s tap', async kind => {
			retainedTapId = kind === 'arrival'
				? arrivalAlarmIdForLeg(LIVE_JOURNEY.legs[0]) : delayNotificationId(LIVE_JOURNEY.id)
			render(<App />)
			const live = await screen.findByRole('region', { name: 'Reise Live-Begleitung' })
			expect(within(live).getByText('Muenchen Hbf', { exact: true })).toBeTruthy()
			expect(live.textContent).toContain('ICE 691')
			expect(live.textContent).not.toContain('ICE 1000')
			expect(screen.getByRole('tab', { name: /Fahrten/ }).getAttribute('aria-selected')).toBe('true')
			expect(deliveredToSubscription).toBeGreaterThan(0)
		})

		it('replaces another open companion and a previous claim focus on warm taps', async () => {
			retainedTapId = claimNotificationId(CLAIM_JOURNEY.id)
			render(<App />)
			await screen.findByRole('heading', { name: 'M\u00f6gliche Entsch\u00e4digung' })
			tap(arrivalAlarmIdForLeg(OTHER_JOURNEY.legs[0]))
			expect((await screen.findByRole('region', { name: 'Reise Live-Begleitung' })).textContent).toContain('ICE 1000')
			tap(arrivalAlarmIdForLeg(LIVE_JOURNEY.legs[0]))
			await waitFor(() => {
				const live = screen.getByRole('region', { name: 'Reise Live-Begleitung' })
				expect(live.textContent).toContain('ICE 691')
				expect(live.textContent).not.toContain('ICE 1000')
			})
			await userEvent.click(screen.getByRole('button', { name: 'Einklappen' }))
			expect(screen.queryByRole('region', { name: 'Reise Live-Begleitung' })).toBeNull()
			tap(delayNotificationId(LIVE_JOURNEY.id))
			expect((await screen.findByRole('region', { name: 'Reise Live-Begleitung' })).textContent).toContain('ICE 691')
		})

		it('opens the live view even when the reminder is tapped after arrival', async () => {
			retainedTapId = arrivalAlarmIdForLeg(CLAIM_JOURNEY.legs[0])
			render(<App />)
			expect((await screen.findByRole('region', { name: 'Reise Live-Begleitung' })).textContent).toContain('ICE 691')
			expect(screen.getByRole('tab', { name: /Fahrten/ }).getAttribute('aria-selected')).toBe('true')
		})

		it('keeps deleted-journey taps on Fahrten without opening a different train', async () => {
			retainedTapId = delayNotificationId('deleted-journey')
			render(<App />)
			await waitFor(() => expect(screen.getByRole('tab', { name: /Fahrten/ }).getAttribute('aria-selected')).toBe('true'))
			expect(screen.queryByRole('region', { name: 'Reise Live-Begleitung' })).toBeNull()
		})
	})

})
