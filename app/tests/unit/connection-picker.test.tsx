import { describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConnectionPicker } from '../../src/components/ConnectionPicker.js'
import { cachedFareLadder } from '../../src/lib/first-class-fares.js'
import { loadDelayTable } from '../../src/lib/delay-table.js'
import { loadScoreModel } from '../../src/lib/score.js'
import type { DbApi } from '../../src/lib/db-api.js'
import {
	defaultFareOptions, noFilters,
	type CalendarCell, type Connection, type FareFilters, type FareInterval, type FareOptions,
	type Leg, type Station,
} from '../../src/lib/types.js'
import type { OperatorProvider, OperatorTrip } from '../../src/lib/operators.js'
import type { ExistingTicket } from '../../src/lib/journeys.js'
import {
	makeConnection, makeDbApi, makeLeg, makeOperatorProvider, makeOperatorTrip,
} from '../support/factories.js'

/**
 * A complete Leg with every field defaulted, so a field added to the type does
 * not break every fixture that only cares about two of them.
 */
const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	// German station ids by default: DB names every stop it returns, and a
	// Deutschlandticket is only confirmed for a journey that stays in Germany.
	from: 'A', to: 'B', fromExtId: '8000001', toExtId: '8000002',
	departure: '', arrival: '',
	...over,
})

const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })

const connection = (over: Partial<Connection> = {}): Connection => makeConnection({
	legs: [leg({
		from: 'A', to: 'B', departure: '2026-08-20T06:00:00Z',
		arrival: '2026-08-20T10:00:00Z', fromPlatform: '4', toPlatform: '9', direction: 'B',
	})],
	...over,
})

const interval = (connections: Connection[]): FareInterval =>
	({ from: '2026-08-20T00:00:00', to: '2026-08-20T07:00:00', price: 40, isBest: true, partial: false, connections })

const cell = (over: Partial<CalendarCell> = {}): CalendarCell =>
	({ isoDay: '2026-08-20', past: false, price: 40, intervals: [interval([connection()])], ...over })

const api = (over: Partial<DbApi> = {}): DbApi => ({
	...makeDbApi({
		bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(async () => ({
			isoDay: '2026-08-20', messages: [], lastBookableDay: null, intervals: [interval([connection()])],
		})),
		journeysAt: vi.fn<DbApi['journeysAt']>(async () => []),
		fareLadder: vi.fn<DbApi['fareLadder']>(async () => []),
	}),
	...over,
})

const pickerElement = (
	client: DbApi,
	over: Partial<CalendarCell> = {},
	props: {
		compareFirstClass?: boolean
		alternative?: { origin: Station, destination: Station }
		watched?: boolean
		offerWatch?: boolean
		notBefore?: string
		selected?: Connection | null
		onWatchDay?: (isoDay: string) => void
		onSelect?: (connection: Connection | null) => void
		options?: FareOptions
		filters?: FareFilters
		onFilters?: (next: FareFilters) => void
		onEditDay?: () => void
		operators?: OperatorProvider[]
		selectedTrip?: OperatorTrip | null
		onSelectTrip?: (trip: OperatorTrip | null) => void
		existingTicket?: ExistingTicket
		strict?: boolean
	} = {},
) => (
		<ConnectionPicker
			cell={cell(over)}
			api={client}
			operators={props.operators ?? []}
			origin={station('Koeln Hbf')}
			destination={station('Hamburg Hbf')}
			filters={props.filters ?? noFilters()}
			{...(props.onFilters ? { onFilters: props.onFilters } : {})}
			{...(props.onEditDay ? { onEditDay: props.onEditDay } : {})}
			options={props.options ?? defaultFareOptions()}
			compareFirstClass={props.compareFirstClass ?? false}
			{...(props.alternative ? { alternative: props.alternative } : {})}
			ownsDeutschlandTicket={false}
			selected={props.selected ?? null}
			selectedTrip={props.selectedTrip ?? null}
			watched={props.watched ?? false}
			offerWatch={props.offerWatch ?? true}
			{...(props.notBefore ? { notBefore: props.notBefore } : {})}
			onSelect={props.onSelect ?? vi.fn()}
			onSelectTrip={props.onSelectTrip ?? vi.fn()}
			onWatchDay={props.onWatchDay ?? vi.fn()}
			{...(props.existingTicket ? { existingTicket: props.existingTicket } : {})}
		/>
	)

const renderPicker = async (
	client: DbApi,
	over: Partial<CalendarCell> = {},
	props: Parameters<typeof pickerElement>[2] = {},
) => {
	const picker = pickerElement(client, over, props)
	const rendered = render(props.strict ? <StrictMode>{picker}</StrictMode> : picker)
	// Awaits the real chunk rather than flushing one microtask round and hoping.
	// `act(async () => {})` passed locally because a previous test file had
	// already warmed the module cache; on a cold CI worker the dynamic import
	// needed more rounds than one and every punctuality assertion failed.
	await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
	return rendered
}

// Only the data files are replaced; delay-table.ts and score.ts run for real,
// so the key building - category not product group, EVA without leading zeros -
// and the score arithmetic are exercised rather than stubbed.
vi.mock('../../src/data/delays.json', () => ({
	default: {
		von: '2026-01', bis: '2026-07',
		quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
		lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
			'ausfall', 'beobachtungen'],
		// 51% punctual on arrival, p90 24 min; 55% on departure; 5% cancelled, 209 stops.
		zuege: { '8000261': { ICE1: '1f.o.9.1j.5.5t' } },
		basis: { '8000261': { ICE: '1a.s.b.1e.4.a9' } },
		// 47% punctual on arrival, p90 30 min, median 9 min; 45% punctual
		// on departure, 6% cancelled, 24,800 observed arrivals. The intentionally
		// large regional sample guards the user-facing count against looking like
		// the number of stops in this journey.
		nahverkehr: { '8000261': '1b.u.9.19.6.j4w' },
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

/** Open the sort menu and pick one order; the sheet closes by itself. */
const chooseSort = async (user: ReturnType<typeof userEvent.setup>, label: string): Promise<void> => {
	await user.click(screen.getByRole('button', { name: /Sortiert nach/ }))
	const options = within(screen.getByRole('dialog', { name: 'Sortieren' })).getAllByRole('radio')
	const option = options.find(candidate => candidate.querySelector('strong')?.textContent === label)
	if (!option) throw new Error(`Sort option not found: ${label}`)
	await user.click(option)
}

describe('existing-ticket mode', () => {
	it('keeps unpriced trains selectable and removes fare decisions from the list', async () => {
		const unpriced = connection({ price: null, pricePending: true, refreshToken: 'deferred' })
		const later = connection({
			price: 99.9,
			refreshToken: 'priced',
			departure: '2026-08-20T07:00:00Z',
			arrival: '2026-08-20T11:10:00Z',
			durationMs: 4 * 3600_000 + 10 * 60_000,
		})
		const fareLadder = vi.fn(async () => [])
		const onSelect = vi.fn()

		await renderPicker(api({ fareLadder }), {
			intervals: [interval([unpriced, later])],
		}, {
			existingTicket: {
				kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true,
			},
			onSelect,
			offerWatch: false,
		})

		expect(screen.queryByRole('button', { name: /Sortiert nach/ })).toBeNull()
		expect(screen.queryByText('40,00 \u20ac')).toBeNull()
		expect(screen.getAllByText('Ticket gilt')).toHaveLength(2)
		expect(screen.queryByText('G\u00fcnstigste')).toBeNull()
		expect(screen.queryByText(/Alle Verbindungen.*bahn\.de/)).toBeNull()
		const choose = screen.getAllByRole('button', { name: 'W\u00e4hlen' })[0]
		expect((choose as HTMLButtonElement).disabled).toBe(false)
		await userEvent.click(choose)
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ pricePending: true }))
		expect(fareLadder).not.toHaveBeenCalled()
	})
})

