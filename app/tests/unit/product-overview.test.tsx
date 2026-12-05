import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { JourneyOverview, WatchOverview } from '../../src/components/ProductOverview.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import { defaultFareOptions, emptyWatchState, noFilters, type Watch } from '../../src/lib/types.js'

const journey: TrackedJourney = {
	id: 'j1',
	createdAt: 0,
	legs: [{
		line: 'ICE 691',
		category: 'ICE',
		number: '691',
		from: 'Berlin Hbf',
		to: 'M\u00fcnchen Hbf',
		fromExtId: '8098160',
		toExtId: '8000261',
		departure: '2026-08-12T08:00:00+02:00',
		arrival: '2026-08-12T12:00:00+02:00',
		actualArrival: '2026-08-12T12:05:00+02:00',
		cancelled: false,
	}],
	farePaidEur: null,
	lastCheckedAt: null,
}

const watch: Watch = {
	...emptyWatchState(),
	id: 'w1',
	origin: { id: 'a', extId: 'a', name: 'Berlin Hbf' },
	destination: { id: 'b', extId: 'b', name: 'M\u00fcnchen Hbf' },
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: null,
	days: 1,
	dates: ['2026-08-20'],
	createdAt: 0,
	observations: {
		'2026-08-20': [
			{ at: 1_000, price: 89.99, connection: null },
			{ at: 2_000, price: 59.99, connection: null },
		],
	},
}

describe('product overviews', () => {
	it('exposes each named overview as a screen-reader region', () => {
		render(
			<>
				<JourneyOverview journeys={[]} now={0} />
				<WatchOverview watches={[]} />
			</>,
		)

		expect(screen.getByRole('region', { name: 'Statistik deiner Fahrten' })).toBeTruthy()
		expect(screen.getByRole('region', { name: 'Statistik deiner Preisalarme' })).toBeTruthy()
	})

	it('shows a real dash for empty statistics, never the escape text', () => {
		const { container } = render(
			<>
				<JourneyOverview journeys={[]} now={0} />
				<WatchOverview watches={[]} />
			</>,
		)

		// Two unmeasured figures: punctuality and delay (F2). The price strip
		// says "noch keiner beobachtet" in words instead of a dash.
		expect(screen.getAllByText('\u2013')).toHaveLength(2)
		expect(screen.getByText('noch keiner beobachtet')).toBeTruthy()
		expect(container.textContent).not.toContain('\\u2013')
	})

	it('explains the denominator behind a journey punctuality rate', () => {
		render(<JourneyOverview journeys={[journey]} now={Date.parse('2026-08-13T12:00:00+02:00')} />)

		expect(screen.queryByText('Deine Fahrten')).toBeNull()
		// "7 von 9 erfassten Ankünften" (F2), never a percentage without its denominator.
		expect(screen.getByText('1 von 1')).toBeTruthy()
		expect(screen.getByText('erfasster Ankunft', { selector: '.stat-sub' })).toBeTruthy()
		expect(screen.queryByText(/100 %/)).toBeNull()
	})

	it('names actual arrivals as the only basis for punctuality and delay', () => {
		render(<JourneyOverview journeys={[journey]} now={Date.parse('2026-08-13T12:00:00+02:00')} />)
		// The label beside each figure carries the rule (12a, 2026-09-18); a
		// footnote repeating it underneath is gone.
		expect(screen.getByText('erfasster Ankunft', { selector: '.stat-sub' })).toBeTruthy()
		expect(screen.getByText('erfasste Ankünfte', { selector: '.stat-sub' })).toBeTruthy()
		expect(screen.queryByText(/berücksichtigen nur Fahrten/)).toBeNull()
	})

	it('says a total delay past the hour in hours and minutes', () => {
		// "73 min" made the reader convert (tester request, 2026-08-20); under an
		// hour the figure stays plain minutes, as the 5-minute fixture shows.
		const late = {
			...journey,
			legs: journey.legs.map(leg => ({ ...leg, actualArrival: '2026-08-12T13:13:00+02:00' })),
		}
		render(<JourneyOverview journeys={[late]} now={Date.parse('2026-08-13T12:00:00+02:00')} />)
		expect(screen.getByText('1 h 13 min', { selector: '.stat-value' })).toBeTruthy()
	})

	it('keeps total delay unknown until an arrival was captured', () => {
		const unmeasured = {
			...journey,
			legs: journey.legs.map(leg => ({ ...leg, actualArrival: null })),
		}
		render(<JourneyOverview journeys={[unmeasured]} now={Date.parse('2026-08-13T12:00:00+02:00')} />)

		// Punctuality and delay are both unmeasured; neither reads as zero.
		expect(screen.getAllByText('\u2013')).toHaveLength(2)
		expect(screen.getByText('noch keine Ankunft erfasst')).toBeTruthy()
		expect(screen.queryByText('0 min')).toBeNull()
	})

	it('calls a lower observed fare a drop, not money the traveller saved', () => {
		const { container } = render(<WatchOverview watches={[watch]} />)

		expect(screen.queryByText('Deine Preisbeobachtung')).toBeNull()
		// The count is the figure, the largest drop rides under it (P2).
		expect(screen.getByText('Preisr\u00fcckg\u00e4nge')).toBeTruthy()
		expect(screen.getAllByText('1', { selector: '.stat-value' })).toHaveLength(2)
		expect(screen.getByText(/gr\u00f6\u00dfter 30,00/)).toBeTruthy()
		expect(screen.getByText('Beobachtete Preisr\u00fcckg\u00e4nge sind keine gebuchte Ersparnis.')).toBeTruthy()
		expect(container.textContent).not.toContain('gespart')
	})

	it('counts the active alerts and says in words when no day has a price yet', () => {
		render(<WatchOverview watches={[{ ...watch, observations: {} }]} />)

		expect(screen.getByText('Aktive Alarme')).toBeTruthy()
		expect(screen.getByText('noch kein Reisetag mit Preis')).toBeTruthy()
		expect(screen.queryByText(/0 Reisetage mit Preis/)).toBeNull()
	})
})
