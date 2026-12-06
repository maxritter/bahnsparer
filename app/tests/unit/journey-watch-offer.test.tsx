import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { JourneyList } from '../../src/components/JourneyList.js'
import { JourneyWatchContext, WatchOrigin, type JourneyWatchContextValue } from '../../src/components/JourneyWatchOffer.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { defaultFareOptions, emptyWatchState, noFilters, type Traveller, type Watch } from '../../src/lib/types.js'

const leg = (over: Partial<TrackedLeg>): TrackedLeg => ({
	line: 'RE 1', category: 'RE', number: '1',
	from: 'Erkner', to: 'Berlin Hbf', fromExtId: '8010113', toExtId: '8011160',
	departure: '2026-11-30T06:52:00+01:00', arrival: '2026-11-30T07:16:00+01:00',
	actualArrival: '2026-11-30T07:16:00+01:00', cancelled: false,
	...over,
})

const BC25: Traveller = { type: 'ERWACHSENER', bahncard: 'BC25_2', deutschlandTicket: true }

const commute: TrackedJourney = {
	id: 'commute',
	createdAt: 0,
	legs: [
		leg({}),
		leg({
			line: 'ICE 1507', category: 'ICE', number: '1507',
			from: 'Berlin Hbf', to: 'Nürnberg Hbf', fromExtId: '8011160', toExtId: '8000284',
			departure: '2026-11-30T07:30:00+01:00', arrival: '2026-11-30T10:24:00+01:00',
			actualArrival: '2026-11-30T10:24:00+01:00',
		}),
	],
	farePaidEur: 34.99,
	lastCheckedAt: null,
	options: { ...defaultFareOptions(), travellers: [BC25] },
}

const NOW = Date.parse('2026-12-06T09:00:00+01:00')

const context = (over: Partial<JourneyWatchContextValue> = {}): JourneyWatchContextValue => ({
	profile: { travellers: [BC25], firstClass: false },
	native: true,
	today: '2026-12-06',
	onCreate: vi.fn(async () => {}),
	...over,
})

const show = (value: JourneyWatchContextValue | null) => render(
	<JourneyWatchContext.Provider value={value}>
		<JourneyList journeys={[commute]} now={NOW} onFare={vi.fn()} onRemove={vi.fn()} />
	</JourneyWatchContext.Provider>,
)

const openRow = async () => {
	const user = userEvent.setup()
	await user.click(screen.getByText('Erkner → Nürnberg Hbf'))
	return user
}