describe('optional first-class comparison', () => {
	/** A full first-class ticket, as recon reports one. */
	const fullFirstClassLadder = (price: number) => vi.fn<DbApi['fareLadder']>(async () => [{
		name: 'Super Sparpreis', firstClass: true, price, conditions: ['Zugbindung'],
		partial: false, requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
	}])

	it('names an empty comparison in the caption, not above the trains (Entwurf 2a)', async () => {
		const client = api({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
				isoDay, messages: [], lastBookableDay: null, intervals: [],
			})),
		})
		await renderPicker(client, {}, { compareFirstClass: true })
		await waitFor(() => expect(document.body.textContent).toContain('1. Klasse: keine passende'))
		expect(screen.getByText('40,00 €')).toBeTruthy()
		expect(document.body.textContent).not.toContain('Keine vollständige 1.-Klasse-Verbindung')
	})

	it('keeps the known connections visible while the comparison is loading', async () => {
		const pending = new Promise<Awaited<ReturnType<DbApi['bestPriceForDay']>>>(() => {})
		const client = api({ bestPriceForDay: vi.fn(() => pending) })

		await renderPicker(client, {}, { compareFirstClass: true })

		expect(screen.getByText('40,00 \u20ac')).toBeTruthy()
		const status = screen.getByRole('status')
		expect(status.textContent).toContain('Weitere Verbindungen werden erg\u00e4nzt')
		expect(status.textContent).toContain('1. Klasse')
	})

	it('shows the cheapest complete first-class connection and its surcharge', async () => {
		const partial = connection({ price: 35, hasPartialPrice: true, refreshToken: 'first-partial' })
		const complete = connection({
			departure: '2026-08-20T08:00:00Z',
			arrival: '2026-08-20T11:30:00Z',
			price: 48,
			refreshToken: 'first-complete',
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay, _options) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval([partial, complete])],
		}))
		const fareLadder = fullFirstClassLadder(48)

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		expect(await screen.findByText('G\u00fcnstigste 1.-Klasse-Verbindung')).toBeTruthy()
		// Another train, and nothing chosen in the list: it opens the list and is
		// compared against the day's cheapest second-class fare.
		const firstRow = document.querySelector('ul.connections > li') as HTMLElement
		expect(within(firstRow).queryByText('G\u00fcnstigste 1.-Klasse-Verbindung')).toBeTruthy()
		expect(screen.getByText('48,00 \u20ac')).toBeTruthy()
		expect(await screen.findByText(
			/8,00 \u20ac mehr als die g\u00fcnstigste Verbindung in der 2\. Klasse/,
		)).toBeTruthy()
		// The search carries no switch of its own any more, so the row says where
		// the comparison is turned off - and that choosing it is not a new search.
		expect(screen.getByText(/Die Auswahl gilt nur f\u00fcr diese Verbindung/)).toBeTruthy()
		expect(screen.getByText(/Den Vergleich \u00e4nderst du im Profil/)).toBeTruthy()
		expect(screen.queryByText('35,00 \u20ac')).toBeNull()
		expect(bestPriceForDay.mock.calls[0]?.[3]).toMatchObject({ firstClass: true })
		// The ladder that proves it is a ticket rather than an upgrade is asked
		// for in FIRST class, not in the class the search used.
		expect(fareLadder.mock.calls[0]?.[2]).toMatchObject({ firstClass: true })
		const firstClassRow = screen.getByText('G\u00fcnstigste 1.-Klasse-Verbindung').closest('li') as HTMLElement
		const facts = within(firstClassRow).getByRole('group', { name: 'Verbindungswerte' })
		expect(facts.textContent).toMatch(/zuverl\u00e4ssig|nicht bewertbar/)
		expect(facts.textContent).toContain('Auslastung')
		// A row in the other class says so; the ordinary rows leave it to the head.
		expect(within(firstClassRow).getByText('1. Klasse', { selector: '.travel-class-tag' })).toBeTruthy()
		await userEvent.click(within(firstClassRow).getByRole('button', { name: 'Details anzeigen' }))
		expect(within(firstClassRow).getByRole('heading', { name: 'Reiseverlauf' })).toBeTruthy()
	})

	/**
	 * Choosing it takes THIS connection, and spends no further request.
	 *
	 * It used to re-run the whole search in first class - a second calendar of
	 * 14 requests one way - to answer a question already answered for the day on
	 * screen, throwing away the second-class prices being compared against.
	 */
	it('picks the first-class connection instead of re-running the search', async () => {
		const secondClass = connection()
		const firstClass = connection({ price: 48, refreshToken: 'first-complete' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		const onSelect = vi.fn()

		await renderPicker(
			api({ bestPriceForDay, fareLadder: fullFirstClassLadder(48) }),
			{ intervals: [interval([secondClass])] },
			{ compareFirstClass: true, onSelect, selected: secondClass },
		)

		expect(await screen.findByText('Gleicher Zug \u00b7 1. Klasse')).toBeTruthy()
		const requestsBefore = bestPriceForDay.mock.calls.length
		// Feed the existing second-class choice back like App does, so no pending
		// auto-selection can race the click in a busy full-suite worker.
		const selectionsBefore = onSelect.mock.calls.length
		const comparison = screen.getByText('Gleicher Zug \u00b7 1. Klasse')
			.closest('li') as HTMLElement
		await userEvent.click(within(comparison).getByRole('button', { name: 'W\u00e4hlen' }))

		expect(onSelect.mock.calls.length).toBe(selectionsBefore + 1)
		expect(onSelect.mock.calls[selectionsBefore][0])
			.toMatchObject({ price: 48, refreshToken: 'first-complete', firstClass: true })
		expect(bestPriceForDay.mock.calls.length).toBe(requestsBefore)
	})

	/**
	 * A regional first-class fare can be an UPGRADE, and DB says so only in the
	 * fare ladder. Measured 2026-08-18: Bochum Hbf -> Muenster(Westf)Hbf priced
	 * 12.90 EUR in first class against 17.99 EUR in second, and the fare behind
	 * it was `NRWupgrade1.KlasseFahrt`, valid only with a second-class ticket.
	 */
	it('says when the first-class fare is only a supplement, and makes no comparison', async () => {
		const firstClass = connection({ price: 12.9, refreshToken: 'first-upgrade' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		const fareLadder = vi.fn(async () => [{
			name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9,
			conditions: ['G\u00fcltig nur mit einem Fahrausweis der 2. Klasse'],
			partial: false, requiresSecondClassTicket: true, bahncardSaving: null, isBahnCardOffer: false,
		}])

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		expect(await screen.findByText('Nur Aufpreis')).toBeTruthy()
		expect(await screen.findByText(
			/Ein Ticket der 2\. Klasse ist zus\u00e4tzlich n\u00f6tig/,
		)).toBeTruthy()
		expect(screen.queryByText(/g\u00fcnstiger als die g\u00fcnstigste Verbindung in der 2\. Klasse/)).toBeNull()
	})

	it('does not allow an unverified first-class comparison to be selected', async () => {
		const firstClass = connection({ price: 12.9, refreshToken: 'unverified-comparison' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		const fareLadder = vi.fn(async () => [])

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		const heading = await screen.findByText('Nicht best\u00e4tigt')
		const row = heading.closest('li') as HTMLElement
		const retry = await within(row).findByRole('button', { name: 'Erneut pr\u00fcfen' })
		expect(retry).toBeTruthy()
		// Settled, not still checking: the retry is live and the note names the
		// unconfirmed total rather than a check in progress.
		expect((retry as HTMLButtonElement).disabled).toBe(false)
		expect(row.classList.contains('is-upgrade-only')).toBe(true)
		expect(within(row).getByText(
			'DB konnte nicht best\u00e4tigen, dass der angezeigte Betrag der Gesamtpreis ist.',
		)).toBeTruthy()
		expect(within(row).queryByText('Wird gepr\u00fcft')).toBeNull()
		expect(within(row).queryByRole('button', { name: 'W\u00e4hlen' })).toBeNull()
	})

	it('adds the exact second-class fare to a supplement when no D-Ticket covers it', async () => {
		const firstClass = connection({ price: 12.9, refreshToken: 'first-upgrade' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		const fareLadder = vi.fn(async (_token, _departure, options) => options.firstClass
			? [{
				name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9,
				conditions: ['G\u00fcltig nur mit einem Fahrausweis der 2. Klasse'],
				partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
				isBahnCardOffer: false, acceptsDeutschlandTicketAsBase: false,
			}]
			: [{
				name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false, acceptsDeutschlandTicketAsBase: false,
			}])

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		expect(await screen.findByText('30,89 \u20ac')).toBeTruthy()
		const totalHeading = screen.getByText('1. Klasse gesamt')
		expect(totalHeading).toBeTruthy()
		expect(totalHeading.closest('li')?.textContent)
			.toContain('17,99 \u20ac Ticket der 2. Klasse + 12,90 \u20ac Aufpreis')
		expect(fareLadder).toHaveBeenCalledTimes(2)
		expect(fareLadder.mock.calls[1]?.[2]).toMatchObject({ firstClass: false })
	})

	it('retries a failed base fare for the optional first-class comparison', async () => {
		const firstClass = connection({ price: 12.9, refreshToken: 'retry-comparison' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		let baseAttempts = 0
		const fareLadder = vi.fn(async (_token, _departure, options) => {
			if (options.firstClass) return [{
				name: 'Upgrade', firstClass: true, price: 12.9, conditions: [], partial: false,
				requiresSecondClassTicket: true, bahncardSaving: null, isBahnCardOffer: false,
			}]
			baseAttempts += 1
			if (baseAttempts === 1) throw new Error('base unavailable')
			return [{
				name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [], partial: false,
				requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
			}]
		})

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		const retry = await screen.findByRole('button', { name: 'Erneut pr\u00fcfen' })
		await userEvent.click(retry)
		expect(await screen.findByText('30,89 \u20ac')).toBeTruthy()
		expect(baseAttempts).toBe(2)
	})

	it('does not apply a late base fare to a new first-class comparison', async () => {
		const firstA = connection({ price: 12.9, refreshToken: 'first-a' })
		const firstB = connection({
			price: 12.9,
			refreshToken: 'first-b',
			departure: '2026-08-21T06:00:00Z',
			arrival: '2026-08-21T10:00:00Z',
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval([isoDay === '2026-08-20' ? firstA : firstB])],
		}))
		const baseOffer = (price: number) => [{
			name: 'Normalpreis', firstClass: false, price, conditions: [], partial: false,
			requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
		}]
		let resolveA = (_offers: ReturnType<typeof baseOffer>): void => {}
		const baseA = new Promise<ReturnType<typeof baseOffer>>(resolve => { resolveA = resolve })
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (options.firstClass) return [{
				name: 'Upgrade', firstClass: true, price: 12.9, conditions: [], partial: false,
				requiresSecondClassTicket: true, bahncardSaving: null, isBahnCardOffer: false,
			}]
			if (token === 'first-a') return baseA
			return baseOffer(20)
		})
		const client = api({ bestPriceForDay, fareLadder })
		const rendered = await renderPicker(client, {}, { compareFirstClass: true })
		await waitFor(() => expect(fareLadder).toHaveBeenCalledWith(
			'first-a', expect.any(String), expect.objectContaining({ firstClass: false }),
		))

		rendered.rerender(pickerElement(client, {
			isoDay: '2026-08-21',
			intervals: [interval([connection({
				departure: '2026-08-21T06:00:00Z', arrival: '2026-08-21T10:00:00Z',
			})])],
		}, { compareFirstClass: true }))

		expect(await screen.findByText('32,90 \u20ac')).toBeTruthy()
		await act(async () => { resolveA(baseOffer(99)) })
		expect(screen.getByText('32,90 \u20ac')).toBeTruthy()
		expect(screen.queryByText('111,90 \u20ac')).toBeNull()
	})

	it('does not duplicate ladder or base requests under StrictMode', async () => {
		const firstClass = connection({ price: 12.9, refreshToken: 'strict-upgrade' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([firstClass])],
		}))
		const fareLadder = vi.fn(async (_token, _departure, options) => options.firstClass
			? [{
				name: 'Upgrade', firstClass: true, price: 12.9, conditions: [], partial: false,
				requiresSecondClassTicket: true, bahncardSaving: null, isBahnCardOffer: false,
			}]
			: [{
				name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [], partial: false,
				requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
			}])

		await renderPicker(
			api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true, strict: true },
		)

		expect(await screen.findByText('30,89 \u20ac')).toBeTruthy()
		expect(fareLadder).toHaveBeenCalledTimes(2)
	})

	it('prefers a cheaper complete first-class ICE over an upgrade plus its base fare', async () => {
		const upgrade = connection({
			price: 12.9, refreshToken: 'regional-upgrade',
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const ice = connection({
			price: 23.99, refreshToken: 'ice-ticket',
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T10:00:00Z',
			legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([upgrade, ice])],
		}))
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (token === 'ice-ticket') return [{
				name: 'Super Sparpreis', firstClass: true, price: 23.99, conditions: ['Zugbindung'],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			return options.firstClass
				? [{
					name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9, conditions: [],
					partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
				: [{
					name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [],
					partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
		})

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		await screen.findByText('23,99 \u20ac')
		const heading = screen.getByText('G\u00fcnstigste 1.-Klasse-Verbindung')
		const row = heading.closest('li') as HTMLElement
		expect(within(row).getByText('23,99 \u20ac')).toBeTruthy()
		await waitFor(() => expect(row.textContent)
			.toContain('Vollst\u00e4ndiges Ticket; g\u00fcnstiger als Aufpreis plus Basisticket'))
		expect(row.textContent).toContain('ICE 7')
	})

	it('does not call a complete ICE cheaper when the upgrade total is unknown', async () => {
		const upgrade = connection({
			price: 12.9, refreshToken: 'regional-upgrade',
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const ice = connection({
			price: 23.99, refreshToken: 'ice-ticket',
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T10:00:00Z',
			legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null, intervals: [interval([upgrade, ice])],
		}))
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (token === 'ice-ticket') return [{
				name: 'Super Sparpreis', firstClass: true, price: 23.99, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			return options.firstClass ? [{
				name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9, conditions: [],
				partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
				isBahnCardOffer: false,
			}] : []
		})

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		await screen.findByText('23,99 \u20ac')
		const row = screen.getByText('G\u00fcnstigste 1.-Klasse-Verbindung').closest('li') as HTMLElement
		expect(row.textContent).toContain('der Gesamtpreis des Aufpreises ist unbekannt')
		expect(row.textContent).not.toContain('g\u00fcnstiger als Aufpreis plus Basisticket')
	})

	it('continues past an unverified long-distance fare to the next complete ICE', async () => {
		const upgrade = connection({
			price: 12.9, refreshToken: 'regional-upgrade',
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const unverified = connection({
			price: 20, refreshToken: 'unverified-ice',
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T10:00:00Z',
			legs: [leg({ line: 'ICE 2', product: 'ICE' })],
		})
		const complete = connection({
			price: 23, refreshToken: 'complete-ice',
			departure: '2026-08-20T08:00:00Z', arrival: '2026-08-20T11:00:00Z',
			legs: [leg({ line: 'ICE 3', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay, messages: [], lastBookableDay: null,
			intervals: [interval([upgrade, unverified, complete])],
		}))
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (token === 'unverified-ice') return [{
				name: 'Teilpreis', firstClass: true, price: 20, conditions: [],
				partial: true, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			if (token === 'complete-ice') return [{
				name: 'Super Sparpreis', firstClass: true, price: 23, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			return options.firstClass
				? [{
					name: 'Upgrade', firstClass: true, price: 12.9, conditions: [],
					partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
				: [{
					name: 'Normalpreis', firstClass: false, price: 20, conditions: [],
					partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
		})

		await renderPicker(api({ bestPriceForDay, fareLadder }), {}, { compareFirstClass: true })

		expect(await screen.findByText('23,00 \u20ac')).toBeTruthy()
		expect(screen.getByText('ICE 3')).toBeTruthy()
		expect(fareLadder.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
			'unverified-ice', 'complete-ice',
		]))
	})

	it('spends no extra request when the comparison is off', async () => {
		const bestPriceForDay = vi.fn()

		await renderPicker(api({ bestPriceForDay }), {}, { compareFirstClass: false })

		expect(bestPriceForDay).not.toHaveBeenCalled()
		expect(screen.queryByText('G\u00fcnstigste 1.-Klasse-Verbindung')).toBeNull()
	})

	it('retries only the failed first-class comparison without restarting the search', async () => {
		const firstClass = connection({ price: 48, refreshToken: 'first-complete' })
		const bestPriceForDay = vi.fn()
			.mockRejectedValueOnce(new Error('temporary failure'))
			.mockResolvedValue({
				isoDay: '2026-08-20',
				messages: [],
				lastBookableDay: null,
				intervals: [interval([firstClass])],
			})

		await renderPicker(
			api({ bestPriceForDay, fareLadder: fullFirstClassLadder(48) }),
			{},
			{ compareFirstClass: true },
		)

		expect((await screen.findByRole('status')).textContent).toContain(
			'Der Vergleich mit der 1. Klasse konnte nicht geladen werden.',
		)
		await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))

		expect(await screen.findByText('Gleicher Zug \u00b7 1. Klasse')).toBeTruthy()
		expect(bestPriceForDay).toHaveBeenCalledTimes(2)
		expect(screen.queryByRole('status')).toBeNull()
	})

	/**
	 * What a chosen first-class row must NOT do to the second-class list.
	 *
	 * The chosen connection is injected into the candidate intervals so `stale`
	 * can see it is still on offer (it came from its own request and is in none
	 * of this list's intervals). That is a VALIDITY device, not a listing: the
	 * second-class list must not rank it, count it, or render it - and above all
	 * it must not mark the second-class fare of the same physical train
	 * "Gewaehlt". Measured in the browser 2026-08-23, Koeln Hbf -> Muenchen Hbf:
	 * choosing the 49,99 EUR first-class row left ICE 619 listed three times with
	 * three "Gewaehlt" buttons, two of them tagged 2. Klasse - which reads as the
	 * tap having done nothing.
	 */
	describe('once the comparison row is chosen', () => {
		/** The same physical train, priced in both classes - DB's ordinary case. */
		const sameTrain = { departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z' }
		const secondClassSame = connection({ ...sameTrain, price: 39.99, refreshToken: 'same-2' })
		const chosenFirstClass = connection({
			...sameTrain, price: 49.99, refreshToken: 'same-1', firstClass: true,
		})
		const other = connection({
			departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T13:00:00Z',
			price: 53.99, refreshToken: 'other-2',
		})

		const renderChosen = async () => renderPicker(
			api({
				bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
					isoDay, messages: [], lastBookableDay: null, intervals: [interval([chosenFirstClass])],
				})),
				fareLadder: fullFirstClassLadder(49.99),
			}),
			{ price: 39.99, intervals: [interval([secondClassSame, other])] },
			{ compareFirstClass: true, selected: chosenFirstClass },
		)

		// The chosen first-class fare is the same physical train as the 39,99
		// EUR row, so the row says so (2026-08 design).
		const SAME_TRAIN = 'Gleicher Zug \u00b7 1. Klasse'

		it('leaves the second-class fare of the same train unchosen', async () => {
			await renderChosen()

			expect(await screen.findByText(SAME_TRAIN)).toBeTruthy()
			const chosenButtons = screen.getAllByRole('button', { name: 'Gew\u00e4hlt' })
			expect(chosenButtons).toHaveLength(1)
			const comparison = screen.getByText(SAME_TRAIN)
				.closest('li') as HTMLElement
			expect(comparison.contains(chosenButtons[0])).toBe(true)
			expect(comparison.classList.contains('is-selected')).toBe(true)
			// The 39,99 EUR second-class row is a different fare for the same train
			// and was never chosen.
			const secondClassRow = screen.getByText('39,99 \u20ac').closest('li') as HTMLElement
			expect(within(secondClassRow).getByRole('button', { name: 'W\u00e4hlen' })).toBeTruthy()
		})

		it('lists the chosen train once, not twice', async () => {
			await renderChosen()

			await screen.findByText(SAME_TRAIN)
			expect(screen.getAllByText('49,99 \u20ac')).toHaveLength(1)
			expect(document.querySelectorAll('li.connection')).toHaveLength(3)
		})

		it('never tags a first-class connection as second class', async () => {
			await renderChosen()

			await screen.findByText(SAME_TRAIN)
			const rows = [...document.querySelectorAll('li.connection')]
			const mislabelled = rows.filter(row =>
				row.textContent?.includes('49,99') &&
				row.querySelector('.travel-class-tag')?.textContent === '2. Klasse')
			expect(mislabelled).toHaveLength(0)
		})

		it('counts only the second-class list it says it is counting', async () => {
			await renderChosen()

			await screen.findByText(SAME_TRAIN)
			// Two second-class connections on the day; the first-class comparison is
			// its own row above and is not one of them.
			expect(screen.getByText(/2 Verbindungen/)).toBeTruthy()
		})

		it('does not let the validity-only choice change relative-duration filtering', async () => {
			const fastFirstClass = connection({
				...sameTrain,
				arrival: '2026-08-20T07:00:00Z',
				durationMs: 3600_000,
				price: 49.99,
				refreshToken: 'fast-1',
				firstClass: true,
			})
			await renderPicker(
				api({
					bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
						isoDay, messages: [], lastBookableDay: null, intervals: [interval([fastFirstClass])],
					})),
					fareLadder: fullFirstClassLadder(49.99),
				}),
				{ price: 39.99, intervals: [interval([secondClassSame, other])] },
				{
					compareFirstClass: true,
					selected: fastFirstClass,
					filters: { ...noFilters(), maxExtraDurationMinutes: 0 },
				},
			)

			await screen.findByText('G\u00fcnstigste 1.-Klasse-Verbindung')
			expect(screen.getByText(/2 Verbindungen/)).toBeTruthy()
			expect(screen.getByText('39,99 \u20ac')).toBeTruthy()
			expect(screen.getByText('53,99 \u20ac')).toBeTruthy()
		})
	})

	it('keeps an older selected first-class fare when a different comparison becomes cheapest', async () => {
		const selectedFirstClass = connection({
			departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z',
			price: 49.99, refreshToken: 'selected-1', firstClass: true,
		})
		const cheaperFirstClass = connection({
			departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T13:00:00Z',
			price: 44.99, refreshToken: 'cheaper-1', firstClass: true,
		})
		const secondClassA = connection({
			departure: selectedFirstClass.departure, arrival: selectedFirstClass.arrival,
			price: 39.99, refreshToken: 'selected-2', firstClass: false,
		})
		const secondClassB = connection({
			departure: cheaperFirstClass.departure, arrival: cheaperFirstClass.arrival,
			price: 40.99, refreshToken: 'cheaper-2', firstClass: false,
		})

		await renderPicker(
			api({
				bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
					isoDay,
					messages: [],
					lastBookableDay: null,
					intervals: [interval([selectedFirstClass, cheaperFirstClass])],
				})),
				fareLadder: fullFirstClassLadder(44.99),
			}),
			{ price: 39.99, intervals: [interval([secondClassA, secondClassB])] },
			{ compareFirstClass: true, selected: selectedFirstClass },
		)

		const shown = (await screen.findByText('44,99 \u20ac')).closest('li') as HTMLElement
		const selected = screen.getByText('49,99 \u20ac').closest('li') as HTMLElement
		expect(await within(shown).findByRole('button', { name: 'W\u00e4hlen' })).toBeTruthy()
		expect(within(selected).getByRole('button', { name: 'Gew\u00e4hlt' })).toBeTruthy()
		expect(within(selected).getByText('1. Klasse')).toBeTruthy()
		expect(screen.getByText(/2 Verbindungen/)).toBeTruthy()
	})

	/**
	 * The recommendation is a second-class answer in a second-class search.
	 *
	 * The injected choice can be CHEAPER than every second-class fare - the NRW
	 * upgrade at 12,90 EUR against 17,99 EUR is the measured case - and letting
	 * it win would move the "Guenstigste" chip onto a first-class fare and make
	 * the comparison row compare that fare with itself.
	 */
	it('does not let the chosen first-class fare win the second-class recommendation', async () => {
		const cheapFirstClass = connection({
			departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z',
			price: 12.9, refreshToken: 'cheap-1', firstClass: true,
		})
		const secondClass = connection({
			departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T13:00:00Z',
			price: 17.99, refreshToken: 'plain-2',
		})

		await renderPicker(
			api({
				bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
					isoDay, messages: [], lastBookableDay: null, intervals: [interval([cheapFirstClass])],
				})),
				fareLadder: fullFirstClassLadder(12.9),
			}),
			{ price: 17.99, intervals: [interval([secondClass])] },
			{ compareFirstClass: true, selected: cheapFirstClass },
		)

		await screen.findByText('G\u00fcnstigste 1.-Klasse-Verbindung')
		// 12,90 EUR against the day's cheapest SECOND-class fare of 17,99 EUR.
		// Ranked against itself the row would read "Gleicher Preis" instead.
		expect(await screen.findByText(
			/5,09 \u20ac g\u00fcnstiger als die g\u00fcnstigste Verbindung in der 2\. Klasse/,
		)).toBeTruthy()
		expect(screen.queryByText(/Gleicher Preis/)).toBeNull()
	})

	it('does not calculate a surcharge against a partial second-class fare', async () => {
		const firstClass = connection({ price: 48, refreshToken: 'first-complete' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval([firstClass])],
		}))
		const partialSecondClass = connection({ price: 20, hasPartialPrice: true })

		await renderPicker(
			api({ bestPriceForDay, fareLadder: fullFirstClassLadder(48) }),
			{ price: 20, partial: true, intervals: [interval([partialSecondClass])] },
			{ compareFirstClass: true },
		)

		expect(await screen.findByText('G\u00fcnstigste 1.-Klasse-Verbindung')).toBeTruthy()
		expect(screen.getByText('48,00 \u20ac')).toBeTruthy()
		expect(screen.queryByText(/g\u00fcnstigste Verbindung in der 2\. Klasse/)).toBeNull()
	})
})

