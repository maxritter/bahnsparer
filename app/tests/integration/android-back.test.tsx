import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CHRISTMAS_CAMPAIGN_HIDDEN_KEY, CHRISTMAS_CAMPAIGN_PAGE } from '../../src/lib/christmas-campaign.js'
import type { Connection, DayFares } from '../../src/lib/types.js'
import { makeConnection, makeLeg } from '../support/factories.js'

let back: (() => void) | null = null
const exitApp = vi.fn()
const openUrl = vi.fn()
vi.mock('@capacitor/app-launcher', () => ({ AppLauncher: { openUrl } }))
let nativeStateValue: string | null = JSON.stringify({
	settings: { defaults: { weeks: 1 } },
	onboardedAt: 1,
})

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
	CapacitorHttp: { request: vi.fn() },
	registerPlugin: vi.fn(() => ({ apply: vi.fn() })),
}))
vi.mock('@capacitor/app', () => ({
	App: {
		addListener: vi.fn(async (event: string, listener: () => void) => {
			if (event === 'backButton') back = listener
			return { remove: vi.fn() }
		}),
		// The real plugin has this; the app reads it for a share that cold-starts it.
		getLaunchUrl: vi.fn(async () => null),
		exitApp,
	},
}))
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({
			value: key === 'bahnsparer.state' ? nativeStateValue : null,
		})),
		set: vi.fn(async () => undefined),
	},
}))
vi.mock('@capacitor/background-runner', () => ({ BackgroundRunner: { dispatchEvent: vi.fn() } }))
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		addListener: vi.fn(async () => ({ remove: vi.fn() })),
		checkPermissions: vi.fn(async () => ({ display: 'granted' })),
		schedule: vi.fn(),
	},
}))
vi.mock('../../src/lib/app-version.js', () => ({
	buildId: vi.fn(async () => null),
	marketingVersion: vi.fn(async () => null),
	uaVersion: vi.fn(() => null),
}))

const KOELN = { id: 'A=1@O=Koeln Hbf@', extId: '8000207', name: 'Koeln Hbf' }
const HAMBURG = { id: 'A=1@O=Hamburg Hbf@', extId: '8002549', name: 'Hamburg Hbf' }

const connection = (isoDay: string): Connection => {
	const departure = `${isoDay}T06:00:00Z`
	const arrival = `${isoDay}T08:00:00Z`
	return makeConnection({
		departure,
		arrival,
		durationMs: 2 * 3600_000,
		price: 20,
		// No DB context: this journey was never meant to be re-priced.
		refreshToken: undefined,
		legs: [makeLeg({
			line: 'ICE 1', product: 'ICE', category: null, number: null,
			from: 'A', to: 'B', fromExtId: null, toExtId: null, departure, arrival,
		})],
	})
}

vi.mock('../../src/lib/db-api.js', async () => {
	const actual = await vi.importActual<typeof import('../../src/lib/db-api.js')>('../../src/lib/db-api.js')
	return {
		...actual,
		createDbApi: () => ({
			locations: vi.fn(async () => [KOELN, HAMBURG]),
			journeysAt: vi.fn(async () => []),
			fareLadder: vi.fn(async () => []),
			bestPriceForDay: vi.fn(async (_from: string, _to: string, isoDay: string): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: 20, isBest: true, partial: false,
					connections: [connection(isoDay)],
				}],
			})),
		}),
	}
})

const { App } = await import('../../src/App.js')

beforeEach(() => {
	nativeStateValue = JSON.stringify({ settings: { defaults: { weeks: 1 } }, onboardedAt: 1 })
	localStorage.clear()
	localStorage.setItem('bahnsparer.state', JSON.stringify({ settings: { defaults: { weeks: 1 } } }))
	back = null
	exitApp.mockClear()
	openUrl.mockReset()
})

afterEach(() => vi.restoreAllMocks())

