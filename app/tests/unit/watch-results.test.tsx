import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { WatchResults } from '../../src/components/WatchResults.js'
import { defaultFareOptions, type Station } from '../../src/lib/types.js'
import type { WatchDayRow } from '../../src/lib/watch-view.js'

const { openShareSheet, shareDay } = vi.hoisted(() => ({
	openShareSheet: vi.fn(async () => 'shared'),
	shareDay: vi.fn(() => ({ title: 'Fahrtag', text: 'Fahrtag', url: 'https://bahnsparer.de/teilen' })),
}))

vi.mock('../../src/lib/share.js', () => ({
	openShareSheet,
	shareDay,
	shareButtonLabel: (outcome: string | null, idle: string, copied: string) =>
		outcome === 'copied' ? copied : outcome === 'unavailable' ? 'Teilen nicht m\u00f6glich' : idle,
}))

const origin: Station = { id: 'a', extId: 'a', name: 'Berlin Hbf' }
const destination: Station = { id: 'b', extId: 'b', name: 'Hamburg Hbf' }

const row = (guidance: WatchDayRow['guidance']): WatchDayRow => ({
	isoDay: '2026-08-20',
	observation: {
		at: 2000,
		price: guidance?.kind === 'above-prior-low' ? guidance.current : 49,
		connection: null,
	},
	previousPrice: guidance?.kind === 'above-prior-low' ? 80 : 69,
	cheapest: true,
	altFare: null,
	guidance,
})


const renderRows = (rows: WatchDayRow[], firstClass = false): void => {
	const options = defaultFareOptions()
	options.firstClass = firstClass
	render(
		<WatchResults
			rows={rows}
			origin={origin}
			destination={destination}
			options={options}
			ownsDeutschlandTicket={false}
			today="2026-08-25"
		/>,
	)
}

describe('exact-day booking guidance', () => {
	it('does not promise a background-check interval before the first price arrives', () => {
		renderRows([])

		expect(screen.getByText(/erste Preise erscheinen nach der Pr\u00fcfung/)).toBeTruthy()
		expect(screen.queryByText(/15 Minuten/)).toBeNull()
	})

	it('surfaces a second chance without telling an experienced traveller to book', () => {
		renderRows([row({
			kind: 'returned-low', current: 49, low: 49, previous: 69,
			observations: 3, lastSeenAt: 3000,
		})])

		expect(screen.getByText('Wieder am Tiefstpreis')).toBeTruthy()
		expect(screen.getByText(/Diesen Preis gab es schon einmal/)).toBeTruthy()
		expect(screen.getByText(/keine Preisprognose/)).toBeTruthy()
		expect(screen.queryByText(/Jetzt buchen|Weiter beobachten/)).toBeNull()
	})

	it('names a meaningfully lower price without pretending to know what happens next', () => {
		renderRows([row({
			kind: 'above-prior-low', current: 70, low: 50, difference: 20,
			observations: 2, lastSeenAt: 3000,
		})])

		expect(screen.getByText('Schon günstiger gesehen')).toBeTruthy()
		expect(screen.getByText(/Tiefstpreis 50,00.*aktuell 20,00.*dar.ber/)).toBeTruthy()
		expect(screen.getByText(/keine Preisprognose/)).toBeTruthy()
		expect(screen.queryByText(/Jetzt buchen|Weiter beobachten/)).toBeNull()
	})

	it('renders no placeholder when there is no useful signal', () => {
		renderRows([row(null)])

		expect(screen.queryByText(/Tiefstpreis|Preisprognose|Verlauf/)).toBeNull()
	})

	it('shows a provider-only foreign-currency price without duplicating it as an alternative', () => {
		const providerRow = row(null)
		providerRow.observation = {
			at: 2000,
			price: 43.25,
			connection: null,
			provider: {
				id: 'snalltaget',
				name: 'Sn\u00e4llt\u00e5get',
				originalPrice: { amount: 499, currency: 'SEK' },
				approximation: { source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376 },
			},
		}
		providerRow.altFare = {
			price: 43.25,
			operator: 'Sn\u00e4llt\u00e5get',
			departure: '2026-08-20T08:00:00+02:00',
			durationMs: 5 * 3600_000,
			changes: 0,
			departureStation: 'Berlin Hbf',
			originalPrice: { amount: 499, currency: 'SEK' },
			approximation: { source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376 },
		}

		renderRows([providerRow])

		expect(screen.getByText('Sn\u00e4llt\u00e5get')).toBeTruthy()
		expect(screen.getByText(/499 SEK/)).toBeTruthy()
		expect(screen.getByText(/ca\. 43,25/)).toBeTruthy()
		// Where the euro figure comes from (P2): the rate's day, in words.
		expect(screen.getByText('EZB-Kurs von gestern')).toBeTruthy()
		expect(document.querySelector('.wr-alt')).toBeNull()
	})

	it('lets a watched fare be shared even when DB stored no individual train', async () => {
		const user = userEvent.setup()
		renderRows([row(null)])
		await user.click(screen.getByRole('button', { name: /Tag teilen/ }))
		expect(shareDay).toHaveBeenCalledWith(
			{ from: origin, to: destination }, '2026-08-20', 49, expect.stringContaining('bahn.de'),
		)
		expect(openShareSheet).toHaveBeenCalledOnce()
	})
})