describe('a first-class search', () => {
	/*
	 * The same NRW trap as above, but with the traveller SEARCHING in first class
	 * rather than comparing against it. There is then no comparison row to carry
	 * the warning, and `tagesbestpreis` marks an upgrade in no way at all -
	 * measured again 2026-09-03 on Bochum Hbf -> Muenster(Westf)Hbf, where the
	 * upgrade and a genuine 23,99 EUR first-class ICE fare both arrive as
	 * `{abPreis, klasse: KLASSE_1, teilpreis: false}`. Without the ladder the
	 * whole day reads as cheap first-class travel and the traveller is short a
	 * second-class ticket at the checkout.
	 */
	const firstClassOptions = () => ({ ...defaultFareOptions(), firstClass: true })

	const upgradeLadder = () => [{
		name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9,
		conditions: ['G\u00fcltig nur mit einem Fahrausweis der 2. Klasse'],
		partial: false, requiresSecondClassTicket: true, bahncardSaving: null, isBahnCardOffer: false,
	}]

	const ticketLadder = () => [{
		name: 'Super Sparpreis', firstClass: true, price: 12.9, conditions: ['Zugbindung'],
		partial: false, requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
	}]

	it('shows the complete first-class total instead of the supplement alone', async () => {
		const fareLadder = vi.fn(async (_token, _departure, options) => options.firstClass
			? upgradeLadder()
			: [{
				name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}])
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'nrw-upgrade' })])] },
			{ options: firstClassOptions() },
		)

		expect(await screen.findByText('30,89 \u20ac')).toBeTruthy()
		expect(screen.getByText('1. Klasse gesamt')).toBeTruthy()
		expect(fareLadder).toHaveBeenCalledTimes(2)
	})

	it('uses the traveller BahnCard fares for both upgrade and base', async () => {
		const fareLadder = vi.fn(async (_token, _departure, options) => options.firstClass
			? [{
				name: 'Upgrade 1. Klasse', firstClass: true, price: 10, conditions: [],
				partial: false, requiresSecondClassTicket: true, bahncardSaving: 2.9,
				isBahnCardOffer: false,
			}]
			: [{
				name: 'Sparpreis', firstClass: false, price: 20, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: 7.99,
				isBahnCardOffer: false,
			}])
		const options = firstClassOptions()
		options.travellers = [{ type: 'ERWACHSENER', bahncard: 'BC25_2' }]

		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 10, refreshToken: 'card-upgrade' })])] },
			{ options },
		)

		expect(await screen.findByText('30,00 \u20ac')).toBeTruthy()
		const row = screen.getByText('1. Klasse gesamt').closest('li') as HTMLElement
		expect(row.textContent).toContain('20,00 \u20ac Ticket der 2. Klasse + 10,00 \u20ac Aufpreis')
	})

	it('preselects a complete ICE when it is cheaper than the upgrade total', async () => {
		const upgrade = connection({
			price: 12.9, refreshToken: 'regional-upgrade',
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const ice = connection({
			price: 23.99, refreshToken: 'ice-ticket',
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T10:00:00Z',
			legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (token === 'ice-ticket') return [{
				name: 'Super Sparpreis', firstClass: true, price: 23.99, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			return options.firstClass
				? upgradeLadder()
				: [{
					name: 'Normalpreis', firstClass: false, price: 17.99, conditions: [],
					partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
		})
		const onSelect = vi.fn()

		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([upgrade, ice])] },
			{ options: firstClassOptions(), onSelect },
		)

		await waitFor(() => expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ refreshToken: 'ice-ticket', price: 23.99 }),
		))
		const iceRow = screen.getByText('ICE 7').closest('li') as HTMLElement
		expect(within(iceRow).getByText('G\u00fcnstigste')).toBeTruthy()
	})

	it('refreshes a selected non-primary upgrade with its complete total', async () => {
		const full = connection({
			price: 10, refreshToken: 'full-primary',
			legs: [leg({ line: 'ICE 1', product: 'ICE' })],
		})
		const selectedUpgrade = connection({
			price: 15, refreshToken: 'selected-upgrade',
			departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T12:00:00Z',
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const fareLadder = vi.fn(async (token, _departure, options) => {
			if (token === 'full-primary') return [{
				name: 'Super Sparpreis', firstClass: true, price: 10, conditions: [],
				partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
				isBahnCardOffer: false,
			}]
			return options.firstClass
				? [{
					name: 'Upgrade 1. Klasse', firstClass: true, price: 15, conditions: [],
					partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
				: [{
					name: 'Normalpreis', firstClass: false, price: 20, conditions: [],
					partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
					isBahnCardOffer: false,
				}]
		})
		const onSelect = vi.fn()

		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([full, selectedUpgrade])] },
			{ options: firstClassOptions(), selected: selectedUpgrade, onSelect },
		)

		await waitFor(() => expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ refreshToken: 'selected-upgrade', price: 35 }),
		))
	})

	it('says the chosen fare is only a supplement when the ladder proves it', async () => {
		const fareLadder = vi.fn(async () => upgradeLadder())
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'nrw-upgrade' })])] },
			{ options: firstClassOptions() },
		)

		expect(await screen.findByText('Nur Aufpreis')).toBeTruthy()
		expect(await screen.findByText(
			/Ein Ticket der 2\. Klasse ist zus\u00e4tzlich n\u00f6tig/,
		)).toBeTruthy()
	})

	it('says nothing when the same price buys a real first-class ticket', async () => {
		const fareLadder = vi.fn(async () => ticketLadder())
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'real-ticket' })])] },
			{ options: firstClassOptions() },
		)

		await waitFor(() => expect(fareLadder).toHaveBeenCalled())
		expect(screen.queryByText('Nur Aufpreis')).toBeNull()
	})

	it('fails closed when the ladder does not describe the fare on the row', async () => {
		// A ladder for a different price: the row's fare is not in it, so the
		// question is unanswered rather than answered "no".
		const fareLadder = vi.fn(async () => upgradeLadder())
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 44.5, refreshToken: 'other-fare' })])] },
			{ options: firstClassOptions() },
		)

		await waitFor(() => expect(fareLadder).toHaveBeenCalled())
		expect(screen.getByText('Nicht best\u00e4tigt')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Gesamtpreis pr\u00fcfen' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'W\u00e4hlen' })).toBeNull()
	})

	it('fails closed when the ladder cannot be loaded at all', async () => {
		const fareLadder = vi.fn(async () => { throw new Error('recon unavailable') })
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'nrw-upgrade' })])] },
			{ options: firstClassOptions() },
		)

		await waitFor(() => expect(fareLadder).toHaveBeenCalled())
		expect(screen.getByText('Nicht best\u00e4tigt')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Gesamtpreis pr\u00fcfen' })).toBeTruthy()
	})

	it('retries a failed base fare for a selected first-class search row', async () => {
		let baseAttempts = 0
		const fareLadder = vi.fn(async (_token, _departure, options) => {
			if (options.firstClass) return upgradeLadder()
			baseAttempts += 1
			if (baseAttempts === 1) throw new Error('base unavailable')
			return [{ ...ticketLadder()[0], firstClass: false, price: 17.99 }]
		})
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'retry-row' })])] },
			{ options: firstClassOptions() },
		)

		const retry = await screen.findByRole('button', { name: 'Gesamtpreis pr\u00fcfen' })
		await userEvent.click(retry)
		expect(await screen.findByText('30,89 \u20ac')).toBeTruthy()
		expect(baseAttempts).toBe(2)
	})

	it('does not accept a partial ladder offer as a complete first-class fare', async () => {
		const fareLadder = vi.fn(async () => [{ ...ticketLadder()[0], partial: true }])
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'partial-ticket' })])] },
			{ options: firstClassOptions() },
		)

		await waitFor(() => expect(fareLadder).toHaveBeenCalled())
		expect(screen.getByText('Nicht best\u00e4tigt')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'W\u00e4hlen' })).toBeNull()
	})

	/*
	 * The budget is what makes this affordable: one recon classifies the chosen
	 * row and one asks for its exact second-class base, never one request per row.
	 */
	it('spends only the two ladder requests needed for the chosen upgrade row', async () => {
		const fareLadder = vi.fn(async () => upgradeLadder())
		const rows = [
			connection({ price: 12.9, refreshToken: 'a', departure: '2026-08-20T06:00:00Z' }),
			connection({ price: 12.9, refreshToken: 'b', departure: '2026-08-20T07:00:00Z' }),
			connection({ price: 12.9, refreshToken: 'c', departure: '2026-08-20T08:00:00Z' }),
		]
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval(rows)] },
			{ options: firstClassOptions() },
		)

		await waitFor(() => expect(fareLadder).toHaveBeenCalledTimes(2))
		// And exactly one row carries the mark - an unchecked row says nothing
		// rather than borrowing the answer from a row that happens to cost the same.
		expect(screen.getAllByText('Nur Aufpreis')).toHaveLength(1)
	})

	it('asks for no ladder at all in a second-class search', async () => {
		const fareLadder = vi.fn(async () => upgradeLadder())
		await renderPicker(
			api({ fareLadder }),
			{ intervals: [interval([connection({ price: 12.9, refreshToken: 'nrw-upgrade' })])] },
			{ options: defaultFareOptions() },
		)

		expect(fareLadder).not.toHaveBeenCalled()
		expect(screen.queryByText('Nur Aufpreis')).toBeNull()
	})
})

describe('how often this train is actually on time', () => {
	const onTime = (over: Partial<Leg> = {}) => connection({
		legs: [leg({
			from: 'A', to: 'München Hbf', toExtId: '8000261',
			departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z', ...over,
		})],
	})

	// Asserted on the rendered TEXT rather than on an element, because the figure
	// and its word deliberately sit in separate spans (the number is tabular, the
	// word is not). A matcher tied to one element would break on that split
	// without the reader seeing any difference.
	const shown = () => document.body.textContent ?? ''

	it('shows one Kennzahl line on the row, each figure as itself', async () => {
		// One figure per measurement, never a composite of several. The collapsed
		// card keeps historical arrivals to one compact muted line; the full
		// two-column arrival profile stays one tap down in the details.
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		expect(shown()).toMatch(/\d+\s*% zuverl\u00e4ssig/)
		expect(shown()).not.toMatch(/Komfort/)
		expect(shown()).toMatch(/Historisch \(ICE 1\): meist \d{2}:\d{2} \u00b7 9 von 10 bis \d{2}:\d{2}/)
		expect(shown()).not.toContain('Meist angekommen')
	})

	it('groups the Kennzahlen and names the connection detail action', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })

		const facts = screen.getByRole('group', { name: 'Verbindungswerte' })
		expect(facts.textContent).toMatch(/zuverl\u00e4ssig/)
		expect(facts.textContent).toContain('Auslastung')
		expect(screen.getByRole('button', { name: 'Details anzeigen' })).toBeTruthy()

		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(screen.getByRole('button', { name: 'Details schlie\u00dfen' })).toBeTruthy()
		expect(screen.getByRole('heading', { name: 'Reiseverlauf' })).toBeTruthy()
		expect(screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in M\u00fcnchen Hbf',
		})).toBeTruthy()
	})

	it('turns the historical arrival profile into a likely clock time in the details', async () => {
		// The number is the table's `ankunftMedian` for THIS train at the station it
		// ARRIVES at - ICE1 at 8000261 is 9 - and not anything derived from the
		// score. A one-character change to that packed row must move this figure,
		// which is what makes it a measurement rather than a decoration.
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(shown()).toMatch(/9 von 10 bis\d{2}:\d{2}/)
		expect(shown()).toMatch(/Meist angekommen\d{2}:\d{2}/)
	})

	it('names the window and the arrival count behind the minutes figure', async () => {
		// A minutes figure with no window beside it is a claim about no particular
		// period. The season window here says Jan-Jul and 209 arrivals; a recent
		// figure would say "Letzte 30 Tage" and a much smaller n, which is exactly
		// why both have to be on screen.
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(shown()).toMatch(/Meist angekommen\d{2}:\d{2}/)
		expect(shown()).toMatch(/Jan\u2013Jul 2026 \u00b7 ICE 1 \u00b7 209 Ank\u00fcnfte\./)
	})

	it('keeps the two reliability figures apart rather than blending them', async () => {
		// The row carries a fitted probability, the details a raw median, and the
		// misfire this build is guarding against is the two reading as one number.
		// They must appear under their own labels, in their own units.
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		expect(shown()).toMatch(/\d+\s*% zuverl\u00e4ssig/)
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(shown()).toMatch(/Meist angekommen\d{2}:\d{2}/)
	})

	it('describes a transfer chance as a forecast in natural German', async () => {
		const user = userEvent.setup()
		const changing = connection({
			changes: 1,
			legs: [
				leg({
					from: 'A', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
					departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T08:00:00Z',
				}),
				leg({
					from: 'M\u00fcnchen Hbf', fromExtId: '8000261', to: 'B',
					departure: '2026-08-20T08:15:00Z', arrival: '2026-08-20T10:00:00Z',
				}),
			],
		})

		await renderPicker(api(), { intervals: [interval([changing])] })
		// The row names the change and its window; the chance sits in the details.
		expect(shown()).toMatch(/Umstieg 15 min/)
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(shown()).toMatch(/Anschluss (sicher|meist sicher|knapp|unsicher)15 min Umstieg \u00b7 (\d+ von 10 Fahrten verpass(en|t) ihn|fast keine Fahrt verpasst ihn)/)
		expect(shown()).not.toMatch(/Anschlusschance/)
		expect(shown()).toMatch(/weiter 10:15/)
		expect(shown()).not.toMatch(/h\u00e4lt in|klappt in/)
	})

	it('puts the per-train record in the expander, on the arrival side', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in M\u00fcnchen Hbf',
		})
		expect(evidence.textContent).toMatch(/5 von 10 kamen p\u00fcnktlich an \(51\u00a0%/)
		expect(evidence.textContent).toMatch(/Meist angekommen\d{2}:\d{2}/)
		// p90 AND the median, because they answer different questions: the median
		// is what a normal day costs, p90 is how bad it gets.
		//
		// This comment used to say the median was unusable because "a long-distance
		// median is regularly 0". Re-measured 2026-08-13 at the granularity this
		// row actually shows - per (train, station), n >= 30, 2026-07 - that is not
		// so: only 8.9 % of rows have a median of 0 and 17.5 % are at or under 1
		// minute, while the rows average a median of 8.0 min against a mean of 13.9
		// and a p90 of 33.0. The old claim holds for the POOLED median over every
		// stop (5.0 min), which is not a figure any surface shows.
		expect(evidence.textContent).toMatch(/9 von 10 bis\d{2}:\d{2}/)
		expect(evidence.textContent).toMatch(/9 von 10 Fahrten waren bis \d{2}:\d{2} da/)
		expect(evidence.textContent).toMatch(/\d+ % fielen aus\./)
		expect(within(evidence).getByText(/Historische Werte, keine Vorhersage/)).toBeTruthy()
	})

	it('keeps only useful measurements beside each connection', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime()])] })
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(shown()).not.toMatch(/Timetables API|CC BY 4\.0/)
		expect(shown()).toMatch(/Jan\u2013Jul 2026/)
		expect(shown()).not.toMatch(/Als p\u00fcnktlich z\u00e4hlt/)
		expect(shown()).not.toMatch(/Verkehrstage:/)
		expect(shown()).not.toMatch(/Das lokale Modell verbindet/)
	})

	it('falls back to the station record for a regional train', async () => {
		// A regional leg has no per-train row and its fare-API category cannot be
		// matched either, so the station's own regional record is what stops one
		// RE blanking the whole journey's score.
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([onTime({
			product: 'REGIONAL', category: 'RE', number: '4711',
		})])] })
		expect(shown()).toContain('40,00 \u20ac')
		expect(shown()).toMatch(/\d+\s*% zuverl\u00e4ssig/)

		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in M\u00fcnchen Hbf',
		})
		expect(evidence.textContent).toMatch(/5 von 10 kamen p\u00fcnktlich an \(47\u00a0%/)
		expect(evidence.textContent).toMatch(/Jan\u2013Jul 2026 \u00b7 Nahverkehr an M\u00fcnchen Hbf \u00b7 24\.800 Ank\u00fcnfte/)
		expect(evidence.parentElement?.textContent).not.toMatch(/\bHalte\b/)
	})

	it('says nothing at all when even the station is unknown', async () => {
		// Silence beats a made-up default. There is no national fallback behind
		// the station layer, so an unlisted stop stays unscoreable.
		await renderPicker(api(), { intervals: [interval([onTime({ toExtId: '8000999' })])] })
		expect(shown()).toContain('40,00 \u20ac')
		expect(shown()).toMatch(/Zuverl\u00e4ssigkeit nicht bewertbar/)
		expect(shown()).not.toContain('teilweise bewertet')
	})

	it('shows the delay DB expects, and only once it expects one', async () => {
		const late = onTime()
		late.arrivalRealtime = { actual: '2026-08-20T10:25:00Z', delayMinutes: 25 }
		await renderPicker(api(), { intervals: [interval([late])] })
		expect(shown()).toMatch(/\+25/)
	})

	it('keeps a routine roadworks notice off the row and the real one on it', async () => {
		// Measured on the live API: DB ranks "Der Zug faellt ... aus" HOCH and the
		// line-wide roadworks NIEDRIG, and the second rides on every connection of
		// the day. Showing both alike made the cancellation look routine.
		const disrupted = onTime()
		disrupted.notices = [
			{ text: 'Der Zug fällt zwischen Bamberg und Bamberg aus.', priority: 'HOCH' },
			{ text: 'RE 14, RE 19, RE 20 und S 1 - Bauarbeiten', priority: 'NIEDRIG' },
		]
		await renderPicker(api(), { intervals: [interval([disrupted])] })

		// The row says a disruption exists and that the fare is still on sale -
		// one line. DB writes these as prose, and a dozen of them on one list
		// buried the times and the fares the list exists to compare.
		expect(shown()).toMatch(/St\u00f6rung gemeldet/)
		expect(shown()).toMatch(/wird weiter verkauft/)
		// Neither the HOCH wording nor the NIEDRIG one is on the collapsed row.
		expect(shown()).not.toMatch(/Der Zug fällt zwischen Bamberg/)
		expect(shown()).not.toMatch(/RE 14, RE 19/)

		await userEvent.setup().click(screen.getByRole('button', { name: 'Details anzeigen' }))
		// Expanded, the real one is spelled out and the routine one stays behind
		// its own summary - the ranking DB itself gave them.
		expect(shown()).toMatch(/Der Zug fällt zwischen Bamberg/)
		expect(shown()).toMatch(/1 weiterer Hinweis zur Strecke/)
		expect(shown()).toMatch(/RE 14, RE 19/)
	})
})

