import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Connection } from '../../src/lib/types.js'
import { IMPORT_URL } from '../../src/lib/share-import.js'

const { getLaunchUrl, journeyFromShare } = vi.hoisted(() => ({
	getLaunchUrl: vi.fn(),
	journeyFromShare: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
	CapacitorHttp: { request: vi.fn() },
	registerPlugin: vi.fn(() => ({ apply: vi.fn() })),
}))
vi.mock('@capacitor/app', () => ({
	App: {
		addListener: vi.fn(async () => ({ remove: vi.fn() })),
		getLaunchUrl,
	},
}))
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({
			value: key === 'bahnsparer.state'
				? JSON.stringify({ settings: { defaults: { weeks: 1 } }, onboardedAt: 1 })
				: null,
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
vi.mock('../../src/lib/db-api.js', async () => {
	const actual = await vi.importActual<typeof import('../../src/lib/db-api.js')>('../../src/lib/db-api.js')
	return {
		...actual,
		createDbApi: () => ({
			locations: vi.fn(async () => []),
			journeysAt: vi.fn(async () => []),
			fareLadder: vi.fn(async () => []),
			bestPriceForDay: vi.fn(),
			journeyFromShare,
		}),
	}
})

const sharedConnection: Connection = {
	departure: '2026-08-24T10:00:00+02:00',
	arrival: '2026-08-24T11:00:00+02:00',
	durationMs: 3600_000,
	changes: 0,
	price: null,
	legs: [{
		line: 'ICE 100', product: 'ICE', from: 'Berlin Hbf', to: 'Hamburg Hbf',
		departure: '2026-08-24T10:00:00+02:00', arrival: '2026-08-24T11:00:00+02:00',
		fromPlatform: null, toPlatform: null, direction: null,
		amenities: [], occupancy: null, cancelled: false,
	}],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
} as Connection

const { App } = await import('../../src/App.js')

beforeEach(() => {
	localStorage.clear()
	getLaunchUrl.mockReset()
	journeyFromShare.mockReset()
	const id = '918899f1-7080-416f-895a-f336adf7295f'
	const text = `Meine Reise:\nhttps://www.bahn.de/buchung/start?vbid=${id}`
	getLaunchUrl.mockResolvedValue({ url: `${IMPORT_URL}?text=${encodeURIComponent(text)}` })
	journeyFromShare.mockResolvedValue(sharedConnection)
})

describe('DB Navigator native share', () => {
	it('imports a cold-start share once even when search options change later', async () => {
		const user = userEvent.setup()
		render(<App />)

		expect(await screen.findByText('Fahrt aus dem DB Navigator übernommen.')).toBeTruthy()
		expect((await screen.findAllByText(/Berlin Hbf.*Hamburg Hbf/)).length).toBeGreaterThan(0)

		await user.click(screen.getByRole('tab', { name: 'Suche' }))
		await user.click(screen.getByRole('checkbox', { name: 'Nur ICE' }))
		await waitFor(() => expect(getLaunchUrl).toHaveBeenCalledTimes(1))
		expect(journeyFromShare).toHaveBeenCalledTimes(1)
	})

	it('restores route and travel day from a Bahnsparer share page without trusting its booking URL', async () => {
		const url = new URL('bahnsparer://search')
		url.searchParams.set('from', 'Berlin Hbf')
		url.searchParams.set('fromId', 'A=1@O=Berlin Hbf@L=8011160@')
		url.searchParams.set('fromExtId', '8011160')
		url.searchParams.set('to', 'München Hbf')
		url.searchParams.set('toId', 'A=1@O=München Hbf@L=8000261@')
		url.searchParams.set('toExtId', '8000261')
		url.searchParams.set('day', '2026-09-10')
		url.searchParams.set('book', 'https://attacker.example/collect')
		getLaunchUrl.mockResolvedValue({ url: url.toString() })

		render(<App />)

		expect(await screen.findByText('Route und Reisetag übernommen. Suche jetzt die Preise.')).toBeTruthy()
		await waitFor(() => {
			expect((screen.getByLabelText('Startbahnhof') as HTMLInputElement).value).toBe('Berlin Hbf')
			expect((screen.getByLabelText('Zielbahnhof') as HTMLInputElement).value).toBe('München Hbf')
		})
		expect(screen.getByRole('button', { name: /Verbindungen am Reisetag zeigen/ })).toBeTruthy()
		expect(journeyFromShare).not.toHaveBeenCalled()
	})
})
