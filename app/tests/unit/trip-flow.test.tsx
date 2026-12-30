import { useState, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TripFlow, type FlowLeg } from '../../src/components/TripFlow.js'
import type { PickerSort } from '../../src/components/ConnectionPicker.js'
import { loadDelayTable } from '../../src/lib/delay-table.js'
import { loadScoreModel } from '../../src/lib/score.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { VendoApi } from '../../src/lib/db-vendo.js'
import type { OperatorProvider, OperatorTrip } from '../../src/lib/operators.js'
import {
	defaultFareOptions, noFilters,
	type CalendarCell, type Connection, type FareFilters, type FareInterval, type FareOptions, type Leg, type Station,
} from '../../src/lib/types.js'
import { makeConnection, makeLeg } from '../support/factories.js'

vi.mock('../../src/data/delays.json', () => ({
	default: {
		von: '2026-01', bis: '2026-07',
		quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
		lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'abfahrtPuenktlich', 'ausfall', 'beobachtungen'],
		// 51% punctual on arrival, p90 24 min; 55% on departure; 5% cancelled, 209 stops.
		zuege: { '8000261': { ICE1: '1f.o.1j.5.5t' } },
		basis: { '8000261': { ICE: '1a.s.1e.4.a9' } },
	},
}))
vi.mock('../../src/data/score-model.json', () => ({
	default: {
		von: '2026-01', bis: '2026-05', zurueckgehalten: ['2026-06', '2026-07'],
		mindestUmstiegMinuten: 5,
		umstieg: {
			merkmale: ['feederArrivalPunctual', 'feederArrivalP90', 'feederCancelled',
				'connectorDeparturePunctual', 'connectorCancelled',
				'plannedGap', 'slackAgainstFeederP90', 'logSlack', 'hourOfDay', 'isWeekend'],
			gewichte: [0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0], achsenabschnitt: 0,
		},
		ankunft: {
			merkmale: ['arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay', 'isWeekend'],
			gewichte: [0.04, 0, 0, 0, 0], achsenabschnitt: -1,
		},
		kalibrierungsfehler: 1.97, spreizung: 59.4,
	},
}))

const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })

const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	// German station ids by default: DB names every stop it returns, and a
	// Deutschlandticket is only confirmed for a journey that stays in Germany.
	from: 'A', to: 'B', fromExtId: '8000001', toExtId: '8000002',
	...over,
})

const connection = (over: Partial<Connection> = {}): Connection => makeConnection({
	legs: [leg()],
	...over,
})

const interval = (connections: Connection[]): FareInterval => ({
	from: '2026-08-20T00:00:00',
	to: '2026-08-21T00:00:00',
	price: Math.min(...connections.map(item => item.price as number)),
	isBest: true,
	partial: false,
	connections,
})

const cell = (isoDay: string, connections: Connection[]): CalendarCell => ({
	isoDay,
	past: false,
	price: Math.min(...connections.map(item => item.price as number)),
	intervals: [interval(connections)],
})

/** Seven days so the grid renders a full week; only the first carries fares. */
const week = (connections: Connection[]): CalendarCell[] => [
	cell('2026-08-20', connections),
	...['21', '22', '23', '24', '25', '26'].map(day => ({
		isoDay: `2026-08-${day}`, past: false, price: null,
	})),
]

const flowLeg = (over: Partial<FlowLeg> = {}): FlowLeg => ({
	key: 'outbound',
	origin: station('Koeln Hbf'),
	destination: station('Hamburg Hbf'),
	cells: week([connection()]),
	messages: [],
	watchedDays: new Set<string>(),
	...over,
})

const api = (): DbApi => ({
	locations: vi.fn(),
	bestPriceForDay: vi.fn(),
	journeysAt: vi.fn(async () => []),
	fareLadder: vi.fn(async () => []),
	journeyFromShare: vi.fn(),
})

const vendoApi = (): VendoApi => ({
	searchStations: vi.fn(async () => []),
	nearbyStations: vi.fn(async () => []),
	departures: vi.fn(async () => []),
	arrivals: vi.fn(async () => []),
	trainRun: vi.fn(),
})

const Flow = ({
	legs, filters, client, operators = [], options = defaultFareOptions(),
	compareFirstClass = false, onEditSearch = vi.fn(), watchOffer,
	reviewMilestoneId, onReviewMilestone, native = false, onWatchDay = vi.fn(), onFilters,
}: {
	/** Whether background checks exist here; off like the browser unless a test is about it. */
	native?: boolean
	/** The day-watch action, observable when a test is about it. */
	onWatchDay?: (leg: 'outbound' | 'inbound', isoDay: string, threshold?: number) => void
	legs: FlowLeg[]
	filters: FareFilters
	client?: DbApi
	operators?: OperatorProvider[]
	options?: FareOptions
	/** The additive first-class request, off unless a test is about it. */
	compareFirstClass?: boolean
	onEditSearch?: () => void
	/** The app's price-watch offer, when a test is about where it lands. */
	watchOffer?: ReactNode
	reviewMilestoneId?: number
	onReviewMilestone?: (id: number) => void
	/** Absent like the app's flows that cannot filter: the Tag step then shows no filter row. */
	onFilters?: (next: FareFilters) => void
}) => {
	const [step, setStep] = useState(0)
	// The app keeps the order outside the picker, because the picker is remounted
	// for every opened day. The harness has to do the same or it proves nothing.
	const [sort, setSort] = useState<PickerSort>('recommended')
	return (
		<>
		{/* The app's step rail is the way back (2026-09 audit); the harness stands in for it. */}
		<button type="button" onClick={() => setStep(current => Math.max(0, current - 1))}>Schritt zur&uuml;ck</button>
		<TripFlow
			legs={legs}
			api={client ?? api()}
			vendoApi={vendoApi()}
			operators={operators}
			options={options}
			compareFirstClass={compareFirstClass}
			filters={filters}
			sort={sort}
			onSort={setSort}
			ownsDeutschlandTicket={false}
			step={step}
			onStep={setStep}
			onEditSearch={onEditSearch}
			onWatchDay={onWatchDay}
			native={native}
			reviewMilestoneId={reviewMilestoneId}
			onReviewMilestone={onReviewMilestone}
			{...(onFilters ? { onFilters } : {})}
			{...(watchOffer ? { watchOffer } : {})}
		/>
		</>
	)
}