describe('the price alert offer in an opened journey', () => {
	it('stands between the itinerary and the delete action', async () => {
		show(context())
		await openRow()
		const offer = screen.getByRole('button', { name: 'Preis ab Berlin Hbf beobachten' })
		expect(screen.getByText('Nur der bezahlte Teil: ICE 1507 bis Nürnberg Hbf, montags.')).toBeTruthy()
		const body = offer.closest('.journey-body')!
		const order = [...body.querySelectorAll('.journey-itinerary, .journey-watch-offer, .journey-actions')]
			.map(element => element.className.split(' ').find(name => name.startsWith('journey-')))
		expect(order).toEqual(['journey-itinerary', 'journey-watch-offer', 'journey-actions'])
	})

	it('is absent without a Deutschlandticket in the profile, and outside the Fahrten tab', async () => {
		const { unmount } = show(context({ profile: { travellers: [{ ...BC25, deutschlandTicket: false }], firstClass: false } }))
		await openRow()
		expect(screen.queryByRole('button', { name: /Preis ab/ })).toBeNull()
		unmount()
		show(null)
		await openRow()
		expect(screen.queryByRole('button', { name: /Preis ab/ })).toBeNull()
	})

	it('confirms node, weekday, window, party and limit before creating the alert', async () => {
		const value = context()
		show(value)
		const user = await openRow()
		await user.click(screen.getByRole('button', { name: 'Preis ab Berlin Hbf beobachten' }))

		const sheet = screen.getByRole('dialog', { name: 'Preisalarm ab Berlin Hbf' })
		const facts = within(sheet)
		expect(facts.getByText('Berlin Hbf → Nürnberg Hbf')).toBeTruthy()
		expect(facts.getByText('Aus deiner Fahrt am Mo, 30. Nov. · ICE 1507')).toBeTruthy()
		expect(facts.getByText(
			'Dein Deutschlandticket deckt den RE 1 von Erkner bis Berlin Hbf. Beobachtet wird nur der Preis ab Berlin Hbf.',
		)).toBeTruthy()
		expect(facts.getByRole('button', { name: 'Mo' }).getAttribute('aria-pressed')).toBe('true')
		expect(facts.getByRole('button', { name: 'Fr' }).getAttribute('aria-pressed')).toBe('false')
		expect(sheet.textContent).toContain('8 Wochen im Voraus')
		expect(sheet.textContent).toContain('8 Termine')
		expect(facts.getByText('ab 07:00 Uhr')).toBeTruthy()
		expect(facts.getByText('Abfahrt bis 08:00 Uhr')).toBeTruthy()
		expect(facts.getByText('Dein ICE 1507 fuhr um 07:30 Uhr.')).toBeTruthy()
		expect(facts.getByText('1 Erwachsener (BC 25) · 2. Klasse')).toBeTruthy()
		expect(facts.getByText('Jeder neue Tiefstpreis')).toBeTruthy()
		expect(facts.getByText('Getrennte Tickets: Fahrgastrechte je Ticket.')).toBeTruthy()
		expect(facts.getByText('Automatische Prüfungen im Hintergrund.')).toBeTruthy()
		expect(value.onCreate).not.toHaveBeenCalled()

		await user.click(facts.getByRole('button', { name: 'Fr' }))
		await user.click(facts.getByRole('button', { name: 'Limit setzen' }))
		await user.type(facts.getByRole('textbox', { name: /Preislimit/ }), '29,99')
		await user.click(facts.getByRole('button', { name: 'Speichern' }))
		await user.click(facts.getByRole('button', { name: 'Preisalarm anlegen' }))

		expect(value.onCreate).toHaveBeenCalledTimes(1)
		const created = vi.mocked(value.onCreate).mock.calls[0][0]
		expect(created.origin.name).toBe('Berlin Hbf')
		expect(created.repeat).toEqual({ weekdays: [0, 4], weeks: 8 })
		expect(created.threshold).toBe(29.99)
		expect(created.filters).toMatchObject({ departureAfterMinutes: 420, departureBeforeMinutes: 480 })
	})

	it('cannot create an alert without a weekday', async () => {
		show(context())
		const user = await openRow()
		await user.click(screen.getByRole('button', { name: 'Preis ab Berlin Hbf beobachten' }))
		const sheet = within(screen.getByRole('dialog'))
		await user.click(sheet.getByRole('button', { name: 'Mo' }))
		expect(sheet.getByText('Mindestens einen Wochentag wählen.')).toBeTruthy()
		expect((sheet.getByRole('button', { name: 'Preisalarm anlegen' }) as HTMLButtonElement).disabled).toBe(true)
	})
})

describe('the origin line on the price alert', () => {
	const watch = (fromJourney: Watch['fromJourney']): Watch => ({
		id: 'w', origin: { id: 'b', extId: '8011160', name: 'Berlin Hbf' }, destination: { id: 'n', extId: '8000284', name: 'Nürnberg Hbf' },
		options: defaultFareOptions(), filters: noFilters(), threshold: null, days: 8, createdAt: 0, fromJourney,
		...emptyWatchState(),
	})

	it('says where the alert came from and why it starts at the node', () => {
		render(<WatchOrigin watch={watch({ origin: 'Erkner', destination: 'Nürnberg Hbf', feeder: ['RE 1'], node: 'Berlin Hbf' })} />)
		expect(screen.getByText(
			'Aus deiner Fahrt Erkner → Nürnberg Hbf. Dein Deutschlandticket deckt den RE 1 bis Berlin Hbf.',
		)).toBeTruthy()
	})

	it('names several feeders without an article and an S-Bahn with its own', () => {
		const { container, rerender } = render(<WatchOrigin watch={watch({ origin: 'A', destination: 'C', feeder: ['S 3'], node: 'B' })} />)
		expect(container.textContent).toContain('deckt die S 3 bis B.')
		rerender(<WatchOrigin watch={watch({ origin: 'A', destination: 'C', feeder: ['Bus 145', 'S 3', 'RE 1'], node: 'B' })} />)
		expect(container.textContent).toContain('deckt Bus 145, S 3 und RE 1 bis B.')
	})

	it('shows nothing for a hand-made alert', () => {
		const { container } = render(<WatchOrigin watch={watch(undefined)} />)
		expect(container.textContent).toBe('')
	})
})