/**
 * The complaint this answers: the list used to book. Every row carried its own
 * link to bahn.de, which is how a traveller buys one half of a round trip and
 * starts again for the other - so the row now chooses, and the hand-off happens
 * once, on the summary.
 */
describe('choosing a train rather than booking one', () => {
	it('offers no booking link at all - the row selects', async () => {
		await renderPicker(api())
		expect(screen.queryAllByRole('link', { name: /buchen/ })).toHaveLength(0)
		expect(screen.getByRole('button', { name: /Wählen|Gewählt/ })).toBeTruthy()
	})

	it('selects only one of two same-time DB aliases', async () => {
		const ic = connection({
			legs: [leg({
				line: 'IC 184', product: 'IC', category: 'IC', number: '184',
				from: 'Herrenberg', to: 'Stuttgart Hbf',
				departure: '2026-08-20T18:18:00Z', arrival: '2026-08-20T19:32:00Z',
			})],
		})
		const regionalAlias = connection({
			refreshToken: 'ctx-regional-alias',
			legs: [leg({
				line: 'RE 50184', product: 'REGIONAL', category: 'RE', number: '50184',
				from: 'Herrenberg', to: 'Stuttgart Hbf',
				departure: '2026-08-20T18:18:00Z', arrival: '2026-08-20T19:32:00Z',
			})],
		})

		await renderPicker(
			api(),
			{ intervals: [interval([ic, regionalAlias])] },
			{ selected: ic },
		)

		expect(screen.getAllByRole('button', { name: 'Gewählt' })).toHaveLength(1)
		expect(screen.getAllByRole('button', { name: 'Wählen' })).toHaveLength(1)
	})

	it('hands back the connection the traveller tapped', async () => {
		const user = userEvent.setup()
		const onSelect = vi.fn()
		const dearer = connection({ departure: '2026-08-20T12:00:00Z', price: 70 })
		await renderPicker(api(), { intervals: [interval([connection(), dearer])] }, {
			selected: connection(),
			onSelect,
		})
		await user.click(screen.getByText('70,00 €').closest('li')?.querySelector('button.chip-button') as HTMLElement)
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ price: 70 }))
	})

	/**
	 * The calendar cell already said "40,00 EUR on the 20th". Without this the
	 * traveller has to re-make a choice the grid presented as made, and the
	 * summary opens empty on a day that plainly has a price.
	 */
	it('preselects the train the calendar was quoting', async () => {
		const onSelect = vi.fn()
		const dearer = connection({ departure: '2026-08-20T12:00:00Z', price: 70 })
		await renderPicker(api(), { intervals: [interval([dearer, connection()])] }, { onSelect })
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ price: 40 }))
	})

	/**
	 * 39,99 EUR that covers half the journey is not a better deal than 63,99 EUR
	 * that covers all of it, and preselecting the first would send the traveller
	 * to a dearer checkout.
	 */
	it('never preselects a partial fare when a complete one exists', async () => {
		const onSelect = vi.fn()
		const partial = connection({ departure: '2026-08-20T05:00:00Z', price: 20, hasPartialPrice: true })
		await renderPicker(api(), { intervals: [interval([partial, connection()])] }, { onSelect })
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ price: 40 }))
	})

	/**
	 * The day rule one step earlier cannot see this: both trains run on the same
	 * date, so nothing but the timestamps says the return leaves before the
	 * traveller gets there.
	 */
	it('will not let a return be chosen before the outbound has arrived', async () => {
		const onSelect = vi.fn()
		const early = connection({ departure: '2026-08-20T06:00:00Z', price: 40 })
		const late = connection({ departure: '2026-08-20T18:00:00Z', arrival: '2026-08-20T22:00:00Z', price: 90 })
		await renderPicker(
			api(),
			{ intervals: [interval([early, late])] },
			{ notBefore: '2026-08-20T12:00:00Z', onSelect },
		)
		expect(screen.queryByText('40,00 €')).toBeNull()
		expect(screen.queryByText('vor der Ankunft')).toBeNull()
		expect(screen.getByText(/1 Verbindung · 2\. Klasse/)).toBeTruthy()
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ price: 90 }))
	})

	it.each([
		['at arrival', '2026-08-20T12:00:00Z', '2026-08-20T12:00:00Z'],
		['next day', '2026-08-20T23:50:00+02:00', '2026-08-21T00:10:00+02:00'],
		['after the clocks go back', '2026-10-25T02:30:00+02:00', '2026-10-25T02:15:00+01:00'],
	])('keeps a return %s using instants rather than clock labels', async (_label, arrival, departure) => {
		const onSelect = vi.fn()
		const eligible = connection({ departure, arrival: new Date(Date.parse(departure) + 4 * 3600_000).toISOString(), price: 90 })
		await renderPicker(api(), { intervals: [interval([eligible])] }, { notBefore: arrival, onSelect })
		expect(screen.getByText('90,00 €')).toBeTruthy()
		expect(onSelect).toHaveBeenCalledWith(eligible)
	})

	it('does not verify missing fares for returns that leave before arrival', async () => {
		const fareLadder = vi.fn(async () => [])
		await renderPicker(api({ fareLadder }), {
			intervals: [interval([connection({ price: null })])],
		}, { notBefore: '2026-08-20T12:00:00Z' })
		expect(fareLadder).not.toHaveBeenCalled()
		expect(screen.queryByRole('button', { name: 'Gesamtpreis pr\u00fcfen' })).toBeNull()
	})

	it('omits time-of-day prices that quote only returns before arrival', async () => {
		const late = connection({ departure: '2026-08-20T18:00:00Z', price: 90 })
		await renderPicker(api(), { intervals: [
			interval([connection()]),
			{ ...interval([late]), from: '2026-08-20T17:00:00', to: '2026-08-21T00:00:00', price: 90 },
		] }, { notBefore: '2026-08-20T12:00:00Z' })
		const bands = screen.getByRole('group', { name: 'Preise nach Tageszeit' })
		expect(within(bands).getAllByRole('button')).toHaveLength(1)
		expect(within(bands).getByText('90,00')).toBeTruthy()
		expect(within(bands).queryByText('40,00')).toBeNull()
	})
})

/**
 * A traveller who can start or finish at either of two stations.
 *
 * The whole feature is one row on this screen, and it is here rather than in
 * the grid for the reason the first-class comparison is: a second station in
 * the CALENDAR doubles the leg count, and a 14-day round trip then lands on
 * the measured wall where DB answers 429 (see bahnsparer-db-api.md). One
 * request per opened day is what the answer is worth.
 */
describe('a second station the traveller named', () => {
	const ALTERNATIVE = { origin: station('Koeln Hbf'), destination: station('Lüneburg') }

	/** Prices the main route from the cell and the alternative from its own call. */
	const twoRoutes = (altConnections: Connection[]) => vi.fn(
		async (_from: string, to: string, isoDay: string) => ({
			isoDay,
			messages: [],
			lastBookableDay: null,
			intervals: [interval(to === ALTERNATIVE.destination.id ? altConnections : [connection()])],
		}),
	)

	it('offers the cheapest connection to the second station, and says what it saves', async () => {
		const cheaper = connection({ price: 28, refreshToken: 'alt-cheap' })
		const bestPriceForDay = twoRoutes([cheaper])

		await renderPicker(api({ bestPriceForDay }), {}, { alternative: ALTERNATIVE })

		expect(await screen.findByText('Zweites Ziel')).toBeTruthy()
		// After the day's own connections, never opening the list: the traveller
		// searched Hamburg, and a row for a different town on top pushes Hamburg's
		// own cheapest train below the fold. Same rule the first-class row follows.
		const rows = screen.getAllByRole('listitem')
		expect(within(rows[0]).queryByText('Zweites Ziel')).toBeNull()
		expect(within(rows[rows.length - 1]).queryByText('Zweites Ziel')).toBeTruthy()
		expect(screen.getByText('28,00 €')).toBeTruthy()
		expect(await screen.findByText(
			/12,00 € weniger als nach Hamburg Hbf/,
		)).toBeTruthy()
		// Exactly one request, and it asks about the OTHER station.
		expect(bestPriceForDay).toHaveBeenCalledTimes(1)
		expect(bestPriceForDay.mock.calls[0]?.[1]).toBe(ALTERNATIVE.destination.id)
	})

	/**
	 * The chosen connection carries its own two stations, exactly as a
	 * first-class row carries its own class: the booking hand-off reads them off
	 * the CONNECTION, so it cannot open bahn.de for the station the search named.
	 */
	it('hands up the second station with the connection it belongs to', async () => {
		const cheaper = connection({ price: 28, refreshToken: 'alt-cheap' })
		const onSelect = vi.fn()

		await renderPicker(
			api({ bestPriceForDay: twoRoutes([cheaper]) }),
			{},
			{ alternative: ALTERNATIVE, onSelect },
		)

		expect(await screen.findByText('Zweites Ziel')).toBeTruthy()
		const row = screen.getByText('Zweites Ziel').closest('li') as HTMLElement
		const before = onSelect.mock.calls.length
		await userEvent.click(within(row).getByRole('button', { name: 'Wählen' }))

		expect(onSelect.mock.calls.length).toBe(before + 1)
		expect(onSelect.mock.calls[before][0]).toMatchObject({
			price: 28,
			refreshToken: 'alt-cheap',
			endpoints: { destination: { name: 'Lüneburg' } },
		})
	})

	it('renders a chosen second-station connection exactly once', async () => {
		const cheaper = connection({ price: 28, refreshToken: 'alt-cheap' })
		const selected = {
			...cheaper,
			endpoints: { origin: ALTERNATIVE.origin, destination: ALTERNATIVE.destination },
		}
		let answer: ((value: Awaited<ReturnType<DbApi['bestPriceForDay']>>) => void) | null = null
		const bestPriceForDay = vi.fn((_from: string, _to: string, _isoDay: string) =>
			new Promise<Awaited<ReturnType<DbApi['bestPriceForDay']>>>(resolve => {
				answer = resolve
			}),
		)

		await renderPicker(
			api({ bestPriceForDay }),
			{},
			{ alternative: ALTERNATIVE, selected },
		)
		await waitFor(() => expect(bestPriceForDay).toHaveBeenCalledTimes(1))
		await act(async () => { answer?.({
			isoDay: '2026-08-20', messages: [], lastBookableDay: null,
			intervals: [interval([cheaper])],
		}) })
		await waitFor(() => expect(screen.queryByText(/vergleicht die Fahrt nach Lüneburg/)).toBeNull())

		expect(screen.getAllByText('28,00 €')).toHaveLength(1)
		expect(screen.queryByText('Zweites Ziel')).toBeNull()
	})

	it('qualifies the second-station fare while its Deutschlandticket coverage is unchecked', async () => {
		const paidAlternative = connection({ price: 28, refreshToken: 'alt-paid' })
		const bestPriceForDay = twoRoutes([paidAlternative])
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({ bestPriceForDay }),
			{},
			{ alternative: ALTERNATIVE, options },
		)
		await waitFor(() => expect(bestPriceForDay).toHaveBeenCalledTimes(2))

		expect(bestPriceForDay.mock.calls.some(call => call[1] === ALTERNATIVE.destination.id)).toBe(true)
		expect(screen.getByText('28,00 €')).toBeTruthy()
		expect(screen.getByText('Zweites Ziel')).toBeTruthy()
		expect(screen.getByText(/Preis ohne D-Ticket.*Prüfe die Abdeckung/)).toBeTruthy()
	})

	it('keeps a confirmed D-Ticket-only second station free without an unchecked-price warning', async () => {
		const coveredAlternative = connection({
			price: 28,
			refreshToken: 'alt-covered',
			legs: connection().legs.map(part => ({
				...part, line: 'RE 7', product: 'REGIONAL', category: 'RE', number: '7',
			})),
		})
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({ bestPriceForDay: twoRoutes([coveredAlternative]) }),
			{},
			{ alternative: ALTERNATIVE, options },
		)

		expect(await screen.findByText('Zweites Ziel')).toBeTruthy()
		expect(screen.getByText('mit D-Ticket')).toBeTruthy()
		expect(screen.queryByText(/Preis ohne D-Ticket/)).toBeNull()
	})

	/**
	 * The majority path. A search naming one station must cost exactly what it
	 * costs today - no row, and above all no request.
	 */
	it('spends nothing when the traveller named one station', async () => {
		const bestPriceForDay = twoRoutes([connection({ price: 28 })])

		await renderPicker(api({ bestPriceForDay }))

		expect(await screen.findByText('40,00 €')).toBeTruthy()
		expect(screen.queryByText(/^Nach /)).toBeNull()
		expect(bestPriceForDay).not.toHaveBeenCalled()
	})

	/**
	 * Fail-closed, like the first-class row: a partial fare covers only part of
	 * the route, so comparing it with a complete one is wrong by whatever DB is
	 * not selling.
	 */
	it('does not offer a partial fare for the second station', async () => {
		const partial = connection({ price: 12, hasPartialPrice: true, refreshToken: 'alt-partial' })

		await renderPicker(
			api({ bestPriceForDay: twoRoutes([partial]) }),
			{},
			{ alternative: ALTERNATIVE },
		)

		expect(await screen.findByText('40,00 €')).toBeTruthy()
		await waitFor(() => expect(
			screen.getByText('Keine vollständige Verbindung nach Lüneburg passt zu den Filtern.'),
		).toBeTruthy())
		expect(screen.queryByText('12,00 €')).toBeNull()
	})
})