describe('review milestones', () => {
	it('counts a complete summary after the quiet pause', async () => {
		vi.useFakeTimers()
		try {
			const onReviewMilestone = vi.fn()
			render(
				<Flow
					legs={[flowLeg()]}
					filters={noFilters()}
					reviewMilestoneId={17}
					onReviewMilestone={onReviewMilestone}
				/>,
			)
			await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
			act(() => { forward().click() })
			act(() => { forward().click() })
			expect(onReviewMilestone).not.toHaveBeenCalled()
			await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
			expect(onReviewMilestone).toHaveBeenCalledOnce()
			expect(onReviewMilestone).toHaveBeenCalledWith(17)
		} finally {
			vi.useRealTimers()
		}
	})

	it('never counts a partial fare as a completed review moment', async () => {
		vi.useFakeTimers()
		try {
			const onReviewMilestone = vi.fn()
			render(
				<Flow
					legs={[flowLeg({ cells: week([connection({ hasPartialPrice: true })]) })]}
					filters={noFilters()}
					reviewMilestoneId={18}
					onReviewMilestone={onReviewMilestone}
				/>,
			)
			await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
			act(() => { forward().click() })
			act(() => { forward().click() })
			await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
			expect(onReviewMilestone).not.toHaveBeenCalled()
		} finally {
			vi.useRealTimers()
		}
	})
})

const renderFlow = async (
	legs: FlowLeg[],
	filters: FareFilters = noFilters(),
	client?: DbApi,
	compareFirstClass = false,
	onFilters?: (next: FareFilters) => void,
) => {
	const view = render(
		<Flow legs={legs} filters={filters} compareFirstClass={compareFirstClass}
			{...(onFilters ? { onFilters } : {})}
			{...(client ? { client } : {})} />,
	)
	await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
	return view
}

/**
 * The flow's one advance button, whatever the step calls it: a day step says
 * which day's connections it opens, a Zug step where it continues to.
 */
const forward = () =>
	screen.getByRole('button', { name: /Weiter zur|Verbindungen am|Wähle einen Reisetag/ }) as HTMLButtonElement

/**
 * The guard this answers: an overnight outbound arrives on the NEXT day, so a
 * return dated that same day passes the day rule while every one of its
 * departures is still before the traveller lands. Advancing then priced a trip
 * nobody can take, and the summary fell back to a whole-day booking link for it.
 */