describe('Android hardware Back', () => {
	it('closes first-run onboarding instead of exiting the app', async () => {
		nativeStateValue = null
		render(<App />)

		expect(await screen.findByRole('heading', { name: 'Zeit und Geld sparen' })).toBeTruthy()
		await waitFor(() => expect(back).not.toBeNull())

		await act(async () => { back?.() })

		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
		expect(screen.queryByRole('heading', { name: 'Zeit und Geld sparen' })).toBeNull()
		expect(exitApp).not.toHaveBeenCalled()
	})

	it('never auto-opens the campaign, dismisses it with Back, launches natively and hides permanently', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-14T09:00:00Z'))
		openUrl.mockResolvedValueOnce({ completed: false }).mockResolvedValueOnce({ completed: true })
		const user = userEvent.setup()
		render(<App />)

		expect(screen.queryByRole('dialog', { name: /Kinder in Not/ })).toBeNull()
		const infoButton = screen.getByRole('button', { name: 'Infos zur Weihnachtsaktion' })
		await user.click(infoButton)
		expect(await screen.findByRole('dialog', { name: /Kinder in Not/ })).toBeTruthy()
		await act(async () => { back?.() })
		await waitFor(() => expect(screen.queryByRole('dialog', { name: /Kinder in Not/ })).toBeNull())
		expect(exitApp).not.toHaveBeenCalled()

		await user.click(screen.getByRole('tab', { name: 'Profil' }))
		const trigger = screen.getByRole('button', { name: 'Weihnachtsaktion' })
		await user.click(trigger)
		const action = await screen.findByRole('link', { name: /Zur Weihnachtsaktion/ })
		await user.click(action)
		expect((await screen.findByRole('alert')).textContent).toContain('Der Browser konnte nicht ge\u00f6ffnet werden.')
		await user.click(action)
		await waitFor(() => expect(screen.queryByRole('dialog', { name: /Kinder in Not/ })).toBeNull())
		expect(document.activeElement).toBe(trigger)
		expect(openUrl.mock.calls).toEqual([
			[{ url: CHRISTMAS_CAMPAIGN_PAGE }],
			[{ url: CHRISTMAS_CAMPAIGN_PAGE }],
		])

		await user.click(trigger)
		await user.click(await screen.findByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden' }))
		await user.click(screen.getByRole('button', { name: 'Dauerhaft ausblenden' }))
		await waitFor(() => expect(screen.queryByRole('dialog', { name: /Kinder in Not/ })).toBeNull())
		expect(localStorage.getItem(CHRISTMAS_CAMPAIGN_HIDDEN_KEY)).toBe('1')
		expect(screen.queryByRole('button', { name: 'Infos zur Weihnachtsaktion' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Weihnachtsaktion' })).toBeNull()
		expect(screen.getByRole('heading', { name: /Bahnsparer unterst/ })).toBeTruthy()
	})

	it('returns from the first result step to the search form before exiting', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)

		await user.click(screen.getByLabelText('Startbahnhof'))
		await user.paste('Koeln')
		await user.click(await screen.findByText('Koeln Hbf'))
		await user.click(screen.getByLabelText('Zielbahnhof'))
		await user.paste('Hamburg')
		await user.click(await screen.findByText('Hamburg Hbf'))
		await user.click(screen.getByRole('button', { name: /Preise f.r 7 Tage suchen/ }))

		await screen.findByRole('region', { name: 'Suchergebnis' }, { timeout: 10_000 })
		// The first result step, not the scan that precedes it.
		await waitFor(() => expect(document.querySelector('.trip-flow')).not.toBeNull(), { timeout: 10_000 })
		await waitFor(() => expect(back).not.toBeNull())
		expect(screen.queryByLabelText('Startbahnhof')).toBeNull()

		back?.()

		expect(await screen.findByLabelText('Startbahnhof')).toBeTruthy()
		expect(exitApp).not.toHaveBeenCalled()
	})
})