describe('opt-in requests fire once', () => {
	// Every one of these costs real requests against a shared token bucket, and
	// two taps land in the same state snapshot - so a state check cannot stop the
	// second one.
	it('asks for the fare ladder once however fast the button is tapped twice', async () => {
		const user = userEvent.setup()
		const client = api()
		await renderPicker(client)
		// Expand the connection so its actions are on screen. The interval strip
		// carries the same figure, so target the row's own price.
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		const button = screen.getByRole('button', { name: 'Alle Tarife' })
		// Both clicks inside ONE act: React does not re-render between them, so
		// each handler reads the same state. That is what a real double tap does,
		// and it is why the guard has to be a ref rather than a state check.
		await act(async () => { button.click(); button.click() })
		// Awaited: every foreground request goes through the session pool now, and
		// the pool paces its first start. One call is still the point.
		await waitFor(() => expect(client.fareLadder).toHaveBeenCalledTimes(1))
		expect(client.fareLadder).toHaveBeenCalledTimes(1)
	})

	// A split check is up to twelve requests, so it moved to the summary where
	// exactly one connection per leg is left to spend them on.
	it('does not offer the split check while a train is still being chosen', async () => {
		const user = userEvent.setup()
		await renderPicker(api())
		await user.click(screen.getByRole('button', { name: 'Details anzeigen' }))
		expect(screen.queryByRole('button', { name: /Split/ })).toBeNull()
		expect(screen.queryByRole('button', { name: /Deutschlandticket/ })).toBeNull()
	})
})

describe('Deutschlandticket connections', () => {
	it('shows only confirmed covered rows for a D-Ticket-only search', async () => {
		const regional = connection({
			price: 51,
			legs: connection().legs.map(part => ({
				...part, line: 'RE 7', product: 'REGIONAL', category: 'RE', number: '7',
			})),
		})
		const ice = connection({
			departure: '2026-08-20T07:00:00Z',
			arrival: '2026-08-20T11:00:00Z',
			price: 51,
			legs: connection().legs.map(part => ({
				...part,
				line: 'ICE 1501', product: 'ICE', category: 'ICE', number: '1501',
				departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T11:00:00Z',
			})),
		})
		const client = api()
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		const onSelect = vi.fn()
		await renderPicker(client, {
			price: 51,
			intervals: [{ ...interval([regional, ice]), price: 51 }],
		}, { options, onSelect })

		expect(screen.getByText('0,00 \u20ac')).toBeTruthy()
		expect(screen.getByText('mit D-Ticket')).toBeTruthy()
		expect(screen.queryByText('51,00 \u20ac')).toBeNull()
		expect(screen.queryByText('ICE 1501')).toBeNull()
		expect(screen.queryByRole('group', { name: 'Preise nach Tageszeit' })).toBeNull()
		expect(client.bestPriceForDay).toHaveBeenCalledWith(
			expect.any(String), expect.any(String), '2026-08-20',
			expect.objectContaining({ deutschlandTicketOnly: false, firstClass: false }),
		)
		await waitFor(() => expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ price: 0, deutschlandTicketCovered: true }),
		))
	})

	it('turns a confirmed covered IC or RE into a selectable zero-euro row for an all-holder party', async () => {
		const ordinary = connection({
			price: 20.99,
			legs: connection().legs.map(part => ({
				...part, line: 'IC 1184', product: 'EC_IC', category: 'IC', number: '1184',
			})),
		})
		const regionalAlias = connection({
			price: null,
			legs: ordinary.legs.map(part => ({ ...part, line: 'RE 50001', product: 'REGIONAL' })),
		})
		const client = api({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay, options) => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [interval(options.deutschlandTicketOnly ? [regionalAlias] : [ordinary])],
			})),
		})
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		const onSelect = vi.fn()
		await renderPicker(client, { intervals: [interval([ordinary])] }, { options, onSelect })

		await waitFor(() => expect(screen.getByText('0,00 \u20ac')).toBeTruthy())
		expect(screen.getByText('mit D-Ticket')).toBeTruthy()
		await waitFor(() => expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ price: 0, deutschlandTicketCovered: true }),
		))
	})

	it('keeps the regular ICE fare when the restricted response mirrors it', async () => {
		const ice = connection({
			price: 89.99,
			legs: connection().legs.map(part => ({
				...part, line: 'ICE 1501', product: 'ICE', category: 'ICE', number: '1501',
			})),
		})
		const client = api({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay) => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [interval([ice])],
			})),
		})
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		const onSelect = vi.fn()
		await renderPicker(client, { price: 89.99, intervals: [interval([ice])] }, { options, onSelect })

		await waitFor(() => expect(client.bestPriceForDay).toHaveBeenCalledWith(
			expect.any(String), expect.any(String), expect.any(String),
			expect.objectContaining({ deutschlandTicketOnly: true }),
		))
		await waitFor(() => expect(screen.getByText('89,99 \u20ac')).toBeTruthy())
		expect(screen.queryByText('0,00 \u20ac')).toBeNull()
		expect(screen.queryByText(/mit D-Ticket/i)).toBeNull()
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ price: 89.99 }))
	})

	it('does not retain a previously mislabelled ICE while the probe reloads', async () => {
		const ice = connection({
			price: 89.99,
			legs: connection().legs.map(part => ({
				...part, line: 'ICE 1501', product: 'ICE', category: 'ICE', number: '1501',
			})),
		})
		const pending = new Promise<Awaited<ReturnType<DbApi['bestPriceForDay']>>>(() => {})
		const client = api({ bestPriceForDay: vi.fn(() => pending) })
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(client, { price: 89.99, intervals: [interval([ice])] }, {
			options,
			selected: {
				...ice,
				price: 0,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: 89.99,
			},
		})

		// While the probe reloads the list is held back entirely (see the test
		// below), so neither the stale 0,00 nor the covered hint can show.
		expect(screen.queryByText('0,00 \u20ac')).toBeNull()
		expect(screen.queryByText(/mit D-Ticket/i)).toBeNull()
	})

	it('keeps known connections visible while D-Ticket coverage is checked', async () => {
		// The calendar already loaded the ordinary connections. Withholding those
		// rows for the optional coverage request left the Zug step empty for several
		// seconds on a real device. Keep the known fare visible and state what is
		// still being added; a confirmed covered row replaces it when the probe lands.
		const ordinary = connection({
			price: 20.99,
			legs: connection().legs.map(part => ({
				...part, line: 'RE 7', product: 'REGIONAL', category: 'RE', number: '7',
			})),
		})
		let answer: (() => void) | null = null
		const covered = connection({
			price: null,
			legs: ordinary.legs.map(part => ({ ...part })),
		})
		const client = api({
			bestPriceForDay: vi.fn((_from, _to, isoDay, options) => {
				if (!options.deutschlandTicketOnly) {
					return Promise.resolve({
						isoDay, messages: [], lastBookableDay: null, intervals: [interval([ordinary])],
					})
				}
				return new Promise<Awaited<ReturnType<DbApi['bestPriceForDay']>>>(resolve => {
					answer = () => resolve({
						isoDay, messages: [], lastBookableDay: null, intervals: [interval([covered])],
					})
				})
			}),
		})
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		await renderPicker(client, { price: 20.99, intervals: [interval([ordinary])] }, { options })

		expect(screen.getByText('20,99 \u20ac')).toBeTruthy()
		const status = screen.getByRole('status')
		expect(status.textContent).toContain('Weitere Verbindungen werden erg\u00e4nzt')
		expect(status.textContent).toContain('D-Ticket')

		await act(async () => { answer?.() })
		await waitFor(() => expect(screen.getByText('0,00 \u20ac')).toBeTruthy())
		expect(screen.queryByText(/Weitere Verbindungen werden erg\u00e4nzt/)).toBeNull()
	})

	it('says so while today\u2019s later departures are still arriving (Entwurf 1a)', async () => {
		const view = await renderPicker(api(), { laterPending: true, fromNow: true })
		const status = screen.getByRole('status')
		expect(status.textContent).toContain('Weitere Verbindungen werden erg\u00e4nzt')
		expect(status.textContent).toContain('Sp\u00e4tere Abfahrten bis Tagesende')
		view.unmount()
		await renderPicker(api(), { laterPending: false, fromNow: true })
		expect(screen.queryByText('Sp\u00e4tere Abfahrten bis Tagesende')).toBeNull()
	})

	it('names the Verkehrsverbund upgrade beside the first-class comparison of a covered day', async () => {
		// Measured by a tester on VVS (Bondorf -> Stuttgart, 2026-08-20): the DB
		// first-class fare said 33,99 EUR while the Verbund sells a D-Ticket
		// first-class supplement for 5,30 EUR. The app cannot price a Verbund, so
		// the row says that a cheaper supplement may exist rather than staying
		// silent.
		const ordinary = connection({
			price: 20.99,
			legs: connection().legs.map(part => ({
				...part, line: 'RE 7', product: 'REGIONAL', category: 'RE', number: '7',
			})),
		})
		const covered = connection({
			price: null,
			legs: ordinary.legs.map(part => ({ ...part })),
		})
		const firstClass = connection({ price: 33.99, refreshToken: 'first-complete' })
		const client = api({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay, options) => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [interval(options.deutschlandTicketOnly
					? [covered]
					: options.firstClass ? [firstClass] : [ordinary])],
			})),
		})
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		await renderPicker(client, { price: 20.99, intervals: [interval([ordinary])] }, {
			options, compareFirstClass: true,
		})

		await waitFor(() => expect(screen.getByText('0,00 \u20ac')).toBeTruthy())
		expect(await screen.findByText(/Verkehrsverb\u00fcnde k\u00f6nnen g\u00fcnstigere Aufpreise zum D-Ticket anbieten/))
			.toBeTruthy()
	})

	it('shows a paid second-class alternative outside a D-Ticket-only search', async () => {
		const covered = connection({
			price: 0,
			deutschlandTicketCovered: true,
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const ice = connection({
			price: 17.99,
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T09:30:00Z',
			durationMs: 2.5 * 3600_000,
			legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay, options) => ({
			isoDay, messages: [], lastBookableDay: null,
			intervals: [interval(options.deutschlandTicketOnly ? [covered] : [ice])],
		}))
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({ bestPriceForDay }),
			{ price: 0, intervals: [interval([covered])] },
			{ options },
		)

		expect(await screen.findByText('Alternative ohne D-Ticket')).toBeTruthy()
		expect(screen.getByText('17,99 \u20ac')).toBeTruthy()
		expect(screen.getAllByText(/Au\u00dferhalb des D-Ticket-Filters/).length).toBeGreaterThan(0)
		expect(bestPriceForDay).toHaveBeenCalledWith(
			expect.any(String), expect.any(String), '2026-08-20',
			expect.objectContaining({ deutschlandTicketOnly: false, firstClass: false }),
		)
	})

	it('does not duplicate a selected paid D-Ticket alternative in the main list', async () => {
		const covered = connection({
			price: 0, deutschlandTicketCovered: true,
			legs: [leg({ line: 'RE 7', product: 'REGIONAL' })],
		})
		const ice = connection({
			price: 17.99, refreshToken: 'paid-ice',
			departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T09:30:00Z',
			durationMs: 2.5 * 3600_000,
			legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay, options) => ({
			isoDay, messages: [], lastBookableDay: null,
			intervals: [interval(options.deutschlandTicketOnly ? [covered] : [ice])],
		}))
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({ bestPriceForDay }),
			{ price: 0, intervals: [interval([covered])] },
			{ options, selected: ice },
		)

		await screen.findByText('Alternative ohne D-Ticket')
		expect(screen.getAllByText('17,99 \u20ac')).toHaveLength(1)
		expect(screen.getByText(/1 Verbindung \u00b7 2\. Klasse/)).toBeTruthy()
	})

	it('keeps the first-class comparison active beside D-Ticket-only results', async () => {
		const covered = connection({ price: 0, deutschlandTicketCovered: true })
		const firstClass = connection({ price: 38, firstClass: true, refreshToken: 'ice-first' })
		const paidSecond = connection({ price: 17.99, refreshToken: 'ice-second' })
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay, options) => ({
			isoDay, messages: [], lastBookableDay: null,
			intervals: [interval(options.deutschlandTicketOnly
				? [covered]
				: options.firstClass ? [firstClass] : [paidSecond])],
		}))
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({
				bestPriceForDay,
				fareLadder: vi.fn(async () => [{
					name: 'Super Sparpreis', firstClass: true, price: 38, conditions: ['Zugbindung'],
					partial: false, requiresSecondClassTicket: false, bahncardSaving: null,
					isBahnCardOffer: false, acceptsDeutschlandTicketAsBase: false,
				}]),
			}),
			{ price: 0, intervals: [interval([covered])] },
			{ options, compareFirstClass: true },
		)

		expect(await screen.findByText('G\u00fcnstigste 1.-Klasse-Verbindung')).toBeTruthy()
		expect(screen.getAllByText(/Au\u00dferhalb des D-Ticket-Filters/).length).toBeGreaterThan(0)
		expect(bestPriceForDay).toHaveBeenCalledWith(
			expect.any(String), expect.any(String), '2026-08-20',
			expect.objectContaining({ deutschlandTicketOnly: false, firstClass: true }),
		)
	})

	it('uses the D-Ticket as the base when the supplement explicitly accepts it', async () => {
		const regionalLeg = leg({ line: 'RE 7', product: 'REGIONAL', category: 'RE', number: '7' })
		const covered = connection({ price: 0, deutschlandTicketCovered: true, legs: [regionalLeg] })
		const firstClass = connection({
			price: 12.9, firstClass: true, refreshToken: 'upgrade', legs: [{ ...regionalLeg }],
		})
		const paidSecond = connection({
			price: 17.99, refreshToken: 'second', legs: [leg({ line: 'ICE 7', product: 'ICE' })],
		})
		const bestPriceForDay = vi.fn(async (_from, _to, isoDay, options) => ({
			isoDay, messages: [], lastBookableDay: null,
			intervals: [interval(options.deutschlandTicketOnly
				? [covered]
				: options.firstClass ? [firstClass] : [paidSecond])],
		}))
		const fareLadder = vi.fn(async () => [{
			name: 'NRWupgrade1.KlasseFahrt', firstClass: true, price: 12.9,
			conditions: ['G\u00fcltig nur mit einem Fahrausweis der 2. Klasse'],
			partial: false, requiresSecondClassTicket: true, bahncardSaving: null,
			isBahnCardOffer: false, acceptsDeutschlandTicketAsBase: true,
		}])
		const options = defaultFareOptions()
		options.deutschlandTicketOnly = true
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))

		await renderPicker(
			api({ bestPriceForDay, fareLadder }),
			{ price: 0, intervals: [interval([covered])] },
			{ options, compareFirstClass: true },
		)

		expect(await screen.findByText('Aufpreis zum D-Ticket')).toBeTruthy()
		expect(screen.getAllByText('12,90 \u20ac').length).toBeGreaterThan(0)
		expect(fareLadder).toHaveBeenCalledTimes(1)
	})
})