describe('a leg with no train it may take', () => {
	const overnight = connection({
		departure: '2026-08-20T20:00:00Z',
		arrival: '2026-08-21T08:00:00Z',
		price: 40,
	})

	const legsWithEarlyReturn = (): FlowLeg[] => [
		flowLeg({ cells: week([overnight]) }),
		flowLeg({
			key: 'inbound',
			origin: station('Hamburg Hbf'),
			destination: station('Koeln Hbf'),
			// Dated the day the outbound ARRIVES, but leaving three hours before it.
			cells: [
				cell('2026-08-21', [connection({
					departure: '2026-08-21T05:00:00Z', arrival: '2026-08-21T09:00:00Z', price: 30,
				})]),
				...['22', '23', '24', '25', '26', '27'].map(day => ({
					isoDay: `2026-08-${day}`, past: false, price: null,
				})),
			],
		}),
	]

	it('will not let the traveller carry it into the summary', async () => {
		const user = userEvent.setup()
		await renderFlow(legsWithEarlyReturn())
		await user.click(forward()) // Tag -> Zug, Hinfahrt
		await user.click(forward()) // Zug -> Tag, Rückfahrt
		expect(screen.getAllByText(/Rückfahrt/).length).toBeGreaterThan(0)
		// The train step explains the empty list; the summary stays unavailable.
		await user.click(forward())
		expect(forward().disabled).toBe(true)
		expect(screen.getByText(/Keine passende Verbindung nach der Ankunft/)).toBeTruthy()
	})

	it('says why, rather than leaving a dead button', async () => {
		const user = userEvent.setup()
		await renderFlow(legsWithEarlyReturn())
		await user.click(forward())
		await user.click(forward())
		await user.click(forward())
		expect(document.querySelectorAll('.picker li.connection')).toHaveLength(0)
		expect(screen.queryByText('vor der Ankunft')).toBeNull()
		expect(screen.getAllByText(/Keine passende Verbindung nach der Ankunft/)).toHaveLength(1)
		expect(screen.getByText(/Anderen Tag wählen/)).toBeTruthy()
	})

	it.each([false, true])('uses loaded provider departures to enable the return overview (eligible=%s)', async eligible => {
		const user = userEvent.setup()
		const trip: OperatorTrip = {
			id: 'return', providerId: 'flix', operator: 'FlixTrain',
			departure: `2026-08-21T${eligible ? '10' : '05'}:00:00Z`,
			arrival: '2026-08-21T14:00:00Z', durationMs: 4 * 3600_000,
			price: 19.99, changes: 0,
			departureStation: 'Hamburg Hbf', arrivalStation: 'Koeln Hbf',
			departureStopId: 'hamburg', arrivalStopId: 'koeln',
		}
		const provider: OperatorProvider = {
			id: 'flix', name: 'FlixTrain',
			serves: from => from.name === 'Hamburg Hbf' ? { providerId: 'flix' } : null,
			blocks: () => null,
			day: vi.fn(async () => [trip]),
			bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
		}
		const legs = legsWithEarlyReturn()
		legs[1] = { ...legs[1], operatorFares: { '2026-08-21': trip } }
		render(<Flow legs={legs} filters={noFilters()} operators={[provider]} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		await user.click(forward())
		await user.click(forward())
		await user.click(forward())
		await waitFor(() => expect(provider.day).toHaveBeenCalled())
		if (eligible) {
			expect(forward().disabled).toBe(true)
			const row = document.querySelector('.picker li.connection') as HTMLElement
			await user.click(within(row).getByRole('button', { name: 'W\u00e4hlen' }))
			expect(forward().disabled).toBe(false)
			await user.click(forward())
			expect(screen.getAllByText(/FlixTrain/).length).toBeGreaterThan(0)
		} else {
			expect(document.querySelectorAll('.picker li.connection')).toHaveLength(0)
			expect(forward().disabled).toBe(true)
		}
	})
})

/**
 * The bug this answers: a train chosen on step one belongs to a picker that
 * unmounts when the traveller moves on, while the filter bar stays reachable
 * the whole time. Tightening a filter afterwards left the booking link pointing
 * at a train the traveller's own filters exclude.
 */
describe('a chosen train the filters stop allowing', () => {
	const slow = connection({ durationMs: 9 * 3600_000, price: 20 })
	const fast = connection({
		departure: '2026-08-20T12:00:00Z', arrival: '2026-08-20T14:00:00Z',
		durationMs: 2 * 3600_000, price: 60,
	})

	it('is dropped and replaced once it no longer matches', async () => {
		const user = userEvent.setup()
		const legs = [flowLeg({ cells: week([slow, fast]) })]
		const { rerender } = await renderFlow(legs)

		// The cheapest train is chosen for the traveller, and it is the slow one.
		await user.click(forward()) // Tag -> Zug, where the default is derived
		await user.click(forward()) // Zug -> Übersicht
		expect(screen.getAllByText('20,00 €').length).toBeGreaterThan(0)

		// Now a duration filter excludes it, from a control outside this component.
		await act(async () => {
			rerender(<Flow legs={legs} filters={{ ...noFilters(), maxDurationHours: 4 }} />)
		})

		// The summary must not still be booking the nine-hour train.
		expect(screen.queryAllByText('20,00 €')).toHaveLength(0)
		expect(screen.getAllByText('60,00 €').length).toBeGreaterThan(0)
	})

	it('is replaced when it exceeds the allowed time above the fastest connection', async () => {
		const user = userEvent.setup()
		const legs = [flowLeg({ cells: week([slow, fast]) })]
		const { rerender } = await renderFlow(legs)
		await user.click(forward())
		await user.click(forward())
		expect(screen.getAllByText('20,00 €').length).toBeGreaterThan(0)

		await act(async () => {
			rerender(<Flow legs={legs} filters={{ ...noFilters(), maxExtraDurationMinutes: 60 }} />)
		})

		expect(screen.queryAllByText('20,00 €')).toHaveLength(0)
		expect(screen.getAllByText('60,00 €').length).toBeGreaterThan(0)
	})
})

describe('a D-Ticket-only calendar', () => {
	it('does not present the regular fare as the price a holder pays', async () => {
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		const pricedCells = ['20', '21', '22', '23', '24', '25', '26'].map(day =>
			cell(`2026-08-${day}`, [connection({
				departure: `2026-08-${day}T06:00:00Z`,
				arrival: `2026-08-${day}T10:00:00Z`,
				price: 51,
			})]))

		render(<Flow
			legs={[flowLeg({ cells: pricedCells })]}
			filters={noFilters()}
			options={options}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		expect(screen.queryByText(/Spanne|Alle Tage/)).toBeNull()
		expect(screen.queryByText('51,00 \u20ac')).toBeNull()
		expect(screen.getAllByRole('button', { name: /D-Ticket-Verbindungen pr\u00fcfen/ })).toHaveLength(7)
		expect(screen.getAllByText('pr\u00fcfen')).toHaveLength(7)
		expect(screen.getByText(/pr\u00fcft die Verbindungen f\u00fcr dein Deutschlandticket/)).toBeTruthy()
	})
})

describe('a chosen D-Ticket connection loaded beside the calendar fares', () => {
	const covered = connection({
		departure: '2026-08-20T06:40:00Z',
		arrival: '2026-08-20T07:11:00Z',
		durationMs: 31 * 60_000,
		price: null,
		legs: [leg({
			line: 'IC 2388', product: 'REGIONAL', category: 'IC', number: '2388',
			departure: '2026-08-20T06:40:00Z', arrival: '2026-08-20T07:11:00Z',
		})],
	})

	it('stays selected when the flow validates filters outside the picker', async () => {
		const user = userEvent.setup()
		const ordinary = connection({ price: 36 })
		const client = api()
		const coveredDay = (isoDay: string) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval([covered])],
		})
		let coveredCalls = 0
		let finishReload: ((day: ReturnType<typeof coveredDay>) => void) | null = null
		const reloaded = new Promise<ReturnType<typeof coveredDay>>(resolve => { finishReload = resolve })
		client.bestPriceForDay = vi.fn(async (_from, _to, isoDay, options) => {
			if (!options.deutschlandTicketOnly) return {
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [interval([ordinary])],
			}
			coveredCalls += 1
			return coveredCalls === 1 ? coveredDay(isoDay) : reloaded
		})
		const options = defaultFareOptions()
		options.travellers = [
			{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true },
			{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false },
		]

		const legs = [flowLeg({ cells: week([ordinary]) })]
		const filters = { ...noFilters(), maxExtraDurationMinutes: 60 }
		const { rerender } = render(<Flow
			legs={legs}
			filters={filters}
			client={client}
			options={options}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		// The list lives on the Zug step now.
		await user.click(forward())

		const coveredLabel = await screen.findByText('IC 2388')
		const row = coveredLabel.closest('li')
		const choose = [...(row?.querySelectorAll('button') ?? [])]
			.find(button => button.textContent === 'W\u00e4hlen')
		expect(choose).toBeTruthy()
		await user.click(choose as HTMLButtonElement)
		await waitFor(() => expect(row?.textContent).toContain('Gew\u00e4hlt'))
		// The result-level filter bar can rerender the flow while this picker is
		// mounted or after it has been left. A covered connection was loaded by the
		// picker, so it is deliberately absent from the calendar cell in `legs`.
		rerender(<Flow
			legs={legs}
			filters={{ ...filters }}
			client={client}
			options={options}
		/>)
		await waitFor(() => expect(row?.textContent).toContain('Gew\u00e4hlt'))

		await user.click(forward())
		expect(screen.queryByText(/keine einzelne Verbindung/)).toBeNull()
		expect(screen.getAllByText('IC 2388').length).toBeGreaterThan(0)

		await user.click(screen.getByRole('button', { name: 'Schritt zurück' }))
		await act(async () => { finishReload?.(coveredDay('2026-08-20')) })
		const restoredLabel = await screen.findByText('IC 2388')
		expect(restoredLabel.closest('li')?.textContent).toContain('Gewählt')
	})
})

