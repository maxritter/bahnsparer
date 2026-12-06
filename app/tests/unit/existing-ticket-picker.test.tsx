import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ExistingTicketPicker } from '../../src/components/ExistingTicketPicker.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import { defaultFareOptions, type Connection, type Station } from '../../src/lib/types.js'

const BERLIN: Station = { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' }
const MUENCHEN: Station = { id: 'A=1@O=Muenchen Hbf@', extId: '8000261', name: 'Muenchen Hbf' }

const connection: Connection = {
	departure: '2026-09-17T08:04:00+02:00',
	arrival: '2026-09-17T12:13:00+02:00',
	durationMs: 4 * 60 * 60_000 + 9 * 60_000,
	changes: 0,
	price: null,
	pricePending: true,
	legs: [{
		line: 'ICE 1005', product: 'ICE', category: 'ICE', number: '1005',
		from: 'Berlin Hbf', to: 'Muenchen Hbf', fromExtId: '8011160', toExtId: '8000261',
		fromUic: null, toUic: null,
		departure: '2026-09-17T08:04:00+02:00', arrival: '2026-09-17T12:13:00+02:00',
		fromPlatform: '7', toPlatform: '12', fromPlatformActual: null, toPlatformActual: null,
		departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
		direction: 'Muenchen Hbf', amenities: [], occupancy: null, cancelled: false,
	}],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
}

const journey: TrackedJourney = {
	id: 'flex-1',
	createdAt: 1,
	legs: [{
		line: 'ICE 1005', category: 'ICE', number: '1005',
		from: 'Berlin Hbf', to: 'Muenchen Hbf', fromExtId: '8011160', toExtId: '8000261',
		departure: '2026-09-17T08:04:00+02:00', arrival: '2026-09-17T12:13:00+02:00',
		actualArrival: null, cancelled: false,
	}],
	farePaidEur: 89.9,
	lastCheckedAt: null,
	existingTicket: {
		kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true,
	},
	booking: { offerName: 'Flexpreis', travelClass: 'second' },
}

const api = (locations: DbApi['locations']): DbApi => ({
	locations,
	bestPriceForDay: vi.fn(async () => ({
		isoDay: '2026-09-17',
		messages: [],
		lastBookableDay: null,
		intervals: [{
			from: '2026-09-17T00:00:00', to: '2026-09-17T23:59:59',
			price: null, isBest: false, partial: false, connections: [connection],
		}],
	})),
	journeysAt: vi.fn(async () => []),
	fareLadder: vi.fn(async () => []),
	journeyFromShare: vi.fn(async () => null),
})

describe('ExistingTicketPicker', () => {
	it('resolves the stored endpoints and confirms an unpriced train without a fare request', async () => {
		const locations = vi.fn(async (query: string) => query === '8011160' ? [BERLIN] : [MUENCHEN])
		const client = api(locations)
		const onConfirm = vi.fn()
		const user = userEvent.setup()
		render(
			<ExistingTicketPicker
				api={client}
				journey={journey}
				options={defaultFareOptions()}
				onConfirm={onConfirm}
				onClose={vi.fn()}
			/>,
		)

		expect(await screen.findByText('Ticket gilt laut DB-Buchung')).toBeTruthy()
		const submit = await screen.findByRole('button', { name: 'Diesen Zug begleiten' })
		await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false))
		await user.click(submit)

		expect(locations).toHaveBeenCalledWith('8011160', { limit: 10 })
		expect(locations).toHaveBeenCalledWith('8000261', { limit: 10 })
		expect(onConfirm).toHaveBeenCalledWith(connection)
		expect(client.fareLadder).not.toHaveBeenCalled()
	})

	it('offers a retry when station resolution fails', async () => {
		let available = false
		const locations = vi.fn(async (query: string) => {
			if (!available) throw new Error('offline')
			return query === '8011160' ? [BERLIN] : [MUENCHEN]
		})
		const user = userEvent.setup()
		render(
			<ExistingTicketPicker
				api={api(locations)}
				journey={journey}
				options={defaultFareOptions()}
				onConfirm={vi.fn()}
				onClose={vi.fn()}
			/>,
		)

		expect((await screen.findByRole('alert')).textContent).toContain('Bahnhöfe konnten nicht geladen werden')
		available = true
		await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
		expect(await screen.findByText('Ticket gilt laut DB-Buchung')).toBeTruthy()
	})
})