describe('DB-listed operator and class details', () => {
	const provider = {
		id: 'flix', name: 'FlixTrain',
		serves: () => ({ providerId: 'flix' }),
		blocks: () => null,
		matchesLeg: (candidate: Leg) => candidate.operator === 'FlixTrain',
		day: vi.fn(async () => []),
		bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' as const }),
	}

	it('waits for additional return departures before declaring the day empty', async () => {
		let finish!: (trips: OperatorTrip[]) => void
		const pending = new Promise<OperatorTrip[]>(resolve => { finish = resolve })
		await renderPicker(api(), { intervals: [] }, {
			operators: [{ ...provider, day: () => pending }], notBefore: '2026-08-20T12:00:00Z',
		})
		expect(screen.queryByText(/Keine passende Verbindung nach der Ankunft/)).toBeNull()
		await act(async () => { finish([]) })
		expect(screen.getByText(/Keine passende Verbindung nach der Ankunft/)).toBeTruthy()
	})

	it('excludes early direct-provider returns from the list and filter count', async () => {
		const ride: OperatorTrip = {
			id: 'early', providerId: 'flix', operator: 'FlixTrain',
			departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z',
			durationMs: 4 * 3600_000, price: 19.99, changes: 0,
			departureStation: 'Koeln Hbf', arrivalStation: 'Hamburg Hbf',
			departureStopId: 'koeln', arrivalStopId: 'hamburg',
		}
		const late = {
			...ride, id: 'late', departure: '2026-08-20T18:00:00Z', arrival: '2026-08-20T22:00:00Z', price: 49.99,
		}
		const onSelectTrip = vi.fn()
		await renderPicker(api(), { intervals: [] }, {
			operators: [{ ...provider, day: vi.fn(async () => [ride, late]) }],
			notBefore: '2026-08-20T12:00:00Z', onSelectTrip, onFilters: vi.fn(),
		})
		await waitFor(() => expect(screen.getByText('49,99 \u20ac')).toBeTruthy())
		expect(screen.queryByText('19,99 \u20ac')).toBeNull()
		expect(screen.getByText(/1 Verbindung · 2\. Klasse/)).toBeTruthy()
		await userEvent.click(screen.getByRole('button', { name: 'W\u00e4hlen' }))
		expect(onSelectTrip).toHaveBeenCalledWith(late)
		await userEvent.click(screen.getByRole('button', { name: /Filter/ }))
		expect(screen.getByRole('button', { name: '1 Verbindung zeigen' })).toBeTruthy()
	})

	it('removes a DB-listed FlixTrain connection when FlixTrain is switched off', async () => {
		const dbListedFlix = connection({
			price: 29.99,
			legs: [{ ...leg({ line: 'FLX 30' }), operator: 'FlixTrain' } as Leg],
		})

		await renderPicker(
			api(),
			{ intervals: [interval([dbListedFlix])] },
			{ operators: [provider], filters: { ...noFilters(), hiddenOperators: ['flix'] } },
		)

		expect(screen.queryByText('29,99 \u20ac')).toBeNull()
		expect(screen.getByText(/Keine Verbindung passt zu den Filtern/)).toBeTruthy()
	})

	const directLeg = makeLeg({
		line: 'FLX 1237', category: 'FLX', number: '1237', operator: 'FlixTrain',
		from: 'Berlin Hbf', to: 'Heidelberg Hbf', fromExtId: '8011160', toExtId: '8000156',
		departure: '2026-12-14T13:52:00', arrival: '2026-12-14T18:57:00',
	})
	const directTrip = makeOperatorTrip({
		id: 'matched-flix', providerId: 'flix', operator: 'FlixTrain', price: 43.38,
		departure: '2026-12-14T13:52:00+01:00', arrival: '2026-12-14T18:57:00+01:00',
		departureStation: directLeg.from, arrivalStation: directLeg.to,
		departureStopId: 'berlin-hbf', arrivalStopId: 'heidelberg-hbf',
		flixTrain: { trainNumber: null },
	})
	const listedDirect = (price: number | null): Connection => connection({
		price, legs: [directLeg],
		departure: directLeg.departure, arrival: directLeg.arrival,
	})
	const directCell = (connections: Connection[]): Partial<CalendarCell> => ({
		isoDay: '2026-12-14', intervals: [{ ...interval(connections), from: directLeg.departure, to: directLeg.arrival }],
	})

	it.each([null, 43.38, 29.99])('keeps one selectable direct train and both seller quotes (DB price %s)', async price => {
		const onSelect = vi.fn()
		const onSelectTrip = vi.fn()
		const db = listedDirect(price)
		await renderPicker(api(), directCell([db, db]), {
			operators: [{ ...provider, day: async () => [directTrip] }],
			onSelect, onSelectTrip,
		})

		expect(screen.getAllByRole('button', { name: 'W\u00e4hlen' })).toHaveLength(1)
		await userEvent.click(screen.getByRole('button', { name: 'W\u00e4hlen' }))
		expect(onSelect).toHaveBeenLastCalledWith({ ...db, matchedFlix: directTrip })
		expect(onSelectTrip).not.toHaveBeenCalled()
		expect(screen.getByText(/1 Verbindung · 2\. Klasse/)).toBeTruthy()
	})

	it.each([
		{ departureStation: 'Berlin S\u00fcdkreuz' }, { arrivalStopId: '' },
		{ arrival: '2026-12-14T18:58:00+01:00' },
		{ changes: 1 }, { flixTrain: { trainNumber: '9999' } }, { operator: 'nationalexpress' },
	])('keeps a different train separate (%j)', async mismatch => {
		await renderPicker(api(), directCell([listedDirect(29.99)]), {
			operators: [{ ...provider, day: async () => [{ ...directTrip, ...mismatch }] }],
		})
		expect(screen.getAllByRole('button', { name: 'W\u00e4hlen' })).toHaveLength(2)
	})

	it('keeps multiple same-time trains separate when Flix omits the train number', async () => {
		const db = listedDirect(43.38)
		const other = { ...db, legs: [{ ...directLeg, line: 'FLX 9999', number: '9999' }] }
		await renderPicker(api(), directCell([db, other]), {
			operators: [{ ...provider, day: async () => [directTrip] }],
		})
		expect(screen.getAllByRole('button', { name: 'W\u00e4hlen' })).toHaveLength(3)
	})

	it('drops a vanished Flix quote without carrying a paid total into the old DB train', async () => {
		const db = { ...listedDirect(null), fareQuotedPrice: 43.38 }
		const client = api()
		const onSelect = vi.fn()
		const chosen = { ...db, matchedFlix: directTrip }
		const view = await renderPicker(client, directCell([db]), {
			operators: [{ ...provider, day: async () => [directTrip] }],
			selected: chosen, onSelect,
		})
		expect(screen.getByText('43,38 \u20ac')).toBeTruthy()
		view.rerender(pickerElement(client, directCell([db]), {
			operators: [{ ...provider, day: async () => [] }],
			selected: chosen, onSelect,
		}))
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(db))
		expect(screen.queryByText('43,38 \u20ac')).toBeNull()
		expect(screen.getByText('Preis offen')).toBeTruthy()
	})

	it('removes direct and mixed Flix journeys but keeps the DB train when Flix is hidden', async () => {
		const direct = listedDirect(null)
		const ice = connection({ price: 64.99, legs: [makeLeg({ line: 'ICE 1097' })] })
		const mixed = { ...direct, fareQuotedPrice: 61.37, changes: 1, legs: [directLeg, ...ice.legs] }
		const hidden = { ...noFilters(), hiddenOperators: ['flix'] }
		const day = vi.fn(async () => [directTrip])
		await renderPicker(api(), directCell([direct, mixed, ice]), { operators: [{ ...provider, day }], filters: hidden })
		expect(day).not.toHaveBeenCalled()
		expect(screen.queryByText('FLX 1237')).toBeNull()
		expect(screen.getByText('ICE 1097')).toBeTruthy()
		expect(screen.getAllByRole('button', { name: 'W\u00e4hlen' })).toHaveLength(1)
	})

	it('keeps an unconfirmed mixed DB journey selectable for inspection only', async () => {
		const mixed = connection({
			price: null, fareQuotedPrice: 67.37, changes: 1,
			legs: [directLeg, makeLeg({ line: 'ICE 1097' })], firstClass: true,
			departure: directLeg.departure, arrival: '2026-12-14T19:52:00+01:00',
		})
		const onSelect = vi.fn()
		await renderPicker(api(), directCell([mixed]), {
			onSelect, options: { ...defaultFareOptions(), firstClass: true },
		})
		expect(onSelect).not.toHaveBeenCalled()
		await userEvent.click(screen.getByRole('button', { name: 'W\u00e4hlen' }))
		expect(onSelect).toHaveBeenLastCalledWith(mixed)
	})

	it('measures a provider saving against the cheapest COMPLETE DB fare, never a partial one', async () => {
		// Recorded 2026-09-02, Coburg -> Berlin Suedkreuz: DB's cheapest row was an
		// ICE plus a FlixTrain leg DB does not sell ("ab 30,99", teilpreis), and the
		// Flix row underneath claimed to be 3,01 EUR cheaper than that half-price.
		const partial = connection({
			price: 30.99, changes: 1, hasPartialPrice: true,
			legs: [leg({ line: 'ICE 1206' }), leg({ line: 'FLX 1240', operator: 'FlixTrain' })],
		})
		const complete = connection({ price: 33.99, changes: 1, legs: [leg({ line: 'RE 4929' }), leg({ line: 'ICE 500' })] })
		const withChange = {
			...provider,
			day: vi.fn(async () => [{
				id: 'flix-change', providerId: 'flix', operator: 'DB Regio + FlixTrain',
				departure: '2026-08-20T07:27:00Z', arrival: '2026-08-20T11:53:00Z',
				durationMs: 4 * 3600_000 + 26 * 60_000, price: 27.98, changes: 1,
				departureStation: 'Koeln Hbf', arrivalStation: 'Hamburg Hbf',
				departureStopId: 'koeln', arrivalStopId: 'hamburg',
			}]),
		}

		await renderPicker(
			api(),
			{ intervals: [interval([partial, complete])] },
			{ operators: [withChange] },
		)
		await waitFor(() => expect(withChange.day).toHaveBeenCalled())

		expect(await screen.findByText(/6,01 \u20ac g\u00fcnstiger als DB/)).toBeTruthy()
		expect(screen.queryByText(/3,01 \u20ac g\u00fcnstiger als DB/)).toBeNull()
	})

	it('keeps a DB row when a foreign shop rediscovers the same journey', async () => {
		const dbJourney = connection({ price: 29.99 })
		const sellerTrip: OperatorTrip = {
			id: 'mav-same', providerId: 'mav', operator: 'DB Fernverkehr',
			departure: dbJourney.departure, arrival: dbJourney.arrival,
			durationMs: dbJourney.durationMs, price: 19.99, changes: dbJourney.changes,
			departureStation: dbJourney.legs[0]!.from,
			arrivalStation: dbJourney.legs.at(-1)!.to,
			departureStopId: 'muenchen', arrivalStopId: 'berlin',
		}
		const sellerProvider: OperatorProvider = {
			id: 'mav', name: 'M\u00c1V', role: 'journey-seller',
			surfaces: { dayList: true, calendar: false, background: false },
			serves: () => ({ providerId: 'mav' }), blocks: () => null,
			matchesLeg: () => true,
			day: vi.fn(async () => [sellerTrip]),
			bookingLink: () => ({ href: 'bahnsparer-seller://open', precision: 'fare' }),
		}

		await renderPicker(
			api(), { intervals: [interval([dbJourney])] }, { operators: [sellerProvider] },
		)
		await waitFor(() => expect(sellerProvider.day).toHaveBeenCalled())

		expect(screen.getByText('29,99 \u20ac')).toBeTruthy()
		expect(screen.queryByText('19,99 \u20ac')).toBeNull()
		expect(screen.queryByText('M\u00c1V')).toBeNull()
		expect(screen.getAllByRole('button', { name: 'W\u00e4hlen' })).toHaveLength(1)
	})

	it('switching off a foreign journey seller never hides the DB journey', async () => {
		const dbJourney = connection({ price: 29.99 })
		const sellerProvider: OperatorProvider = {
			id: 'mav', name: 'M\u00c1V', role: 'journey-seller',
			surfaces: { dayList: true, calendar: false, background: false },
			serves: () => ({ providerId: 'mav' }), blocks: () => null,
			matchesLeg: () => true,
			day: vi.fn(async () => []),
			bookingLink: () => ({ href: '', precision: 'fare' }),
		}

		await renderPicker(
			api(), { intervals: [interval([dbJourney])] }, {
				operators: [sellerProvider],
				filters: { ...noFilters(), hiddenOperators: ['mav'] },
			},
		)

		expect(screen.getByText('29,99 \u20ac')).toBeTruthy()
		expect(sellerProvider.day).not.toHaveBeenCalled()
	})

	it('names the priced class on every train and calls out a train limited to second class', async () => {
		const pricedFirstClass = connection({
			firstClass: true,
			legs: [
				{ ...leg({ line: 'ICE 1' }), firstClassUnavailable: false } as Leg,
				{ ...leg({ line: 'S 1' }), firstClassUnavailable: true } as Leg,
			],
		})

		await renderPicker(
			api(),
			{ intervals: [interval([pricedFirstClass])] },
			{ options: { ...defaultFareOptions(), firstClass: true } },
		)
		await userEvent.click(screen.getByRole('button', { name: 'Details anzeigen' }))

		expect(screen.getByText('Preis 1. Klasse')).toBeTruthy()
		expect(screen.getByText('Zug nur 2. Klasse')).toBeTruthy()
	})
})

describe('watching one travel day', () => {
	// Only the day. The watch it creates has no price limit at all, so there is
	// no fare for this panel to hand over and seed one with.
	it('offers the day, and hands back the day', async () => {
		const user = userEvent.setup()
		const onWatchDay = vi.fn()
		await renderPicker(api(), {}, { onWatchDay })
		await user.click(screen.getByRole('button', { name: 'Preis f\u00fcr diesen Tag beobachten' }))
		expect(onWatchDay).toHaveBeenCalledWith('2026-08-20')
	})

	it('does not offer to watch a day that is already watched', async () => {
		await renderPicker(api(), {}, { watched: true })
		expect(screen.queryByRole('button', { name: 'Preis f\u00fcr diesen Tag beobachten' })).toBeNull()
		expect(screen.getByText(/Dieser Tag wird beobachtet/)).toBeTruthy()
	})

	// The card below the flow already offers exactly this for a named day, and
	// for a round trip it offers both named days in one tap.
	it('withholds the offer for a day the search itself named', async () => {
		await renderPicker(api(), {}, { offerWatch: false })
		expect(screen.queryByRole('button', { name: 'Preis f\u00fcr diesen Tag beobachten' })).toBeNull()
	})
})

describe('a day restored from the cache', () => {
	it('shows a loading state while its connection list is still missing', async () => {
		const pending = new Promise<Awaited<ReturnType<DbApi['bestPriceForDay']>>>(() => {})
		const client = api({ bestPriceForDay: vi.fn(() => pending) })
		await renderPicker(client, { fromCache: true, intervals: [{ ...interval([]), connections: [] }] })

		expect(screen.getByRole('status').textContent).toContain('Verbindungen werden geladen')
		expect(screen.queryByText('Keine Verbindung passt zu den Filtern.')).toBeNull()
	})

	it('loads its connections on open, because the summary kept none', async () => {
		const client = api()
		await renderPicker(client, { fromCache: true, intervals: [{ ...interval([]), connections: [] }] })
		await waitFor(() => expect(client.bestPriceForDay).toHaveBeenCalledTimes(1))
		expect(await screen.findByText('40,00 €')).toBeTruthy()
	})

	it('does not request anything for a day the scan already filled in', async () => {
		const client = api()
		await renderPicker(client)
		expect(client.bestPriceForDay).not.toHaveBeenCalled()
	})
})

/**
 * Which train the day opens on.
 *
 * The grid answered "what does this day cost" and the cheapest fare is its
 * honest headline. This list answers "which train do I take", and there the
 * cheapest is regularly three changes and two hours worse than a train that
 * costs the same or a couple of euro more. The rule lives in `recommend.ts`;
 * what is tested here is that the list acts on it AND stays honest about the
 * cheapest fare, which is what the traveller came for.
 */