describe('a chosen operator the filters stop allowing', () => {
	const flixTrip: OperatorTrip = {
		id: 'flix-1', providerId: 'flixtrain', operator: 'FlixTrain',
		departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T11:00:00Z',
		durationMs: 4 * 3600_000, price: 10, changes: 0,
		departureStation: 'Koeln Hbf', arrivalStation: 'Hamburg Hbf',
		departureStopId: 'koeln', arrivalStopId: 'hamburg',
	}
	const provider: OperatorProvider = {
		id: 'flixtrain', name: 'FlixTrain',
		matchesLeg: candidate => /(^|\b)flx(?:train)?\b/i.test(candidate.line) ||
			/flix/i.test(candidate.operator ?? ''),
		serves: () => ({ providerId: 'flixtrain' }),
		blocks: () => null,
		day: vi.fn(async () => [flixTrip]),
		bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
	}

	it('opens a day that only another provider priced', async () => {
		const user = userEvent.setup()
		const cells = week([connection()]).map((candidate, index) => index === 0
			? { ...candidate, price: null, intervals: [] }
			: candidate)
		render(<Flow
			legs={[flowLeg({
				cells,
				operatorFares: { '2026-08-20': flixTrip },
			})]}
			filters={noFilters()}
			operators={[provider]}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		const open = forward()
		expect(open.disabled).toBe(false)
		await user.click(open)
		const providerName = (await within(screen.getByRole('list')).findAllByText('FlixTrain'))[0]
		const row = providerName.closest('li')
		const choose = [...(row?.querySelectorAll('button') ?? [])]
			.find(button => button.textContent === 'W\u00e4hlen')
		expect(choose).toBeTruthy()
		await user.click(choose as HTMLButtonElement)
		await user.click(forward())
		expect(screen.getAllByText('10,00 \u20ac').length).toBeGreaterThan(0)
		expect(screen.getByRole('link', { name: 'Bei FlixTrain buchen' })).toBeTruthy()
	})

	it('removes it from the summary and falls back to the matching DB train', async () => {
		const user = userEvent.setup()
		const legs = [flowLeg()]
		const { rerender } = render(
			<Flow legs={legs} filters={noFilters()} operators={[provider]} />,
		)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		await user.click(forward())

		const flix = await screen.findByText('FlixTrain')
		await user.click(flix.closest('li')?.querySelector('button') as HTMLElement)
		await user.click(forward())
		expect(screen.getAllByText('10,00 \u20ac').length).toBeGreaterThan(0)

		await act(async () => {
			rerender(
				<Flow
					legs={legs}
					filters={{ ...noFilters(), hiddenOperators: ['flixtrain'] }}
					operators={[provider]}
				/>,
			)
		})

		expect(screen.queryAllByText('10,00 \u20ac')).toHaveLength(0)
		expect(screen.getAllByText('40,00 \u20ac').length).toBeGreaterThan(0)
	})

	it('removes a DB-listed FlixTrain before the overview can keep or price it', async () => {
		const user = userEvent.setup()
		const flix = connection({
			price: 9.99,
			legs: [leg({ line: 'FLX 20', category: 'FLX', number: '20', operator: 'FlixTrain GmbH' })],
		})
		const db = connection({ price: 40, legs: [leg({ line: 'ICE 1', operator: 'DB Fernverkehr AG' })] })
		const legs = [flowLeg({ namedDay: '2026-08-20', cells: week([flix, db]) })]
		const { rerender } = render(
			<Flow legs={legs} filters={noFilters()} operators={[provider]} />,
		)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		const flixLabel = await screen.findByText('FLX 20')
		await waitFor(() => expect(flixLabel.closest('li')?.textContent).toContain('Gew\u00e4hlt'))
		await user.click(forward())
		expect(screen.getAllByText('9,99 \u20ac').length).toBeGreaterThan(0)

		rerender(
			<Flow
				legs={legs}
				filters={{ ...noFilters(), hiddenOperators: ['flixtrain'] }}
				operators={[provider]}
			/>,
		)

		await waitFor(() => expect(screen.queryAllByText('9,99 \u20ac')).toHaveLength(0))
		expect(screen.getAllByText('40,00 \u20ac').length).toBeGreaterThan(0)
	})
})

/**
 * The cheapest COMBINATION, which neither grid can show on its own.
 *
 * Both directions were scanned - up to 56 requests - and each grid marks its own
 * cheapest day. That is not the answer a flexible round-trip traveller asked
 * for: the two cheapest days regularly fall the wrong way round, and the
 * cheapest takeable trip is a pairing neither grid highlights. The arithmetic is
 * free, so leaving it unsaid wastes the requests already spent.
 */
describe('the day combinations of a round trip', () => {
	// Each day's train has to depart on that day: the return step refuses a
	// connection leaving before the outbound arrives, so a fixture that stamps
	// every train with the same date makes every return unreachable.
	const priced = (isoDay: string, price: number): CalendarCell => ({
		isoDay,
		past: false,
		price,
		intervals: [interval([connection({
			price,
			departure: `${isoDay}T06:00:00Z`,
			arrival: `${isoDay}T10:00:00Z`,
		})])],
	})

	const roundTrip = (): FlowLeg[] => [
		flowLeg({
			key: 'outbound',
			cells: [priced('2026-08-20', 60), priced('2026-08-21', 20), priced('2026-08-22', 55)],
		}),
		flowLeg({
			key: 'inbound',
			origin: station('Hamburg Hbf'),
			destination: station('Koeln Hbf'),
			cells: [priced('2026-08-20', 10), priced('2026-08-23', 50), priced('2026-08-24', 45)],
		}),
	]

	const openSummary = async () => {
		await renderFlow(roundTrip())
		await userEvent.click(forward()) // Tag -> Zug, Hinfahrt
		await userEvent.click(forward()) // Zug -> Tag, Rückfahrt
		await userEvent.click(forward()) // Tag -> Zug, Rückfahrt
		await userEvent.click(forward()) // Zug -> Übersicht
	}
	const openPairs = async () => {
		await openSummary()
		await userEvent.click(screen.getByText('Andere Reisetage'))
	}

	it('keeps alternative day pairs behind a named disclosure', async () => {
		await openSummary()
		expect(screen.queryAllByRole('button', { name: /Diese Kombination w/ })).toHaveLength(0)

		await userEvent.click(screen.getByText('Andere Reisetage'))
		expect(screen.getAllByRole('button', { name: /Diese Kombination w/ }).length).toBeGreaterThan(0)
	})

	// Pixel review, 2026-09-08: the disclosure belongs to the summary's flow,
	// above the sticky pay bar - not under it, where the bar is the last thing.
	it('places the disclosure inside the summary before the pay bar', async () => {
		await openSummary()
		const disclosure = screen.getByText('Andere Reisetage').closest('details')
		const summary = document.querySelector('.trip-summary')
		const pay = document.querySelector('.trip-pay')
		expect(summary?.contains(disclosure)).toBe(true)
		expect(pay).toBeTruthy()
		expect(disclosure!.compareDocumentPosition(pay!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})

	it('lists one combination per priced outbound day', async () => {
		await openPairs()
		const rows = screen.getAllByRole('button', { name: /Diese Kombination w/ })
		// Three priced outbound days; 22-08 still has takeable returns on 23 and 24.
		expect(rows).toHaveLength(3)
	})

	it('puts the cheapest takeable combination first, not the cheapest two days', async () => {
		await openPairs()
		const rows = screen.getAllByRole('button', { name: /Diese Kombination w/ })
		// 21-08 out at 20 plus 24-08 back at 45 is 65, and it is the cheapest trip
		// anyone can actually take.
		expect(rows[0].textContent).toContain('65,00')
	})

	// The pairing rule itself is proved in return-trip.test.ts; what only this
	// layer can break is that choosing a row changes BOTH days, and hands the
	// traveller back to the step where the trains for them are picked.
	it('sets both days at once and hands the traveller back to pick the trains', async () => {
		await openPairs()
		const dearest = screen.getAllByRole('button', { name: /Diese Kombination w/ }).at(-1) as HTMLElement
		const label = dearest.getAttribute('aria-label')
		await userEvent.click(dearest)

		// Back on the outbound day step, which is the point: the trains chosen
		// for the old days do not run on the new ones.
		expect(forward().textContent).toContain('Verbindungen am')
		expect(screen.getByText(/^Hinfahrt ·/)).toBeTruthy()

		await userEvent.click(forward())
		await userEvent.click(forward())
		await userEvent.click(forward())
		await userEvent.click(forward())
		await userEvent.click(screen.getByText('Andere Reisetage'))
		// Marked as the chosen combination, which compares BOTH days - so this
		// passes only if the one tap moved the outbound and the return.
		const again = screen.getByRole('button', { name: label as string })
		expect(again.getAttribute('aria-pressed')).toBe('true')
	})

	it('says nothing at all for a one-way search', async () => {
		await renderFlow([flowLeg()])
		await userEvent.click(forward())
		await userEvent.click(forward())
		expect(screen.queryByRole('button', { name: /Diese Kombination w/ })).toBeNull()
	})

	/**
	 * The whole reason this panel is allowed to exist.
	 *
	 * Both directions were already scanned; the pairings are arithmetic over cells
	 * in memory. A single request here would make a comparison the traveller did
	 * not ask for cost them part of a budget that is measured in days.
	 */
	it('adds no request beyond the automatic summary checks', async () => {
		const client = api()
		// A D-Ticket holder, so each leg has an automatic check to finish first.
		const holder: FareOptions = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true }],
		}
		render(
			<Flow legs={roundTrip()} filters={noFilters()} client={client} options={holder} />,
		)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		await userEvent.click(forward())
		await userEvent.click(forward())
		await userEvent.click(forward())
		await userEvent.click(forward())
		// Every leg's check has settled once no verdict is singular "wird
		// gepr\u00fcft" or plural "werden verglichen". Waiting for merely two
		// finished rows raced the slower provider comparison on CI.
		await waitFor(() => {
			const verdicts = [...document.querySelectorAll('.check-verdict')]
			expect(verdicts.length).toBeGreaterThanOrEqual(2)
			expect(verdicts.some(verdict => /wird gepr\u00fcft|werden verglichen/.test(
				verdict.textContent ?? '',
			))).toBe(false)
		})
		const before = {
			best: (client.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.length,
			journeys: (client.journeysAt as ReturnType<typeof vi.fn>).mock.calls.length,
			ladder: (client.fareLadder as ReturnType<typeof vi.fn>).mock.calls.length,
		}
		await userEvent.click(screen.getByText('Andere Reisetage'))

		expect(screen.getAllByRole('button', { name: /Diese Kombination w/ }).length).toBeGreaterThan(0)
		expect(client.bestPriceForDay).toHaveBeenCalledTimes(before.best)
		expect(client.journeysAt).toHaveBeenCalledTimes(before.journeys)
		expect(client.fareLadder).toHaveBeenCalledTimes(before.ladder)
	})
})

/**
 * A traveller who named a second station, and then took it.
 *
 * The flow is where the choice becomes the trip: the picker tags the connection
 * with the two stations it was priced between, and the summary has to book THAT
 * pair. Reading the station off the search instead would send the traveller to
 * bahn.de for somewhere they are not going.
 */
describe('a connection to the second station', () => {
	const LUENEBURG = station('L\u00fcneburg')

	it('carries its own station into the summary', async () => {
		const user = userEvent.setup()
		const cheaper = connection({ price: 28, refreshToken: 'alt' })
		const client: DbApi = {
			locations: vi.fn(),
			bestPriceForDay: vi.fn(async (_from: string, _to: string, isoDay: string) => ({
				isoDay, messages: [], lastBookableDay: null, intervals: [interval([cheaper])],
			})),
			journeysAt: vi.fn(async () => []),
			fareLadder: vi.fn(async () => []),
			journeyFromShare: vi.fn(),
		}
		const legs = [flowLeg({
			alternative: { origin: station('Koeln Hbf'), destination: LUENEBURG },
		})]

		await renderFlow(legs, noFilters(), client)
		await user.click(forward()) // Tag -> Zug

		const row = (await screen.findByText('Zweites Ziel')).closest('li') as HTMLElement
		await user.click(within(row).getByRole('button', { name: 'W\u00e4hlen' }))
		await user.click(forward()) // Zug -> \u00dcbersicht

		// The summary names the station the CONNECTION was priced for.
		await waitFor(() => expect(screen.getAllByText(/L\u00fcneburg/).length).toBeGreaterThan(0))
		expect(screen.getAllByText('28,00 \u20ac').length).toBeGreaterThan(0)
	})

	/** Without a second station nothing changes, and nothing is asked for. */
	it('leaves an ordinary search untouched', async () => {
		const user = userEvent.setup()
		await renderFlow([flowLeg()])
		await user.click(forward())
		expect(screen.queryByText(/^Nach /)).toBeNull()
	})
})

/**
 * A named travel day: one request, one day, and no day grid.
 *
 * A fixed Termin never compares days - that is what "Ich bin flexibel" is for.
 * Its first and only decision in the flow is the train.
 */
describe('a fixed travel day', () => {
	const namedLeg = (over: Partial<FlowLeg> = {}): FlowLeg =>
		flowLeg({ namedDay: '2026-08-20', ...over })

	it('opens on the trains without rendering a day step', async () => {
		render(<Flow legs={[namedLeg()]} filters={noFilters()} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		expect(screen.queryByText(/Spanne|Alle Tage/)).toBeNull()
		expect(screen.getByRole('button', { name: 'Datum \u00e4ndern' })).toBeTruthy()
		expect(screen.getAllByText('40,00 \u20ac').length).toBeGreaterThan(0)
		expect(forward().textContent).toContain('Weiter zur \u00dcbersicht')
	})

	it('explains an unpriced day and returns to the search', async () => {
		const user = userEvent.setup()
		const onEditSearch = vi.fn()
		render(<Flow
			legs={[namedLeg({
				cells: [{ isoDay: '2026-08-20', past: false, price: null }],
				messages: ['Es ist keine Preisauskunft m\u00f6glich'],
			})]}
			filters={noFilters()}
			onEditSearch={onEditSearch}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		expect(screen.getByRole('heading', { name: 'Keine Preise f\u00fcr diesen Reisetag' })).toBeTruthy()
		expect(screen.getByText('Es ist keine Preisauskunft m\u00f6glich')).toBeTruthy()
		expect(screen.queryByText(/W\u00e4hle zuerst einen Tag mit Preis/)).toBeNull()
		expect(screen.queryByRole('button', { name: /Weiter zur \u00dcbersicht/ })).toBeNull()

		await user.click(screen.getByRole('button', { name: 'Suche \u00e4ndern' }))
		expect(onEditSearch).toHaveBeenCalledTimes(1)
	})

	it('keeps the chosen train of a cached day when the legs are rebuilt', async () => {
		// Pixel 7a, 2026-09-18: a day searched again inside the cache window is a
		// day summary without connection payloads; the picker loads the trains
		// itself. Any later rebuild of `legs` - the watch reload on every app
		// resume, a new price alert - revalidated the chosen train against that
		// empty cell and deleted it, and Buchen read "Keine einzelne Verbindung".
		const cached = (): FlowLeg[] => [namedLeg({
			cells: [{
				isoDay: '2026-08-20', past: false, price: 40, fromCache: true,
				intervals: [{ ...interval([connection()]), connections: [] }],
			}],
		})]
		const client = {
			...api(),
			bestPriceForDay: vi.fn(async () => ({ intervals: [interval([connection()])] })),
		} as unknown as DbApi
		const user = userEvent.setup()
		const { rerender } = render(<Flow legs={cached()} filters={noFilters()} client={client} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		await waitFor(() => expect(client.bestPriceForDay).toHaveBeenCalled())
		await waitFor(() => expect(screen.getAllByText('40,00 €').length).toBeGreaterThan(0))

		await user.click(forward())
		await waitFor(() => expect(document.querySelector('.trip-summary')).toBeTruthy())
		expect(screen.queryByText(/Keine einzelne Verbindung/)).toBeNull()

		// Same data, new objects: exactly what a resume hands the flow.
		rerender(<Flow legs={cached()} filters={noFilters()} client={client} />)
		await act(async () => { await Promise.resolve() })
		expect(screen.queryByText(/Keine einzelne Verbindung/)).toBeNull()
	})

	it('offers to watch an unpriced day that still lies ahead, where checks run (7a)', async () => {
		const user = userEvent.setup()
		const onWatchDay = vi.fn()
		// Far enough ahead that the test needs no fake clock.
		render(<Flow
			legs={[namedLeg({
				namedDay: '2099-01-05',
				cells: [{ isoDay: '2099-01-05', past: false, price: null }],
			})]}
			filters={noFilters()}
			native
			onWatchDay={onWatchDay}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		// The way back stays the primary; watching is the quiet second way out.
		expect(screen.getByRole('button', { name: 'Suche \u00e4ndern' }).className).toContain('is-primary')
		const watch = screen.getByRole('button', { name: 'Diesen Tag beobachten' })
		expect(watch.className).not.toContain('is-primary')
		// No promise about when a check runs.
		expect(screen.getByText('Bahnsparer meldet den ersten Preis, den eine Pr\u00fcfung findet.')).toBeTruthy()

		await user.click(watch)
		expect(onWatchDay).toHaveBeenCalledWith('outbound', '2099-01-05')
	})

	it('offers no watch for a past day or where nothing checks in the background (7a)', async () => {
		const unpriced = (isoDay: string): FlowLeg => namedLeg({
			namedDay: isoDay,
			cells: [{ isoDay, past: false, price: null }],
		})
		const { unmount } = render(<Flow legs={[unpriced('2026-08-20')]} filters={noFilters()} native />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		expect(screen.queryByRole('button', { name: 'Diesen Tag beobachten' })).toBeNull()
		unmount()

		// A desktop or browser build has no background checks to promise.
		render(<Flow legs={[unpriced('2099-01-05')]} filters={noFilters()} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		expect(screen.queryByRole('button', { name: 'Diesen Tag beobachten' })).toBeNull()
	})

	it('walks a round trip from train to train without a day stop', async () => {
		const user = userEvent.setup()
		render(<Flow
			legs={[
				namedLeg(),
				namedLeg({
					key: 'inbound',
					origin: station('Hamburg Hbf'),
					destination: station('Koeln Hbf'),
					namedDay: '2026-08-27',
					cells: [
						cell('2026-08-27', [connection({
							departure: '2026-08-27T06:00:00Z', arrival: '2026-08-27T10:00:00Z', price: 30,
						})]),
					],
				}),
			]}
			filters={noFilters()}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		await user.click(forward()) // Zug -> Zug, Rückfahrt
		expect(screen.getAllByText(/Rückfahrt/).length).toBeGreaterThan(0)
		expect(screen.getAllByText('30,00 €').length).toBeGreaterThan(0)
	})
})

/**
 * The Tag step as the 2026-09 design (9b) draws it: a header line names the
 * route and the query once, the calendar comes first, one line under it
 * carries the days that tie for cheapest and the span, and the watch offer is
 * a link under the primary action rather than a dashed button before it.
 */
describe('the Tag step', () => {
	const priced = (isoDay: string, price: number): CalendarCell => ({
		isoDay,
		past: false,
		price,
		intervals: [interval([connection({
			price,
			departure: `${isoDay}T06:00:00Z`,
			arrival: `${isoDay}T10:00:00Z`,
		})])],
	})
	// Mi 19 to Di 25 August 2026, four days tied at the lowest fare.
	const week9b = (): CalendarCell[] => [
		priced('2026-08-19', 70.99), priced('2026-08-20', 70.99), priced('2026-08-21', 89.99),
		priced('2026-08-22', 99.99), priced('2026-08-23', 70.99), priced('2026-08-24', 79.99),
		priced('2026-08-25', 70.99),
	]

	it('names the route and the query once, above the calendar', async () => {
		const { container } = await renderFlow([flowLeg({ cells: week9b() })])
		const heading = screen.getByRole('heading', { name: /Koeln Hbf.*Hamburg Hbf/ })
		// One line for the question, the party as its own mark (Entwurf T3).
		expect(screen.getByText(/^19\.–25\. Aug\.$/)).toBeTruthy()
		expect(screen.getByText('1 Erwachsener · 2. Klasse', { selector: '.search-summary-party' })).toBeTruthy()
		expect(screen.queryByText(/1\. Klasse im Vergleich/, { selector: '.search-summary' })).toBeNull()
		expect(screen.queryByText(/Tippe den Tag/)).toBeNull()
		const grid = container.querySelector('.fare-grid') as Element
		expect(heading.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})

	it('names the direction of a round trip in the header', async () => {
		await renderFlow([
			flowLeg({ cells: week9b() }),
			flowLeg({
				key: 'inbound',
				origin: station('Hamburg Hbf'),
				destination: station('Koeln Hbf'),
				cells: [priced('2026-08-26', 50), priced('2026-08-27', 60)],
			}),
		])
		expect(screen.getByText(/^Hinfahrt · 19\.–25\. Aug\./)).toBeTruthy()
	})

	it('lists the days that tie for the lowest fare and the span under the grid', async () => {
		const { container } = await renderFlow([flowLeg({ cells: week9b() })])
		expect(screen.getByText('Günstigste Tage')).toBeTruthy()
		expect(screen.getByText('Mi, Do, So, Di')).toBeTruthy()
		expect(screen.getByText('Spanne')).toBeTruthy()
		expect(screen.getByText('70,99–99,99 €')).toBeTruthy()
		expect(screen.queryByText('Typischer Preis')).toBeNull()
		// The calendar is the answer and comes first; the figures read from it.
		const grid = container.querySelector('.fare-grid') as Element
		expect(grid.compareDocumentPosition(screen.getByText('Spanne')) & Node.DOCUMENT_POSITION_FOLLOWING)
			.toBeTruthy()
	})

	it('names a single cheapest day with its date', async () => {
		await renderFlow([flowLeg({ cells: [priced('2026-08-19', 70.99), priced('2026-08-20', 89.99)] })])
		expect(screen.getByText('Günstigster Tag')).toBeTruthy()
		expect(screen.getByText('Mi, 19. Aug.')).toBeTruthy()
	})

	it('puts the range watch under the primary action', async () => {
		render(<Flow
			legs={[flowLeg({ cells: week9b() })]}
			filters={noFilters()}
			watchOffer={<button type="button" className="book is-quiet">Preis für diesen Zeitraum beobachten</button>}
		/>)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		const watch = screen.getByRole('button', { name: 'Preis für diesen Zeitraum beobachten' })
		// In the calendar card, under the figures - not after the forward bar
		// (Entwurf T3, 2026-09-08).
		expect(watch.closest('.day-card')).not.toBeNull()
		expect(watch.compareDocumentPosition(forward()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})
})

describe('the calendar action area', () => {
	it('adds no Deutschlandticket footnote below the grid', async () => {
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		render(<Flow legs={[flowLeg()]} filters={noFilters()} options={options} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		expect(screen.queryByText(/ohne Deutschlandticket/)).toBeNull()
	})

	it('stays quiet when nobody holds one', async () => {
		await renderFlow([flowLeg()])
		expect(screen.queryByText(/ohne Deutschlandticket/)).toBeNull()
	})
})

/**
 * Choosing the first-class comparison, all the way through the flow.
 *
 * This layer had no coverage of the comparison at all - `compareFirstClass` was
 * hardcoded off - which is how the tap could stop working end to end while every
 * picker test kept passing. The picker's own tests feed the choice back through
 * a spy that never returns it as `selected`; only the flow closes that loop, and
 * the loop is where the bug lived: measured in the browser 2026-08-23 on
 * Koeln Hbf -> Muenchen Hbf, choosing the 49,99 EUR first-class row left the
 * 39,99 EUR second-class row of the same train marked "Gewaehlt", listed the
 * train a third time tagged "2. Klasse", and opened an overview reading
 * "2. Klasse" - three signals all saying the tap had done nothing.
 */
describe('choosing the first-class comparison', () => {
	/** One physical train, priced in both classes - DB's ordinary case. */
	const SAME = { departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z' }
	const secondClassSame = connection({ ...SAME, price: 39.99, refreshToken: 'same-2' })
	const firstClassSame = connection({
		...SAME,
		price: 49.99,
		refreshToken: 'same-1',
		occupancy: { first: 1, second: 3 },
	})
	const otherSecondClass = connection({
		departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T13:00:00Z',
		price: 53.99, refreshToken: 'other-2', occupancy: { first: 3, second: 1 },
	})

	const comparisonApi = (): DbApi => ({
		locations: vi.fn(),
		bestPriceForDay: vi.fn(async (_from, _to, isoDay, fareOptions) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval(fareOptions?.firstClass
				? [firstClassSame]
				: [secondClassSame, otherSecondClass])],
		})),
		journeysAt: vi.fn(async () => []),
		fareLadder: vi.fn(async () => [{
			name: 'Super Sparpreis', firstClass: true, price: 49.99, conditions: ['Zugbindung'],
			partial: false, requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
		}]),
		journeyFromShare: vi.fn(),
	})

	const openZug = async (
		user: ReturnType<typeof userEvent.setup>,
		filters: FareFilters = noFilters(),
	) => {
		await renderFlow(
			[flowLeg({ cells: week([secondClassSame, otherSecondClass]) })],
			filters,
			comparisonApi(),
			true,
		)
		await user.click(forward()) // Tag -> Zug
		await screen.findByText('Gleicher Zug \u00b7 1. Klasse')
	}

	const comparisonRow = () => document.querySelector('li.is-first-class-comparison') as HTMLElement

	it('marks exactly the row that was tapped', async () => {
		const user = userEvent.setup()
		await openZug(user)

		await user.click(within(comparisonRow()).getByRole('button', { name: 'W\u00e4hlen' }))

		const chosen = screen.getAllByRole('button', { name: 'Gew\u00e4hlt' })
		expect(chosen).toHaveLength(1)
		expect(comparisonRow().contains(chosen[0])).toBe(true)
	})

	it('keeps the choice when only its first-class occupancy passes the filter', async () => {
		const user = userEvent.setup()
		await openZug(user, { ...noFilters(), maxOccupancy: 1 })

		await user.click(within(comparisonRow()).getByRole('button', { name: 'W\u00e4hlen' }))

		const chosen = screen.getAllByRole('button', { name: 'Gew\u00e4hlt' })
		expect(chosen).toHaveLength(1)
		expect(comparisonRow().contains(chosen[0])).toBe(true)
	})

	it('does not list the chosen train a second time', async () => {
		const user = userEvent.setup()
		await openZug(user)

		await user.click(within(comparisonRow()).getByRole('button', { name: 'W\u00e4hlen' }))

		expect(screen.getAllByText('49,99 \u20ac')).toHaveLength(1)
	})

	it('carries the first-class choice into the overview, class and all', async () => {
		const user = userEvent.setup()
		await openZug(user)

		await user.click(within(comparisonRow()).getByRole('button', { name: 'W\u00e4hlen' }))
		await user.click(forward()) // Zug -> Uebersicht

		const booked = document.querySelector('li.connection') as HTMLElement
		expect(within(booked).getByText('49,99 \u20ac')).toBeTruthy()
		expect(within(booked).getByText('1. Klasse')).toBeTruthy()
		expect(within(booked).queryByText('2. Klasse')).toBeNull()
	})

	it('keeps the choice when the traveller walks back to the list', async () => {
		const user = userEvent.setup()
		await openZug(user)

		await user.click(within(comparisonRow()).getByRole('button', { name: 'W\u00e4hlen' }))
		await user.click(forward()) // Zug -> Uebersicht
		expect(screen.queryByRole('button', { name: 'Zur\u00fcck' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Schritt zur\u00fcck' }))

		await screen.findByText('Gleicher Zug \u00b7 1. Klasse')
		await waitFor(() => {
			expect(screen.getAllByRole('button', { name: 'Gew\u00e4hlt' })).toHaveLength(1)
		})
		expect(comparisonRow().contains(
			screen.getByRole('button', { name: 'Gew\u00e4hlt' }),
		)).toBe(true)
	})
})

/*
 * Play review, 1.15.0: "Es gibt keine Moeglichkeit seine Einstellungen
 * gespeichert zu lassen. Wenn man nicht die empfohlene Sortierung will, muss man
 * manuell jedes mal wieder umstellen."
 *
 * The picker is remounted for every opened day, so an order kept inside it was
 * gone before the traveller had compared two days. It now belongs to the caller,
 * exactly as the filters do.
 */
describe('the order the connection list opens in', () => {
	it('survives opening another day', async () => {
		const user = userEvent.setup()
		await renderFlow([flowLeg()])
		await user.click(forward())

		await user.click(screen.getByRole('button', { name: /Sortiert nach/ }))
		await user.click(screen.getByRole('radio', { name: /^Günstig/ }))
		expect(screen.getByRole('button', { name: /Sortiert nach Günstig/ })).toBeTruthy()

		await user.click(screen.getByRole('button', { name: 'Schritt zurück' }))
		await user.click(forward())

		expect(screen.getByRole('button', { name: /Sortiert nach Günstig/ })).toBeTruthy()
	})
})

describe('the Tag step filter row', () => {
	it('filters from the loaded days: no quality fields, no request, a chip that removes itself', async () => {
		const user = userEvent.setup()
		const client = api()
		const onFilters = vi.fn()
		await renderFlow([flowLeg()], { ...noFilters(), maxExtraDurationMinutes: 60 }, client, false, onFilters)
		expect(screen.getByRole('button', { name: 'Filter (1)' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		const sheet = screen.getByRole('dialog', { name: 'Filter' })
		expect(within(sheet).queryByText(/Zuverl\u00e4ssigkeit mind|P\u00fcnktlichkeit je Zug/)).toBeNull()
		await user.selectOptions(within(sheet).getByRole('combobox', { name: /zus\u00e4tzliche Fahrzeit/ }), '30')
		await user.click(within(sheet).getByRole('button', { name: 'Anwenden' }))
		expect(onFilters).toHaveBeenCalledExactlyOnceWith({ ...noFilters(), maxExtraDurationMinutes: 30 })
		await user.click(screen.getByRole('button', { name: 'Umweg bis 1 h entfernen' }))
		expect(onFilters).toHaveBeenLastCalledWith(noFilters())
		for (const method of Object.values(client)) {
			expect(method).not.toHaveBeenCalled()
		}
	})

	it('revalidates pickedDay when filters make the selected day unavailable, while preserving cached and fareUnavailable days', async () => {
		const user = userEvent.setup()
		const early = connection({
			departure: '2026-08-20T07:00:00+02:00', arrival: '2026-08-20T10:00:00+02:00', price: 30,
		})
		const late = connection({
			departure: '2026-08-21T16:00:00+02:00', arrival: '2026-08-21T19:00:00+02:00', price: 25,
		})
		const initialCells: CalendarCell[] = [
			cell('2026-08-20', [early]),
			cell('2026-08-21', [late]),
			...['22', '23', '24', '25', '26'].map(day => ({ isoDay: `2026-08-${day}`, past: false, price: null })),
		]
		const { rerender } = await renderFlow([flowLeg({ cells: initialCells })])

		// Pick 2026-08-21 explicitly.
		const grid = document.querySelector('table.fare-grid') as HTMLElement
		await user.click(within(grid).getByRole('button', { name: /21\.\s*Aug/ }))
		expect(forward().textContent).toContain('21. Aug.')

		// Filter out 2026-08-21 (afternoon train) while 2026-08-20 still has a fare.
		const onlyFirstLeft: CalendarCell[] = [
			cell('2026-08-20', [early]),
			{ ...cell('2026-08-21', [late]), price: null },
			...initialCells.slice(2),
		]
		await act(async () => {
			rerender(<Flow legs={[flowLeg({ cells: onlyFirstLeft })]} filters={{ ...noFilters(), departureBeforeMinutes: 12 * 60 }} />)
		})
		expect(forward().textContent).toContain('20. Aug.')
		expect(forward().disabled).toBe(false)

		// Filter out ALL days -> forward button disables and prompts for a day.
		const noneLeft: CalendarCell[] = initialCells.map(item => ({ ...item, price: null }))
		await act(async () => {
			rerender(<Flow legs={[flowLeg({ cells: noneLeft })]} filters={{ ...noFilters(), departureBeforeMinutes: 5 * 60 }} />)
		})
		expect(forward().disabled).toBe(true)
		expect(forward().textContent).toBe('W\u00e4hle einen Reisetag')

		// Cached and fareUnavailable days remain selectable without a numeric price.
		const preserved: CalendarCell[] = [
			{ isoDay: '2026-08-20', past: false, price: null, fromCache: true },
			{ isoDay: '2026-08-21', past: false, price: null, fareUnavailable: true },
			...initialCells.slice(2),
		]
		await act(async () => {
			rerender(<Flow legs={[flowLeg({ cells: preserved })]} filters={noFilters()} />)
		})
		await user.click(within(document.querySelector('table.fare-grid') as HTMLElement).getByRole('button', { name: /21\.\s*Aug/ }))
		expect(forward().disabled).toBe(false)
		expect(forward().textContent).toContain('21. Aug.')
	})

	it('invalidates a chosen 3rd-party provider trip when active filters exclude its departure or duration', async () => {
		const user = userEvent.setup()
		const earlyProviderTrip: OperatorTrip = {
			id: 'flix-early', providerId: 'flixtrain', operator: 'FlixTrain',
			departure: '2026-08-20T06:00:00+02:00', arrival: '2026-08-20T11:00:00+02:00',
			departureStation: 'Koeln Hbf', arrivalStation: 'Hamburg Hbf',
			departureStopId: 'a', arrivalStopId: 'b',
			durationMs: 5 * 3600_000, price: 11, changes: 0,
			booking: { href: 'https://www.flixtrain.de/', precision: 'fare' },
		}
		const provider: OperatorProvider = {
			id: 'flixtrain', name: 'FlixTrain',
			serves: () => ({ providerId: 'flixtrain', from: { id: 'a', name: 'A' }, to: { id: 'b', name: 'B' } }),
			blocks: () => null,
			day: async () => [earlyProviderTrip],
			bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
		}
		const afternoonDb = connection({
			departure: '2026-08-20T14:00:00+02:00', arrival: '2026-08-20T17:00:00+02:00',
			durationMs: 3 * 3600_000, price: 42,
		})
		const legs = [flowLeg({ cells: week([afternoonDb]) })]
		const { rerender } = render(<Flow legs={legs} filters={noFilters()} operators={[provider]} />)
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
		await user.click(forward())

		const flix = await screen.findByText('FlixTrain')
		await user.click(flix.closest('li')?.querySelector('button') as HTMLElement)
		await user.click(forward())
		const booked = () => screen.getByRole('region', { name: 'Deine Fahrt' })
		expect(within(booked()).getAllByText('11,00 \u20ac').length).toBeGreaterThan(0)

		// Apply a departureAfter filter that excludes the 06:00 FlixTrain trip.
		await act(async () => {
			rerender(
				<Flow
					legs={legs}
					filters={{ ...noFilters(), departureAfterMinutes: 10 * 60 }}
					operators={[provider]}
				/>,
			)
		})
		expect(within(booked()).queryAllByText('11,00 \u20ac')).toHaveLength(0)
		expect(within(booked()).getAllByText('42,00 \u20ac').length).toBeGreaterThan(0)
	})
})
