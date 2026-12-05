import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { JourneyCompanionView } from '../../src/components/JourneyCompanionView.js'
import { takeRescueConnection, trackedJourneyLegs, type TrackedJourney } from '../../src/lib/journeys.js'
import { defaultFareOptions, type Connection, type Leg, type Station } from '../../src/lib/types.js'

const { resolveJourneyLive } = vi.hoisted(() => ({ resolveJourneyLive: vi.fn() }))
vi.mock('../../src/lib/journey-resolve.js', () => ({ resolveJourneyLive }))

const iso = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 691', product: 'ICE', category: 'ICE', number: '691',
	from: 'Berlin Hbf', to: 'Hannover Hbf', fromExtId: '8011160', toExtId: '8000152',
	departure: iso(-20), arrival: iso(10), fromPlatform: null, toPlatform: null,
	fromPlatformActual: null, toPlatformActual: null, departureRealtime: null, arrivalRealtime: null,
	samePlatformAfter: false, direction: null, amenities: [], occupancy: null, cancelled: false,
	...over,
})

describe('journey actions in a real browser', () => {
	it('adopts and persists the alternative the traveller took', async () => {
		const first = leg()
		const onward = leg({
			line: 'ICE 579', number: '579', from: 'Hannover Hbf', to: 'M\u00fcnchen Hbf',
			fromExtId: '8000152', toExtId: '8000261', departure: iso(15), arrival: iso(80),
		})
		const alternative: Connection = {
			departure: iso(22), arrival: iso(65), durationMs: 43 * 60_000, changes: 0, price: 39.99,
			legs: [{ ...onward, line: 'ICE 881', number: '881', departure: iso(22), arrival: iso(65) }],
			stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
			disruption: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
		}
		const booked: TrackedJourney = {
			id: 'browser-journey', createdAt: Date.now() - 3600_000, farePaidEur: 49.99, lastCheckedAt: null,
			legs: [first, onward].map(item => ({
				line: item.line, category: item.category, number: item.number, from: item.from, to: item.to,
				fromExtId: item.fromExtId, toExtId: item.toExtId, departure: item.departure, arrival: item.arrival,
				actualArrival: null, cancelled: false,
			})),
			options: defaultFareOptions(),
		}
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 10 }, {}], runs: [null, null], hasCoachSequence: [false, false],
		})
		const station = (name: string, extId: string): Station => ({ id: `A=1@O=${name}@`, extId, name })
		const api = {
			locations: vi.fn(async (name: string) => [station(
				name, name === 'Hannover Hbf' ? '8000152' : '8000261',
			)]),
			journeysAt: vi.fn(async () => [alternative]),
		}
		const user = userEvent.setup()
		let current = booked
		const onTake = (transferIndex: number, connection: Connection): void => {
			const updated = takeRescueConnection(current, transferIndex, connection, Date.now())
			if (!updated) return
			current = updated
			localStorage.setItem('bahnsparer.journeys', JSON.stringify([updated]))
		}

		render(
			<JourneyCompanionView
				legs={trackedJourneyLegs(booked)}
				vendoApi={{} as never}
				api={api as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				onClose={() => undefined}
				onTakeAlternative={onTake}
			/>,
		)

		await user.click(await screen.findByRole('button', { name: 'Fr\u00fchere Alternative pr\u00fcfen' }))
		// The live delay lands while the list is up: the change turns out missed,
		// so the first reachable train is the one the tile already reads.
		await user.click(await screen.findByRole('button', { name: /Folgt dieser|Dieser folgen/ }))
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as TrackedJourney[]
			expect(saved[0].legs.map(item => item.line)).toEqual(['ICE 691', 'ICE 881'])
			expect(saved[0].bookedLegs?.map(item => item.line)).toEqual(['ICE 691', 'ICE 579'])
		})
	})
})