describe('the connection the day opens on', () => {
	const slowCheap = connection({
		departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T14:00:00Z',
		durationMs: 8 * 3600_000, changes: 2, price: 30, refreshToken: 'slow',
	})
	const fastDirect = connection({
		departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T14:00:00Z',
		durationMs: 5 * 3600_000, changes: 0, price: 32, refreshToken: 'fast',
	})
	const shownPriceOrder = (): number[] =>
		[...document.querySelectorAll<HTMLElement>('ul.connections > li.connection .connection-price')]
			.map(element => Number(element.textContent?.replace(/[^\d,]/g, '').replace(',', '.')))

	it('chooses the better journey rather than the cheapest fare', async () => {
		const onSelect = vi.fn()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { onSelect })
		expect(onSelect).toHaveBeenCalledWith(fastDirect)
	})

	it('names the current sort on one menu button and lists every sort, explained, in a sheet', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { selected: fastDirect })

		const menu = screen.getByRole('button', { name: /Sortiert nach Empfohlen/ })
		expect(menu.getAttribute('aria-haspopup')).toBe('dialog')
		// Nothing but the menu and the filter before the sheet opens.
		expect(screen.queryByRole('button', { name: 'Sicherer Anschluss' })).toBeNull()

		await user.click(menu)
		const sheet = screen.getByRole('dialog', { name: 'Sortieren' })
		const options = within(sheet).getAllByRole('radio')
		// Four primary decisions first; the six special-purpose orders disclose below.
		expect(options.map(option => option.textContent)).toEqual([
			'EmpfohlenPreis, Fahrzeit und Zuverl\u00e4ssigkeit zusammen',
			'G\u00fcnstigniedrigster Preis zuerst',
			'Schnellk\u00fcrzeste Fahrzeit zuerst',
			'Zuverl\u00e4ssigP\u00fcnktlichkeit, Ausf\u00e4lle und Anschl\u00fcsse zusammen',
			'Flexpreisflexibles Ticket zuerst \u2013 eine Preisabfrage je Zug',
			'Fr\u00fchfr\u00fcheste Abfahrt zuerst',
			'Sp\u00e4tsp\u00e4teste Abfahrt zuerst',
			'P\u00fcnktlicher Zugbeste historische P\u00fcnktlichkeit zuerst',
			'Sicherer Anschlussh\u00f6chste Anschlusschance, k\u00fcrzeste Wartezeit',
			'Wenig ausgelastetleerste Z\u00fcge zuerst',
		])
		const more = within(sheet).getByRole('group', { name: 'Weitere Sortierungen' })
		expect(within(more).getAllByRole('radio').map(option => option.querySelector('strong')?.textContent ?? ''))
			.toEqual(['Flexpreis', 'Fr\u00fch', 'Sp\u00e4t', 'P\u00fcnktlicher Zug', 'Sicherer Anschluss', 'Wenig ausgelastet'])
		expect(within(sheet).getByRole('radio', { name: /Empfohlen/ }).getAttribute('aria-checked')).toBe('true')
		await user.click(within(sheet).getByRole('button', { name: 'Schlie\u00dfen' }))

		// Every option owns a real state transition. This catches a label that was
		// added to the sheet but never wired to the list, not only a missing label.
		for (const label of [
			'G\u00fcnstig', 'Flexpreis', 'Schnell', 'Fr\u00fch', 'Sp\u00e4t', 'Zuverl\u00e4ssig', 'P\u00fcnktlicher Zug',
			'Sicherer Anschluss', 'Wenig ausgelastet', 'Empfohlen',
		]) {
			await chooseSort(user, label)
			expect(screen.queryByRole('dialog', { name: 'Sortieren' })).toBeNull()
			expect(screen.getByRole('button', { name: new RegExp(`Sortiert nach ${label}$`) })).toBeTruthy()

			await user.click(screen.getByRole('button', { name: /Sortiert nach/ }))
			const openSheet = screen.getByRole('dialog', { name: 'Sortieren' })
			const selected = within(openSheet).getAllByRole('radio').find(option =>
				option.querySelector('strong')?.textContent === label)
			expect(selected?.getAttribute('aria-checked')).toBe('true')
			await user.click(within(openSheet).getByRole('button', { name: 'Schlie\u00dfen' }))
		}
	})

	// Play review (1.16.2): the cheapest FLEXIBLE ticket of the day. One recon
	// request per visible row, the Flexpreis on the anchor, the Sparpreis
	// marks off; a train without a Flexpreis keeps its Sparpreis and says so.
	it('sorts by the Flexpreis from each row\'s fare ladder and shows it on the anchor', async () => {
		const user = userEvent.setup()
		const ladder = (flex: number | null) => [
			{ name: 'Super Sparpreis', firstClass: false, price: 20, conditions: [], partial: false,
				requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false },
			...(flex === null ? [] : [{ name: 'Flexpreis', firstClass: false, price: flex, conditions: [], partial: false,
				requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false }]),
		]
		const slow = { ...slowCheap, refreshToken: 'flex-slow' }
		const fast = { ...fastDirect, refreshToken: 'flex-fast' }
		const fareLadder = vi.fn(async (token: string) => (token === 'flex-slow' ? ladder(95) : ladder(72)))
		await renderPicker(api({ fareLadder }), { intervals: [interval([slow, fast])] }, { selected: fast })
		const prices = (): string[] =>
			[...document.querySelectorAll('ul.connections > li.connection .connection-price')].map(node => node.textContent ?? '')

		await chooseSort(user, 'Flexpreis')
		await waitFor(() => expect(fareLadder).toHaveBeenCalledTimes(2))
		// The 72 EUR Flexpreis (fastDirect) leads the 95 EUR one (slowCheap),
		// although the Sparpreis order is the reverse.
		await waitFor(() => expect(prices()).toEqual(['72,00 €', '95,00 €']))
		expect(screen.getAllByText('Flexpreis', { selector: '.best-mark' })).toHaveLength(2)
		expect(screen.queryByText('G\u00fcnstigste')).toBeNull()

		await chooseSort(user, 'G\u00fcnstig')
		expect(prices()).toEqual(['30,00 €', '32,00 €'])
		expect(fareLadder).toHaveBeenCalledTimes(2)
	})

	it('keeps the Sparpreis anchor for a train DB sells no Flexpreis for', async () => {
		const user = userEvent.setup()
		const fareLadder = vi.fn(async () => [{
			name: 'Super Sparpreis', firstClass: false, price: 20, conditions: [], partial: false,
			requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
		}])
		await renderPicker(api({ fareLadder }), { intervals: [interval([slowCheap, fastDirect])] }, {})
		await chooseSort(user, 'Flexpreis')
		await waitFor(() => expect(fareLadder).toHaveBeenCalledTimes(2))
		// One note per row that has a ladder without a Flexpreis; a row whose own
		// note (recommendation, upgrade) takes the slot keeps that instead.
		await waitFor(() => expect(screen.getAllByText(/kein Flexpreis f\u00fcr diesen Zug/).length).toBeGreaterThanOrEqual(1))
		expect(screen.queryByText('Flexpreis', { selector: '.best-mark' })).toBeNull()
	})

	it('orders by recommendation first and switches to the cheapest on request', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { selected: fastDirect })
		const firstPrice = (): string | null =>
			document.querySelector('ul.connections > li.connection .connection-price')?.textContent ?? null

		expect(firstPrice()).toContain('32,00')
		await chooseSort(user, 'G\u00fcnstig')
		expect(firstPrice()).toContain('30,00')
		await chooseSort(user, 'Schnell')
		expect(firstPrice()).toContain('32,00')
	})

	it('sorts each connection once by the reliability shown on its row', async () => {
		const user = userEvent.setup()
		const reliable = connection({
			departure: '2026-08-20T06:00:00Z',
			arrival: '2026-08-20T10:00:00Z',
			price: 50,
			refreshToken: 'reliable',
			legs: [leg({
				from: 'A', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
				departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z',
			})],
		})
		const lessReliable = connection({
			departure: '2026-08-20T08:00:00Z',
			arrival: '2026-08-20T12:00:00Z',
			price: 40,
			refreshToken: 'less-reliable',
			legs: [leg({
				from: 'A', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
				product: 'REGIONAL', category: 'RE', number: '4711', line: 'RE 4711',
				departure: '2026-08-20T08:00:00Z', arrival: '2026-08-20T12:00:00Z',
			})],
		})
		const repeatedInterval: FareInterval = {
			...interval([reliable]),
			from: '2026-08-20T07:00:00',
			to: '2026-08-20T14:00:00',
			price: reliable.price,
			isBest: false,
		}

		await renderPicker(api(), {
			intervals: [interval([lessReliable, reliable]), repeatedInterval],
		})
		await chooseSort(user, 'Zuverl\u00e4ssig')

		const rows = [...document.querySelectorAll<HTMLElement>('ul.connections > li.connection')]
		const percentages = rows.map(row => Number(
			/\d+/.exec(row.querySelector('.connection-reliability')?.textContent ?? '')?.[0],
		))
		expect(rows).toHaveLength(2)
		expect(percentages).toEqual([...percentages].sort((left, right) => right - left))
	})

	it('wires the occupancy order to the load shown on each row', async () => {
		const user = userEvent.setup()
		const empty = connection({
			departure: '2026-08-20T06:00:00Z', price: 60, refreshToken: 'empty',
			occupancy: { first: 2, second: 1 },
		})
		const busy = connection({
			departure: '2026-08-20T07:00:00Z', price: 40, refreshToken: 'busy',
			occupancy: { first: 2, second: 3 },
		})
		const unknown = connection({
			departure: '2026-08-20T08:00:00Z', price: 30, refreshToken: 'unknown-load',
			occupancy: null,
		})

		await renderPicker(api(), { intervals: [interval([busy, unknown, empty])] })
		await chooseSort(user, 'Wenig ausgelastet')

		expect(shownPriceOrder()).toEqual([60, 40, 30])
	})

	it('breaks an equal connection chance by the actual gaps between legs', async () => {
		const user = userEvent.setup()
		const changing = (price: number, gapMinutes: number): Connection => connection({
			departure: '2026-08-20T06:00:00Z',
			arrival: '2026-08-20T10:00:00Z',
			durationMs: 4 * 3600_000,
			changes: 1,
			price,
			refreshToken: `wait-${gapMinutes}`,
			legs: [
				leg({
					from: 'A', to: 'X', departure: '2026-08-20T06:00:00Z',
					arrival: '2026-08-20T07:00:00Z',
				}),
				leg({
					from: 'X', to: 'B',
					departure: new Date(Date.parse('2026-08-20T07:00:00Z') + gapMinutes * 60_000).toISOString(),
					arrival: '2026-08-20T10:00:00Z',
				}),
			],
		})
		const direct = connection({
			departure: '2026-08-20T05:00:00Z', price: 70, refreshToken: 'wait-direct',
		})

		await renderPicker(api(), {
			intervals: [interval([changing(30, 84), direct, changing(50, 12)])],
		})
		// No station here carries a delay record, so every chance is unknown and
		// the waiting time decides: direct, 12 min, 84 min.
		await chooseSort(user, 'Sicherer Anschluss')

		expect(shownPriceOrder()).toEqual([70, 50, 30])
	})

	it('wires historical punctuality to the same records the details show', async () => {
		const user = userEvent.setup()
		const withArrivalRecord = (
			price: number,
			departureHour: number,
			over: Partial<Leg>,
		): Connection => {
			const departure = `2026-08-20T${String(departureHour).padStart(2, '0')}:00:00Z`
			const arrival = `2026-08-20T${String(departureHour + 4).padStart(2, '0')}:00:00Z`
			return connection({
				departure,
				arrival,
				price,
				refreshToken: `punctual-${price}`,
				legs: [leg({
					from: 'A', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
					departure,
					arrival,
					...over,
				})],
			})
		}
		const train = withArrivalRecord(10, 1, {})
		const regional = withArrivalRecord(20, 2, {
			line: 'RE 4711', product: 'REGIONAL', category: 'RE', number: '4711',
		})
		const unknown = withArrivalRecord(30, 3, { toExtId: '8000999' })

		await renderPicker(api(), { intervals: [interval([unknown, regional, train])] })
		await chooseSort(user, 'P\u00fcnktlicher Zug')

		expect(shownPriceOrder()).toEqual([10, 20, 30])
	})

	it('wires the safe-connection order to direct, measured and unknown connections', async () => {
		const user = userEvent.setup()
		const changing = (
			price: number,
			departureHour: number,
			stationId: string,
		): Connection => connection({
			departure: `2026-08-20T${String(departureHour).padStart(2, '0')}:00:00Z`,
			arrival: '2026-08-20T12:00:00Z',
			durationMs: 4 * 3600_000,
			changes: 1,
			price,
			refreshToken: `transfer-${price}`,
			legs: [
				leg({
					from: 'A', to: 'M\u00fcnchen Hbf', toExtId: stationId,
					departure: `2026-08-20T${String(departureHour).padStart(2, '0')}:00:00Z`,
					arrival: '2026-08-20T08:00:00Z',
				}),
				leg({
					from: 'M\u00fcnchen Hbf', fromExtId: stationId, to: 'B',
					departure: '2026-08-20T08:15:00Z', arrival: '2026-08-20T12:00:00Z',
				}),
			],
		})
		const direct = connection({
			departure: '2026-08-20T06:00:00Z', price: 70, refreshToken: 'transfer-direct',
		})

		await renderPicker(api(), {
			intervals: [interval([
				changing(90, 5, '8000999'), changing(80, 4, '8000261'), direct,
			])],
		})
		await chooseSort(user, 'Sicherer Anschluss')

		expect(shownPriceOrder()).toEqual([70, 80, 90])
	})

	it('says what the swap cost and what it bought', async () => {
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { selected: fastDirect })
		expect(screen.getByText('2,00 € mehr, dafür ohne Umstieg und 3:00 h kürzer.')).toBeTruthy()
	})

	// The traveller came here for the cheapest fare. Preselecting something else
	// is only defensible while that fare stays labelled and one tap away.
	it('keeps the cheapest fare labelled', async () => {
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { selected: fastDirect })
		// The cheapest is marked by the best-of chip now, not a sentence.
		expect(screen.getByText('Günstigste')).toBeTruthy()
		expect(screen.getAllByText('Schnellste')).toHaveLength(1)
	})

	it('lets one tap take the cheapest fare instead', async () => {
		const onSelect = vi.fn()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { selected: fastDirect, onSelect })
		const rows = screen.getAllByRole('button', { name: 'Wählen' })
		await userEvent.click(rows[0])
		expect(onSelect).toHaveBeenCalledWith(slowCheap)
	})

	it('explains nothing when the cheapest fare is also the best journey', async () => {
		const dearSlow = connection({ durationMs: 9 * 3600_000, changes: 3, price: 90, refreshToken: 'dear' })
		await renderPicker(api(), { intervals: [interval([slowCheap, dearSlow])] }, { selected: slowCheap })
		expect(screen.queryByText(/dafür/)).toBeNull()
		// No swap, so no compromise chip either - the cheapest simply is the best.
		expect(screen.queryByText('Bester Kompromiss')).toBeNull()
	})
})

/**
 * Where competing operators sit under a sort they carry no data for.
 *
 * Occupancy, waiting time and punctuality are DB figures; ranking a FlixTrain
 * row by one would invent a position. Under those sorts the trips follow the
 * DB rows, and the line says WHY - naming the operator and the missing data,
 * not a vague "andere Anbieter".
 */
describe('competing operators under a sort they cannot answer', () => {
	const flixTrip = makeOperatorTrip({
		id: 'flix-1', providerId: 'flixtrain', operator: 'FlixTrain',
		departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T11:00:00Z',
		durationMs: 4 * 3600_000, price: 10, changes: 0,
		departureStation: 'Koeln Hbf', arrivalStation: 'Hamburg Hbf',
		departureStopId: 'koeln', arrivalStopId: 'hamburg',
	})
	const provider = makeOperatorProvider({
		id: 'flixtrain', name: 'FlixTrain',
		day: vi.fn<OperatorProvider['day']>(async () => [flixTrip]),
		bookingLink: vi.fn<OperatorProvider['bookingLink']>(
			() => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' })),
	})

	it('names the operator and the data the sort is missing', async () => {
		await renderPicker(api(), {}, { operators: [provider] })
		await screen.findByText('FlixTrain')
		expect(screen.getByText(/FlixTrain steht ohne P\u00fcnktlichkeits- und Auslastungsdaten am Ende/)).toBeTruthy()
		expect(screen.getByText(/Pünktlichkeits- und Auslastungsdaten/)).toBeTruthy()
	})

	it('withdraws the line under a sort both sides can answer', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), {}, { operators: [provider] })
		await screen.findByText('FlixTrain')
		await chooseSort(user, 'G\u00fcnstig')
		expect(screen.queryByText(/steht am Ende/)).toBeNull()
	})

	it('shows the booking provider first when the operating brand differs', async () => {
		const partnerProvider = {
			...provider,
			day: vi.fn(async () => [{ ...flixTrip, operator: 'nationalexpress' }]),
		}
		await renderPicker(api(), {}, { operators: [partnerProvider] })

		const tag = await screen.findByText('FlixTrain')
		const row = tag.closest('li')
		expect(tag.classList.contains('operator-tag')).toBe(true)
		expect(row?.textContent).toContain('f\u00e4hrt als nationalexpress')
	})

	it('shows only facts the operator actually supplies', async () => {
		await renderPicker(api(), {}, { operators: [provider] })

		const tag = await screen.findByText('FlixTrain')
		const row = tag.closest('li') as HTMLElement
		expect(within(row).queryByRole('group', { name: 'Verbindungswerte' })).toBeNull()
		expect(row.textContent).not.toContain('nicht verf\u00fcgbar')
		expect(row.textContent).toContain('Direkt')
	})

	it('labels converted operator fares as approximate and keeps their original currency', async () => {
		const approximateProvider = {
			...provider,
			id: 'snalltaget',
			name: 'Sn\u00e4llt\u00e5get',
			day: vi.fn(async () => [{
				...flixTrip,
				id: 'snalltaget-1',
				providerId: 'snalltaget',
				operator: 'Sn\u00e4llt\u00e5get',
				price: 45.03,
				originalPrice: { amount: 499, currency: 'SEK' },
				priceApproximation: {
					source: 'ECB' as const,
					observedOn: '2026-08-24',
					unitsPerEuro: 11.08,
					cardOrIssuerFxFeesExcluded: true as const,
				},
			}]),
		}
		await renderPicker(api(), {}, { operators: [approximateProvider] })

		const tag = await screen.findByText('Sn\u00e4llt\u00e5get')
		const row = tag.closest('li') as HTMLElement
		expect(row.textContent).toContain('ca. 45,03 \u20ac')
		expect(row.textContent).toContain('499 SEK')
		expect(row.textContent).toContain('EZB-Kurs vom Montag, 24. August')
	})
})

/**
 * The Zug step's upper section, redesigned 2026-08-20 (Claude Design revision).
 *
 * The day heading carries the two quiet actions - Filter with its count, and
 * Tag ändern - the active filters read as one caption line under the sort
 * chips, and the list states its own size and class. Everything the traveller
 * needs to trust the list is above the first row.
 */
describe('the Zug step header and its filter line', () => {
	const slowCheap = connection({
		departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T14:00:00Z',
		durationMs: 8 * 3600_000, changes: 2, price: 30, refreshToken: 'slow',
	})
	const fastDirect = connection({
		departure: '2026-08-20T09:00:00Z', arrival: '2026-08-20T14:00:00Z',
		durationMs: 5 * 3600_000, changes: 0, price: 32, refreshToken: 'fast',
	})
	const sixHours: FareFilters = { ...noFilters(), maxDurationHours: 6 }

	it('names the day and hands Tag ändern back to the flow', async () => {
		const onEditDay = vi.fn()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, { onEditDay })
		expect(screen.getByRole('heading', { name: 'Do, 20. Aug.' })).toBeTruthy()
		await userEvent.click(screen.getByRole('button', { name: 'Tag ändern' }))
		expect(onEditDay).toHaveBeenCalled()
	})

	it('counts the active filters on the Filter action and opens the sheet', async () => {
		const user = userEvent.setup()
		const onFilters = vi.fn()
		await renderPicker(
			api(), { intervals: [interval([slowCheap, fastDirect])] },
			{ filters: sixHours, onFilters },
		)
		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		const dialog = screen.getByRole('dialog', { name: 'Filter' })
		expect(dialog).not.toBeNull()
		expect(within(dialog as HTMLElement).getByText('Standards legst du im Profil fest.')).toBeTruthy()
		// The sheet answers with the list it produces, not a bare "Fertig" - and
		// the count follows the DRAFT: a reset offers both trains before it is
		// applied, and the list changes only on that primary.
		expect(within(dialog as HTMLElement).getByRole('button', { name: '1 Verbindung zeigen' })).toBeTruthy()
		await user.click(within(dialog as HTMLElement).getByRole('button', { name: 'Zurücksetzen' }))
		expect(onFilters).not.toHaveBeenCalled()
		await user.click(within(dialog as HTMLElement).getByRole('button', { name: '2 Verbindungen zeigen' }))
		expect(onFilters).toHaveBeenCalledWith(noFilters())
	})

	it('blocks applying a reversed arrival window', async () => {
		const user = userEvent.setup()
		const onFilters = vi.fn()
		await renderPicker(
			api(), { intervals: [interval([slowCheap, fastDirect])] },
			{ filters: noFilters(), onFilters },
		)
		await user.click(screen.getByRole('button', { name: 'Filter' }))
		const dialog = screen.getByRole('dialog', { name: 'Filter' })
		const from = within(dialog).getByLabelText('Ankunft fr\u00fchestens')
		const to = within(dialog).getByLabelText('Ankunft sp\u00e4testens')
		fireEvent.change(from, { target: { value: '20:00' } })
		fireEvent.blur(from)
		fireEvent.change(to, { target: { value: '14:00' } })
		fireEvent.blur(to)
		expect(within(dialog).getByRole('alert').textContent).toContain('Bis')
		expect((within(dialog).getByRole('button', { name: /Verbindungen zeigen/ }) as HTMLButtonElement).disabled).toBe(true)
		expect(onFilters).not.toHaveBeenCalled()
	})

	// Max, 2026-09-08: the same question as on the Reisende sheet - the X on a
	// changed draft asks, an unchanged one just closes.
	it('asks before dropping changed filters, and applies them when answered so', async () => {
		const user = userEvent.setup()
		const onFilters = vi.fn()
		await renderPicker(
			api(), { intervals: [interval([slowCheap, fastDirect])] },
			{ filters: sixHours, onFilters },
		)
		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		await user.click(screen.getByRole('button', { name: 'Schließen' }))
		expect(screen.queryByRole('dialog', { name: 'Filter anwenden?' })).toBeNull()
		expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull()

		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		const dialog = screen.getByRole('dialog', { name: 'Filter' })
		await user.click(within(dialog as HTMLElement).getByRole('button', { name: 'Zurücksetzen' }))
		await user.click(within(dialog as HTMLElement).getByRole('button', { name: 'Schließen' }))
		const question = screen.getByRole('dialog', { name: 'Filter anwenden?' })
		await user.click(within(question).getByRole('button', { name: 'Verwerfen' }))
		expect(onFilters).not.toHaveBeenCalled()
		expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull()

		await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
		await user.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Zurücksetzen' }))
		await user.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Schließen' }))
		await user.click(within(screen.getByRole('dialog', { name: 'Filter anwenden?' }))
			.getByRole('button', { name: '2 Verbindungen zeigen' }))
		expect(onFilters).toHaveBeenCalledWith(noFilters())
	})

	it('states size, class and what the filters hid in one line', async () => {
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, {})
		expect(screen.getByText(/2 Verbindungen · 2\. Klasse/)).toBeTruthy()

		cleanup()
		await renderPicker(
			api(), { intervals: [interval([slowCheap, fastDirect])] },
			{ filters: sixHours, onFilters: vi.fn() },
		)
		// What the filters left, as one honest line, and the dropped one as a chip.
		expect(screen.getByText(/1 von 2 Verbindungen · 2\. Klasse/)).toBeTruthy()
		expect(screen.getByRole('button', { name: 'höchstens 6 h entfernen' })).toBeTruthy()
	})

	it('names the picked time window on its reset action', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, {})
		const strip = screen.getByRole('group', { name: 'Preise nach Tageszeit' })
		const chip = within(strip).getAllByRole('button')[0]
		const label = chip.querySelector('.caption')?.textContent ?? ''
		await user.click(chip)
		const reset = screen.getByRole('button', { name: `Nur ${label} Uhr · zurücksetzen` })
		await user.click(reset)
		expect(screen.queryByRole('button', { name: /Uhr · zurücksetzen/ })).toBeNull()
	})

	/*
	 * Play review, 1.15.0: "Oben werden Zeitslots mit Preisen angezeigt. Wenn ich
	 * auf einen klicke, passiert nichts."
	 *
	 * The chip is labelled with a range and used to filter on its start alone, so
	 * every later departure stayed and the earliest chip changed nothing at all.
	 * The shipped window here is 00-07; only the 06:00 departure belongs to it.
	 */
	const listedPrices = (): number[] =>
		[...document.querySelectorAll<HTMLElement>('ul.connections > li.connection .connection-price')]
			.map(element => Number(element.textContent?.replace(/[^\d,]/g, '').replace(',', '.')))

	it('narrows the list to the picked window, not to everything after it', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, {})
		expect(listedPrices()).toContain(32)

		const strip = screen.getByRole('group', { name: 'Preise nach Tageszeit' })
		await user.click(within(strip).getAllByRole('button')[0] as HTMLElement)

		expect(listedPrices()).toEqual([30])
	})

	it('recommends a connection inside the picked window', async () => {
		const user = userEvent.setup()
		await renderPicker(api(), { intervals: [interval([slowCheap, fastDirect])] }, {})
		// Empfohlen leads with the fast direct train, which departs outside the
		// window - pinned above a narrowed list it reads as a broken filter.
		expect(listedPrices()[0]).toBe(32)

		const strip = screen.getByRole('group', { name: 'Preise nach Tageszeit' })
		await user.click(within(strip).getAllByRole('button')[0] as HTMLElement)

		expect(listedPrices()[0]).toBe(30)
	})

	it('lists every connection of the day without a fold', async () => {
		const many = Array.from({ length: 14 }, (_, index) => connection({
			departure: `2026-08-20T0${Math.floor(index / 6)}:${String((index % 6) * 10).padStart(2, '0')}:00Z`,
			refreshToken: `many-${index}`,
		}))
		await renderPicker(api(), { intervals: [interval(many)] }, {})
		expect(screen.getAllByRole('button', { name: 'Wählen' })).toHaveLength(14)
		expect(screen.queryByRole('button', { name: /weitere Verbindungen anzeigen/ })).toBeNull()
	})
})

describe('fares DB delivers only on request', () => {
	// Measured 2026-09-07, Stuttgart Hbf -> Zagreb: the night train EN 40237
	// arrives in the day response without a fare and recon prices it afterwards.
	const nightTrain = () => connection({
		departure: '2026-08-20T18:31:00Z',
		arrival: '2026-08-21T08:30:00Z',
		durationMs: 14 * 3600_000,
		price: null,
		refreshToken: 'night',
		legs: [leg({
			line: 'EN 40237', product: 'IR', category: 'EN', number: '40237',
			from: 'A', to: 'B', departure: '2026-08-20T18:31:00Z', arrival: '2026-08-21T08:30:00Z',
		})],
	})
	const sparschiene = {
		name: 'Sparschiene', firstClass: false, price: 49.9, conditions: ['Zugbindung'],
		partial: false, requiresSecondClassTicket: false, bahncardSaving: null, isBahnCardOffer: false,
	}

	it('lists the unpriced train and prices it through recon', async () => {
		let answer: (offers: Awaited<ReturnType<DbApi['fareLadder']>>) => void = () => {}
		const fareLadder = vi.fn<DbApi['fareLadder']>(() => new Promise(resolve => {
			answer = resolve
		}))

		await renderPicker(api({ fareLadder }), { intervals: [interval([connection(), nightTrain()])] })

		// The row is there from the first paint, waiting with its action.
		expect(screen.getByText('20:31')).toBeTruthy()
		expect(screen.getByText('Preis wird geprüft')).toBeTruthy()
		expect((screen.getByRole('button', { name: 'Wird geprüft' }) as HTMLButtonElement).disabled).toBe(true)
		expect(fareLadder).toHaveBeenCalledTimes(1)
		expect(fareLadder.mock.calls[0]?.[0]).toBe('night')
		expect(fareLadder.mock.calls[0]?.[2]).toMatchObject({ firstClass: false })

		await act(async () => { answer([sparschiene]) })

		expect(await screen.findByText('49,90 €')).toBeTruthy()
		expect(screen.queryByText('Preis wird geprüft')).toBeNull()
		expect(screen.getAllByRole('button', { name: 'Wählen' })).toHaveLength(2)
		// The day's fare stays the cheapest; the night train does not win by default.
		expect(screen.getByText('40,00 €')).toBeTruthy()
	})

	it('drops the train once DB has no whole ticket for it', async () => {
		const fareLadder = vi.fn(async () => [])

		await renderPicker(api({ fareLadder }), { intervals: [interval([connection(), nightTrain()])] })

		await waitFor(() => expect(screen.queryByText('Preis wird geprüft')).toBeNull())
		expect(screen.queryByText('20:31')).toBeNull()
		expect(fareLadder).toHaveBeenCalledTimes(1)
		expect(screen.getAllByRole('button', { name: 'Wählen' })).toHaveLength(1)
	})
})

describe('Deutschlandticket rows under Empfohlen', () => {
	// Entwurf E6 (2026-09-07): the paid long-distance trains lead, the slow
	// covered chains close the list as one named group, quickest first.
	const chain = (line: string, departure: string, hours: number): Connection => {
		const arrival = new Date(Date.parse(departure) + hours * 3600_000).toISOString().replace('.000Z', 'Z')
		return connection({
			price: null,
			departure,
			arrival,
			durationMs: hours * 3600_000,
			changes: 2,
			refreshToken: `chain-${line}`,
			legs: [leg({
				line, product: 'REGIONAL', category: 'RE', number: line.slice(3),
				from: 'A', to: 'B', departure, arrival,
			})],
		})
	}

	it('lets the paid trains lead and closes the list with the slow free chains as one group', async () => {
		const ice = connection({
			price: 49.99,
			departure: '2026-08-20T07:00:00Z',
			arrival: '2026-08-20T11:00:00Z',
			refreshToken: 'ice',
			legs: [leg({
				line: 'ICE 1004', product: 'ICE', category: 'ICE', number: '1004',
				from: 'A', to: 'B', departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T11:00:00Z',
			})],
		})
		const quick = chain('RE 1', '2026-08-20T05:00:00Z', 6.5)
		const slow = chain('RE 3', '2026-08-20T06:00:00Z', 7.5)
		const client = api({
			bestPriceForDay: vi.fn(async (_from, _to, isoDay, options) => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [interval(options.deutschlandTicketOnly ? [slow, quick] : [ice])],
			})),
		})
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({ ...traveller, deutschlandTicket: true }))

		await renderPicker(client, { intervals: [interval([ice])] }, { options })

		await screen.findByText(/Mit deinem Deutschlandticket/)
		const rows = [...document.querySelectorAll('ul.connections > li')].map(row => row.textContent ?? '')
		expect(rows[0]).toContain('ICE 1004')
		expect(rows[1]).toContain('Mit deinem Deutschlandticket')
		expect(rows[1]).toContain('Nahverkehr, deutlich länger')
		expect(rows[2]).toContain('RE 1')
		expect(rows[3]).toContain('RE 3')
		expect(rows).toHaveLength(4)
		// The recommendation names its trade against the ticket, and the
		// quickest free chain keeps the cheapest mark.
		expect(screen.getByText(/mehr als mit deinem Deutschlandticket/)).toBeTruthy()
		expect(rows[2]).toContain('Günstigste')
	})
})

it('an automatically completed fare keeps priority over an unconfirmed cheaper-looking supplement', async () => {
	const verified = connection({ price: 30.89, fareQuotedPrice: 12.9, firstClass: true,
		firstClassFareChecked: true, refreshToken: 'verified-regional',
		legs: [leg({ product: 'REGIONAL', line: 'RE 1' })] })
	const unknown = connection({ price: null, fareQuotedPrice: 12.9, firstClass: true,
		firstClassFareChecked: true, refreshToken: 'unknown-regional',
		departure: '2026-08-20T07:00:00Z', arrival: '2026-08-20T10:00:00Z',
		legs: [leg({ product: 'REGIONAL', line: 'RE 2' })] })
	const fareLadder = vi.fn(async (_token, _at, options) => [{
		name: options.firstClass ? 'NRWupgrade1.KlasseFahrt' : 'EinzelTicket',
		price: options.firstClass ? 12.9 : 17.99, firstClass: options.firstClass,
		conditions: [], partial: false, requiresSecondClassTicket: options.firstClass,
		bahncardSaving: null, isBahnCardOffer: false,
	}])
	const onSelect = vi.fn()
	await renderPicker(api({ fareLadder }), { price: 30.89, firstClassFareChecked: true,
		intervals: [interval([verified, unknown])] },
		{ options: { ...defaultFareOptions(), firstClass: true }, onSelect })
	await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
		refreshToken: 'verified-regional', price: 30.89,
	})))
	expect(fareLadder.mock.calls.every(call => call[0] === 'verified-regional')).toBe(true)
})


it('adopts the calendar tariff and base-ticket proof without another provider request', async () => {
	const options = { ...defaultFareOptions(), firstClass: true }
	const verified = connection({ price: 30.89, fareQuotedPrice: 12.9, firstClass: true,
		firstClassFareChecked: true, refreshToken: 'calendar-proven',
		legs: [leg({ product: 'REGIONAL', line: 'RE 1' })] })
	const fareLadder = vi.fn(async (_token, _at, query) => [{
		name: query.firstClass ? 'NRWupgrade1.KlasseFahrt' : 'EinzelTicket',
		price: query.firstClass ? 12.9 : 17.99, firstClass: query.firstClass,
		conditions: [], partial: false, requiresSecondClassTicket: query.firstClass,
		bahncardSaving: null, isBahnCardOffer: false,
	}])
	const client = api({ fareLadder })
	await cachedFareLadder(client, verified.refreshToken as string, verified.departure, options)
	await cachedFareLadder(client, verified.refreshToken as string, verified.departure, { ...options, firstClass: false })
	await renderPicker(client, { price: 30.89, firstClassFareChecked: true,
		intervals: [interval([verified])] }, { options })
	await waitFor(() => expect(screen.getByText('1. Klasse gesamt')).toBeTruthy())
	expect(fareLadder).toHaveBeenCalledTimes(2)
})
