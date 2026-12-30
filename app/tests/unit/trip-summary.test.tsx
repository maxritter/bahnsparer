import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CHECK_DEADLINE_MS, TripSummary, type SummaryLeg } from '../../src/components/TripSummary.js'
import { LegCard } from '../../src/components/TripSummaryLegCard.js'
import { VouchersContext } from '../../src/components/VoucherContext.js'
import type { DbVoucher } from '../../src/lib/voucher.js'
import { NamedDayWatch, type WatchDay } from '../../src/components/WatchCta.js'
import { loadDelayTable } from '../../src/lib/delay-table.js'
import { trackingKey } from '../../src/lib/journeys.js'
import { loadScoreModel } from '../../src/lib/score.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { OperatorProvider } from '../../src/lib/operators.js'
import type { ReservationProviderRegistry } from '../../src/lib/reservation-provider-registry.js'
import type { ReservationProvider } from '../../src/lib/reservation-providers.js'
import type { SellerQuoteRegistry } from '../../src/lib/seller-registry.js'
import type { SellerFareQuote, SellerQuoteProvider } from '../../src/lib/seller-quotes.js'
import { resolveCorridor } from '../../src/lib/flix-route.js'
import {
	defaultFareOptions,
	type Connection, type FareOptions, type Leg, type Station, type Stopover, type Traveller,
} from '../../src/lib/types.js'
import { makeConnection, makeDbApi, makeLeg, makeVendoApi } from '../support/factories.js'

const { openShareSheet } = vi.hoisted(() => ({
	openShareSheet: vi.fn<typeof import('../../src/lib/share.js').openShareSheet>(async () => 'shared' as const),
}))

vi.mock('../../src/lib/share.js', async () => {
	const actual = await vi.importActual<typeof import('../../src/lib/share.js')>('../../src/lib/share.js')
	return { ...actual, openShareSheet }
})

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

const KOELN = station('Koeln Hbf')
const HAMBURG = station('Hamburg Hbf')

const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	// German station ids by default: DB names every stop it returns, and a
	// Deutschlandticket is only confirmed for a journey that stays in Germany.
	from: 'Koeln Hbf', fromExtId: '8000207',
	...over,
})

const connection = (over: Partial<Connection> = {}): Connection => makeConnection({
	legs: [leg()],
	...over,
})

const stop = (name: string): Stopover =>
	({ id: `lid-${name}`, extId: name, name, arrival: '2026-08-20T08:00:00Z', departure: '2026-08-20T08:05:00Z' })

const outboundLeg = (over: Partial<SummaryLeg> = {}): SummaryLeg => ({
	key: 'outbound',
	origin: KOELN,
	destination: HAMBURG,
	isoDay: '2026-08-20',
	connection: connection(),
	dayPrice: 40,
	...over,
})

const inboundLeg = (over: Partial<SummaryLeg> = {}): SummaryLeg => ({
	key: 'inbound',
	origin: HAMBURG,
	destination: KOELN,
	isoDay: '2026-08-25',
	connection: connection({
		departure: '2026-08-25T14:00:00Z',
		arrival: '2026-08-25T18:00:00Z',
		price: 30,
	}),
	dayPrice: 30,
	...over,
})

const api = (over: Partial<DbApi> = {}): DbApi => ({
	...makeDbApi({
		locations: vi.fn<DbApi['locations']>(),
		bestPriceForDay: vi.fn<DbApi['bestPriceForDay']>(),
		journeysAt: vi.fn<DbApi['journeysAt']>(async () => []),
		fareLadder: vi.fn<DbApi['fareLadder']>(async () => []),
	}),
	...over,
})

/**
 * A Flix client that would fail loudly if anything called it.
 *
 * The stations in this file carry no coordinates, so the route gate resolves
 * nothing and the comparison never runs - which is exactly the guarantee worth
 * asserting rather than assuming. `flixCheckSuite` below uses real ones.
 */
const noFlix = (): OperatorProvider[] => []
const noReservationProviders = (): ReservationProviderRegistry => ({
	providers: [],
	currencyConverter: { toEuro: async () => null },
})

const renderSummary = async (
	legs: SummaryLeg[],
	client: DbApi = api(),
	nights: number | null = 5,
	flixClient: OperatorProvider[] = noFlix(),
	ownsDeutschlandTicket = false,
	reservationRegistry: ReservationProviderRegistry = noReservationProviders(),
	sellerRegistry?: SellerQuoteRegistry,
	travellers?: Traveller[],
	searchOptions: Partial<FareOptions> = {},
	vouchers: DbVoucher[] = [],
) => {
	const options = { ...defaultFareOptions(), ...searchOptions }
	if (ownsDeutschlandTicket) {
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
	}
	if (travellers) options.travellers = travellers
	const rendered = render(
		<VouchersContext.Provider value={vouchers}>
			<TripSummary
				legs={legs}
				api={client}
				vendoApi={makeVendoApi()}
				operators={flixClient}
				hiddenOperators={[]}
				reservationRegistry={reservationRegistry}
				sellerRegistry={sellerRegistry}
				options={options}
				ownsDeutschlandTicket={ownsDeutschlandTicket}
				nights={nights}
				onEdit={vi.fn()}
			/>
		</VouchersContext.Provider>,
	)
	await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })
	return rendered
}

const href = (name: RegExp): string =>
	screen.getByRole('link', { name }).getAttribute('href') as string

const openDetails = async (index = 0): Promise<void> => {
	const controls = screen.getAllByRole('button').filter(button => button.hasAttribute('aria-expanded'))
	const control = controls[index]
	if (!control) throw new Error(`Missing details control at index ${index}`)
	if (control.getAttribute('aria-expanded') !== 'true') await userEvent.click(control)
}

it('does not hold independent split pricing behind a slow operator response', async () => {
	let finishOperator = () => {}
	const waiting = new Promise<[]>(resolve => { finishOperator = () => resolve([]) })
	const provider: OperatorProvider = {
		id: 'slow', name: 'Slow operator', serves: () => ({ providerId: 'slow' }),
		blocks: () => null, day: vi.fn(async () => waiting),
		bookingLink: () => ({ href: 'https://example.invalid/', precision: 'route-day' }),
	}
	const client = api()
	try {
		await renderSummary([outboundLeg({ connection: connection({ stopovers: [stop('Middle')] }) })], client, null, [provider])
		await waitFor(() => expect(provider.day).toHaveBeenCalledTimes(1))
		await waitFor(() => expect(vi.mocked(client.journeysAt).mock.calls.some(([from, to]) =>
			from === 'lid-Middle' || to === 'lid-Middle')).toBe(true))
	} finally {
		await act(async () => { finishOperator(); await waiting })
	}
})

/**
 * The complaint this answers: the traveller could book one leg from the list and
 * had to start again for the other. Both shapes are offered here because DB
 * sells a return as two independent Sparpreise either way.
 */
describe('booking the trip', () => {
	it('automatically finds and re-quotes seller splits even when no seller supports the through route', async () => {
		const open = vi.fn(async () => undefined)
		const quote = vi.fn<SellerQuoteProvider['quotes']>(async request => ({
			kind: 'success', quotes: [{
				id: 'segment-fare', providerId: 'segments', seller: { id: 'segments', name: 'Segmentshop' },
				operators: [{ id: 'rail', name: 'Rail' }], fareName: 'Saver',
				quotedFor: request, itinerary: request.itinerary, total: { amount: 10, currency: 'EUR' },
				completeness: { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'none', requiredAddOns: 'none' },
				terms: { trainBinding: 'bound', validity: { kind: 'itinerary' }, refund: 'not-permitted', exchange: 'not-permitted', seatReservation: 'not-included', localTransit: 'not-included' },
				discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
				booking: { href: `bahnsparer-seller://open?state=${request.origin.displayName}`, precision: 'fare' },
			}],
		}))
		const sellerRegistry: SellerQuoteRegistry = {
			providers: [{
				id: 'segments', name: 'Segmentshop',
				blocks: request => request.origin.displayName === 'Hannover Hbf' || request.destination.displayName === 'Hannover Hbf'
					? null : { code: 'route', reason: null },
				quotes: quote,
			}],
			aliases: () => [], checkout: { open }, rates: {} as SellerQuoteRegistry['rates'],
		}
		await renderSummary([outboundLeg({ connection: connection({ stopovers: [stop('Hannover Hbf')] }) })],
			api(), null, noFlix(), false, noReservationProviders(), sellerRegistry)
		const splitSummary = await screen.findByText(/2 Tickets.*20,00/)
		const splitDetails = splitSummary.closest('details') as HTMLDetailsElement
		expect(splitDetails.open).toBe(false)
		await userEvent.click(splitDetails.querySelector('summary')!)
		const button = await screen.findByRole('button', { name: /Bei Segmentshop buchen: Ticket 1/ })
		expect(document.querySelector('.split-head')?.textContent).toContain('20,00')
		expect(quote).toHaveBeenCalledTimes(2)
		await userEvent.click(button)
		await waitFor(() => expect(open).toHaveBeenCalledWith('bahnsparer-seller://open?state=Koeln Hbf'))
		expect(quote).toHaveBeenCalledTimes(3)
	})

	/*
	 * Play, 1.16.2, one star: "Ich habe eine Strecke mit der DB-App verglichen...
	 * Damals habe ich fuer eine Person inklusive Fahrrad 30,00 EUR bezahlt."
	 *
	 * "Fahrrad mitnehmen" is a search option - it asks DB for connections that
	 * carry a bicycle, and DB then quotes the passengers. The total never held a
	 * Fahrradkarte and never said so, so the traveller compared two different
	 * things. The caveat belongs on the line that makes the price claim.
	 */
	it('says the bicycle ticket is not in the total whenever a bicycle is searched', async () => {
		await renderSummary(
			[outboundLeg()], api(), 5, noFlix(), false,
			noReservationProviders(), undefined, undefined, { bikeCarriage: true },
		)
		expect(document.querySelector('.trip-total')?.textContent).toContain('ohne Fahrradkarte')
	})

	it('books both legs through one link, each opening on its chosen train', async () => {
		await renderSummary([outboundLeg(), inboundLeg()])
		// The class is said once, under the total - never per row (2026-08 design).
		expect(document.querySelector('.trip-total')?.textContent).toContain('2. Klasse')
		expect(document.querySelector('.trip-total')?.textContent).not.toContain('Fahrradkarte')
		expect(document.querySelectorAll('.travel-class-tag')).toHaveLength(0)
		const both = href(/^Bei bahn\.de buchen/)
		// 06:00 UTC on 20 August is 08:00 Berlin, and bahn.de reads `hd` and `rd`
		// as local German wall-clock time - a UTC instant lands two hours off.
		expect(both).toContain('hd=2026-08-20T08:00:00')
		// The return's OWN departure, not midnight: that is the difference between
		// landing on the train the traveller chose and landing on a day list.
		expect(both).toContain('rd=2026-08-25T16:00:00')
		expect(both).toContain('bp=false')
	})

	it('also books each direction on its own, without the other leg', async () => {
		await renderSummary([outboundLeg(), inboundLeg()])
		const out = href(/Nur Hinfahrt buchen/)
		expect(out).toContain('hd=2026-08-20T08:00:00')
		expect(out).not.toContain('rd=')

		const back = href(/Nur Rückfahrt buchen/)
		expect(back).toContain('hd=2026-08-25T16:00:00')
		expect(back).toContain('so=Hamburg%20Hbf')
		expect(back).not.toContain('rd=')
	})

	it('offers the single-direction bookings as one quiet text row under the combined booking', async () => {
		await renderSummary([outboundLeg(), inboundLeg()])
		const out = screen.getByRole('link', { name: /Nur Hinfahrt buchen/ })
		const back = screen.getByRole('link', { name: /Nur R\u00fcckfahrt buchen/ })
		// Visible text is the direction only; the row is a sentence, not two
		// more buttons competing with "Bei bahn.de buchen".
		expect(out.textContent).toBe('Hinfahrt')
		expect(back.textContent).toBe('R\u00fcckfahrt')
		expect(out.classList.contains('book')).toBe(false)
		// One caption line closes the sticky foot: the single directions, then
		// the truth line (2026-09 design, 2b).
		expect(out.closest('p')?.textContent).toMatch(/^Oder nur Hinfahrt · Rückfahrt\. Preise unverbindlich, gebucht wird bei der DB\.$/)
	})

	it('hides the combined link when the directions use different classes', async () => {
		await renderSummary([
			outboundLeg({ connection: connection({ firstClass: true }) }),
			inboundLeg(),
		])

		expect(screen.queryByRole('link', { name: /Hin- und R\u00fcckfahrt zusammen buchen/ })).toBeNull()
		expect(screen.getByText(/Hin- und R\u00fcckfahrt haben verschiedene Klassen/)).toBeTruthy()
		expect(screen.getByText('Buche jede Richtung einzeln:')).toBeTruthy()
		expect(href(/Nur Hinfahrt buchen/)).toContain('kl=1')
		expect(href(/Nur R\u00fcckfahrt buchen/)).toContain('kl=2')
	})

	/**
	 * `d` is one flag for the whole link. A direct outbound paired with a
	 * one-change return would filter the return the traveller picked out of its
	 * own booking link.
	 */
	it('does not restrict the combined link to direct trains unless both are', async () => {
		const withChange = inboundLeg({
			connection: connection({
				departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z', price: 30, changes: 1,
			}),
		})
		await renderSummary([outboundLeg(), withChange])
		expect(href(/^Bei bahn\.de buchen/)).toContain('d=false')
		// On its own the outbound is still direct, and the flag ranks it first.
		expect(href(/Nur Hinfahrt buchen/)).toContain('d=true')
	})

	/**
	 * The trap a second station opens.
	 *
	 * Cheapest outbound to one station plus cheapest return from the other
	 * strands the traveller wherever they did not arrive - and `so`/`zo` are ONE
	 * pair for the whole combined link, exactly like `d` and `kl`, so no single
	 * link can express it. The leg-by-leg links beside it are what books such a
	 * trip, and this notice is what puts that in words.
	 */
	it('hides the combined link when the directions use different stations', async () => {
		const LUENEBURG = station('L\u00fcneburg')
		// The leg already carries the station its chosen connection was priced
		// for - TripFlow resolves that from `Connection.endpoints`, so every
		// consumer here (link, split check, tracking) sees one truth.
		const back = inboundLeg({ origin: LUENEBURG })
		await renderSummary([outboundLeg(), back])

		expect(screen.getByText(/Ankunft in Hamburg Hbf, R\u00fcckfahrt ab L\u00fcneburg/)).toBeTruthy()
		expect(screen.queryByRole('link', { name: /Hin- und R\u00fcckfahrt zusammen buchen/ })).toBeNull()
		expect(screen.getByText('Buche jede Richtung einzeln:')).toBeTruthy()
		// The return's own link goes to the station its connection was priced for,
		// not to the one the search named.
		expect(href(/Nur Rückfahrt buchen/)).toContain('so=L%C3%BCneburg')
		expect(href(/Nur Hinfahrt buchen/)).toContain('zo=Hamburg%20Hbf')
	})

	/** One station both ways is the ordinary case and says nothing extra. */
	it('stays silent when both directions use the station the search named', async () => {
		await renderSummary([outboundLeg(), inboundLeg()])
		expect(screen.queryByText(/Beide Richtungen einzeln buchen/)).toBeNull()
		expect(screen.getByRole('link', { name: /^Bei bahn\.de buchen/ })).toBeTruthy()
	})

	it('books a one-way trip with a single link and offers no leg buttons', async () => {
		await renderSummary([outboundLeg()], api(), null)
		expect(href(/^Bei bahn\.de buchen/)).toContain('hd=2026-08-20T08:00:00')
		expect(screen.queryByRole('link', { name: /Nur Hinfahrt/ })).toBeNull()
	})
})

/**
 * A second-class search can end on a first-class connection - the comparison row
 * offers exactly one per day, and the booking link already reads `kl` off the
 * CONNECTION rather than off the search (`legHref`). The overview has to say the
 * same thing: measured in the browser 2026-08-23 it labelled a chosen 49,99 EUR
 * first-class ICE "2. Klasse" while sending the traveller to a `kl=1` checkout.
 */
describe('the class the overview reports', () => {
	const firstClassChoice = () => outboundLeg({
		connection: connection({ price: 49.99, firstClass: true }),
		dayPrice: 39.99,
	})

	it('names the class of the chosen connection, not the class searched', async () => {
		await renderSummary([firstClassChoice()])

		const row = document.querySelector('li.connection') as HTMLElement
		expect(within(row).getByText('1. Klasse')).toBeTruthy()
		expect(within(row).queryByText('2. Klasse')).toBeNull()
	})

	it('names the searched class once, under the total, for an ordinary choice', async () => {
		await renderSummary([outboundLeg()])

		const row = document.querySelector('li.connection') as HTMLElement
		expect(within(row).queryByText('2. Klasse')).toBeNull()
		expect(document.querySelector('.trip-total')?.textContent).toContain('1 Erwachsener · 2. Klasse')
	})

	it('shares a booking link for the chosen class', async () => {
		openShareSheet.mockClear()
		await renderSummary([firstClassChoice()])

		await userEvent.click(screen.getByRole('button', { name: 'Verbindung teilen' }))
		await waitFor(() => expect(openShareSheet).toHaveBeenCalledOnce())
		const target = openShareSheet.mock.calls[0]?.[0]
		const booked = target ? new URL(target.url).searchParams.get('book') : null
		expect(booked).toContain('kl=1')
	})

	it('prices split tickets in the chosen class', async () => {
		const client = api({ journeysAt: vi.fn(async () => []) })
		const chosen = firstClassChoice()
		chosen.connection = connection({
			...chosen.connection,
			firstClass: true,
			stopovers: [stop('Hannover')],
		})
		await renderSummary([chosen], client)
		await openDetails()

		let ordinary: Array<ReturnType<typeof defaultFareOptions>> = []
		await waitFor(() => {
			ordinary = (client.journeysAt as ReturnType<typeof vi.fn>).mock.calls
				.map(call => call[3] as ReturnType<typeof defaultFareOptions>)
				.filter(callOptions => !callOptions.deutschlandTicketOnly)
			expect(ordinary.length).toBeGreaterThan(0)
		})
		expect(ordinary.length).toBeGreaterThan(0)
		expect(ordinary.every(callOptions => callOptions.firstClass === true)).toBe(true)
	})
})

describe('what the trip costs', () => {
	it('adds the two chosen fares up', async () => {
		await renderSummary([outboundLeg(), inboundLeg()])
		expect(screen.getByText('70,00 €')).toBeTruthy()
		expect(screen.getByText('Gesamt')).toBeTruthy()
	})

	it('uses the exact selected Deutschlandticket fare in the trip total', async () => {
		const chosen = outboundLeg({
			connection: connection({
				legs: [leg({
					line: 'IC 1184', product: 'EC_IC', category: 'IC', number: '1184',
				})],
			}),
		})
		const regionalAlias = {
			...chosen.connection!,
			price: null,
			legs: chosen.connection!.legs.map(part => ({
				...part, line: 'RE 51184', product: 'REGIONAL',
			})),
		}
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [regionalAlias] : []),
		})
		await renderSummary([chosen], client, null, noFlix(), true)
		expect(document.querySelector('.trip-total-value')?.textContent).toBe('0,00 \u20ac')
		await openDetails()
		await waitFor(() => expect(document.querySelector('.trip-total-value')?.textContent).toBe('0,00 \u20ac'))
		expect(screen.getByText('Preis mit D-Ticket')).toBeTruthy()
		expect(client.journeysAt).toHaveBeenCalledWith(
			chosen.origin.id,
			chosen.destination.id,
			chosen.connection!.departure,
			expect.objectContaining({ deutschlandTicketOnly: true }),
		)
	})

	it('restores the regular fare when an impossible covered ICE reaches the summary', async () => {
		const chosen = outboundLeg({
			connection: connection({
				price: 0,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: 40,
			}),
		})
		await renderSummary([chosen], api(), null, noFlix(), true)

		expect(document.querySelector('.trip-total-value')?.textContent).toBe('40,00 \u20ac')
		expect(screen.queryByText('0,00 \u20ac')).toBeNull()
		expect(screen.queryByText(/mit D-Ticket/i)).toBeNull()
	})

	/**
	 * Measured on Berlin -> Muenchen via Leipzig: a 39,99 EUR partial against a
	 * 63,99 EUR through fare. Adding a partial fare into a figure labelled
	 * "Gesamt" is how a fare app quietly lies.
	 */
	it('will not call a sum containing a partial fare the total', async () => {
		const partial = outboundLeg({
			connection: connection({ hasPartialPrice: true, price: 40 }),
		})
		await renderSummary([partial, inboundLeg()])
		expect(screen.queryByText('Gesamt')).toBeNull()
		expect(screen.getByText('Summe')).toBeTruthy()
		expect(screen.getByText(/nicht der Gesamtpreis/)).toBeTruthy()
	})
})

describe('the decision hierarchy', () => {
	it('compares exact alternative sellers automatically without a comparison button', async () => {
		const quote = vi.fn(async (request: Parameters<SellerQuoteProvider['quotes']>[0]) => {
			const offer: SellerFareQuote = {
				id: 'pkp-exact', providerId: 'pkp', seller: { id: 'pkp', name: 'PKP Intercity' },
				operators: [{ id: 'pkp', name: 'PKP Intercity' }],
				fareName: 'Super Promo International',
				quotedFor: {
					origin: request.origin, destination: request.destination,
					isoDay: request.isoDay, travelClass: request.travelClass,
				},
				itinerary: request.itinerary,
				total: { amount: 30, currency: 'EUR' },
				completeness: {
					partyTotal: 'complete', itinerary: 'complete',
					requiredFees: 'included', requiredAddOns: 'none',
				},
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'not-permitted', exchange: 'not-permitted',
					seatReservation: 'included', localTransit: 'not-included',
				},
				discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
				booking: { href: 'https://ebilet.intercity.pl/exact', precision: 'fare' },
			}
			return { kind: 'success' as const, quotes: [offer] }
		})
		const provider: SellerQuoteProvider = {
			id: 'pkp', name: 'PKP Intercity', blocks: () => null, quotes: quote,
		}
		const sellers: SellerQuoteRegistry = {
			providers: [provider],
			aliases: (id, _name) => [`pkp:${id}`],
			rates: {
				rates: async () => ({
					kind: 'failure', failure: { code: 'network', retryable: true },
				}),
				toApproximateEur: async () => null,
				savingAgainstEuro: async () => null,
			},
			checkout: null,
		}
		const client = api({
			fareLadder: vi.fn(async () => [{
					name: 'Sparpreis Europa', firstClass: false, price: 40,
				conditions: ['Zugbindung'], partial: false, requiresSecondClassTicket: false,
				bahncardSaving: null, isBahnCardOffer: false,
			}]),
		})
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: KOELN.extId, toExtId: HAMBURG.extId })],
		}) })

		const rendered = await renderSummary(
			[chosen], client, null, noFlix(), false, noReservationProviders(), sellers,
		)

		await waitFor(() => expect(quote).toHaveBeenCalledTimes(1))
		expect(await screen.findByText('25 % g\u00fcnstiger bei PKP Intercity')).toBeTruthy()
		expect(document.querySelector('.seller-saving')?.textContent)
			.toMatch(/Daf\u00fcr:.*Nicht stornierbar.*Nicht umbuchbar/)
		// The row names the check; its caption carries the seller and the evidence.
		expect(screen.getByText('Ticket-Shops', { selector: '.check-label' })).toBeTruthy()
		expect(document.querySelector('.check-line.is-hit .check-note')?.textContent)
			.toMatch(/^PKP Intercity \u00b7 .*statt 40,00 \u20ac bei der DB \u00b7 /)
		expect(screen.getByRole('link', { name: 'Bei PKP Intercity buchen' }).getAttribute('href'))
			.toBe('https://ebilet.intercity.pl/exact')
		expect(document.querySelector('.trip-total')?.textContent).toMatch(/Preis.*30,00/)
		expect(screen.getByRole('link', { name: 'Bei bahn.de buchen' }).getAttribute('href'))
			.toContain('hd=2026-08-20T08:00:00')
		expect(screen.queryByRole('button', { name: /anbieter.*pr\u00fcfen/i })).toBeNull()

		rendered.unmount()
		await renderSummary(
			[chosen], client, null, noFlix(), false, noReservationProviders(), {
				...sellers, providers: [],
			},
		)
		expect(screen.queryByText(/Ticket-Shops/)).toBeNull()
		expect(screen.getByRole('link', { name: 'Bei bahn.de buchen' }).getAttribute('href'))
			.toContain('hd=2026-08-20T08:00:00')
	})

	it('refreshes a short-lived seller handoff when its checkout button is pressed', async () => {
		const open = vi.fn(async () => undefined)
		const quote = vi.fn(async (request: Parameters<SellerQuoteProvider['quotes']>[0]) => {
			const href = quote.mock.calls.length > 1
				? 'bahnsparer-seller://open?state=fresh-pkp'
				: 'bahnsparer-seller://open?state=initial-pkp'
			const offer: SellerFareQuote = {
				id: 'pkp-exact', providerId: 'pkp', seller: { id: 'pkp', name: 'PKP Intercity' },
				operators: [{ id: 'pkp', name: 'PKP Intercity' }],
				fareName: 'Super Promo International',
				quotedFor: {
					origin: request.origin, destination: request.destination,
					isoDay: request.isoDay, travelClass: request.travelClass,
				},
				itinerary: request.itinerary,
				total: { amount: 30, currency: 'EUR' },
				completeness: {
					partyTotal: 'complete', itinerary: 'complete',
					requiredFees: 'included', requiredAddOns: 'none',
				},
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'not-permitted', exchange: 'not-permitted',
					seatReservation: 'included', localTransit: 'not-included',
				},
				discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
				booking: { href, precision: 'fare' },
			}
			return { kind: 'success' as const, quotes: [offer] }
		})
		const sellers: SellerQuoteRegistry = {
			providers: [{ id: 'pkp', name: 'PKP Intercity', blocks: () => null, quotes: quote }],
			aliases: (id, _name) => [`pkp:${id}`],
			rates: {
				rates: async () => ({
					kind: 'failure', failure: { code: 'network', retryable: true },
				}),
				toApproximateEur: async () => null,
				savingAgainstEuro: async () => null,
			},
			checkout: { open },
		}
		const client = api({ fareLadder: vi.fn(async () => [{
			name: 'Sparpreis Europa', firstClass: false, price: 40,
			conditions: ['Zugbindung'], partial: false, requiresSecondClassTicket: false,
			bahncardSaving: null, isBahnCardOffer: false,
		}]) })
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: KOELN.extId, toExtId: HAMBURG.extId })],
		}) })

		await renderSummary(
			[chosen], client, null, noFlix(), false, noReservationProviders(), sellers,
		)
		await screen.findByText('25 % g\u00fcnstiger bei PKP Intercity')
		await userEvent.click(screen.getByRole('button', { name: 'Bei PKP Intercity buchen' }))

		expect(quote).toHaveBeenCalledTimes(2)
		await waitFor(() => expect(open).toHaveBeenCalledWith(
			'bahnsparer-seller://open?state=fresh-pkp',
		))
	})

	it('says so when the refresh behind a shop button no longer offers the fare', async () => {
		// Pixel 7a, 2026-09-18, Berlin -> Praha at CD: the tap re-asked the shop,
		// the shop could not prepare the booking, and the button vanished without
		// a word while the row still promised the saving.
		const open = vi.fn(async () => undefined)
		const quote = vi.fn(async (request: Parameters<SellerQuoteProvider['quotes']>[0]) => {
			if (quote.mock.calls.length > 1) return { kind: 'success' as const, quotes: [] }
			const offer: SellerFareQuote = {
				id: 'pkp-exact', providerId: 'pkp', seller: { id: 'pkp', name: 'PKP Intercity' },
				operators: [{ id: 'pkp', name: 'PKP Intercity' }],
				fareName: 'Super Promo International',
				quotedFor: {
					origin: request.origin, destination: request.destination,
					isoDay: request.isoDay, travelClass: request.travelClass,
				},
				itinerary: request.itinerary,
				total: { amount: 30, currency: 'EUR' },
				completeness: {
					partyTotal: 'complete', itinerary: 'complete',
					requiredFees: 'included', requiredAddOns: 'none',
				},
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'not-permitted', exchange: 'not-permitted',
					seatReservation: 'included', localTransit: 'not-included',
				},
				discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
				booking: { href: 'bahnsparer-seller://open?state=initial-pkp', precision: 'fare' },
			}
			return { kind: 'success' as const, quotes: [offer] }
		})
		const sellers: SellerQuoteRegistry = {
			providers: [{ id: 'pkp', name: 'PKP Intercity', blocks: () => null, quotes: quote }],
			aliases: (id, _name) => [`pkp:${id}`],
			rates: {
				rates: async () => ({
					kind: 'failure', failure: { code: 'network', retryable: true },
				}),
				toApproximateEur: async () => null,
				savingAgainstEuro: async () => null,
			},
			checkout: { open },
		}
		const client = api({ fareLadder: vi.fn(async () => [{
			name: 'Sparpreis Europa', firstClass: false, price: 40,
			conditions: ['Zugbindung'], partial: false, requiresSecondClassTicket: false,
			bahncardSaving: null, isBahnCardOffer: false,
		}]) })
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: KOELN.extId, toExtId: HAMBURG.extId })],
		}) })

		await renderSummary(
			[chosen], client, null, noFlix(), false, noReservationProviders(), sellers,
		)
		await screen.findByText('25 % günstiger bei PKP Intercity')
		await userEvent.click(screen.getByRole('button', { name: 'Bei PKP Intercity buchen' }))

		expect(await screen.findByText('Der vorbereitete Anbieter-Checkout konnte nicht geöffnet werden.')).toBeTruthy()
		expect(open).not.toHaveBeenCalled()
		expect(screen.queryByRole('button', { name: 'Bei PKP Intercity buchen' })).toBeNull()
		await waitFor(() => expect(screen.queryByText('25 % günstiger bei PKP Intercity')).toBeNull())
	})

	it('still compares the seat of the one ICE behind two regional legs', async () => {
		const chosen = outboundLeg({ connection: connection({
			changes: 2,
			legs: [
				leg({ line: 'RE 71', product: 'RE', category: 'RE', number: '71', from: 'Mindelheim', to: 'Augsburg Hbf', fromExtId: '8004009', toExtId: '8000013', departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T06:49:00Z' }),
				leg({ line: 'RB 13', product: 'RB', category: 'RB', number: '13', from: 'Augsburg Hbf', to: 'Ingolstadt Hbf', fromExtId: '8000013', toExtId: '8000183', departure: '2026-08-20T06:59:00Z', arrival: '2026-08-20T08:02:00Z' }),
				leg({ line: 'ICE 1000', number: '1000', from: 'Ingolstadt Hbf', to: 'Berlin Hbf', fromExtId: '8000183', toExtId: '8011160', departure: '2026-08-20T08:10:00Z', arrival: '2026-08-20T11:53:00Z' }),
			],
		}) })
		const client = api({ reservationPrice: vi.fn(async () => 5.5) })
		const quote = vi.fn<ReservationProvider['quote']>(async () => ({
			kind: 'available' as const,
			price: { amount: 74, currency: 'CZK' },
			booking: { url: 'https://www.cd.cz/', precision: 'fare' as const, automation: 'direct-link' as const },
		}))
		const registry: ReservationProviderRegistry = {
			providers: [{ id: 'cd', name: 'ČD', experimental: true, supports: () => true, quote }],
			currencyConverter: {
				toEuro: async () => ({
					amount: 74 / 24.1,
					rate: { currency: 'CZK', unitsPerEuro: 24.1, observedOn: '2026-08-24' },
				}),
			},
			checkout: { open: vi.fn() },
		}
		await renderSummary([chosen], client, null, noFlix(), false, registry)

		await waitFor(() => expect(document.querySelector('.check-saving')?.textContent).toBe('−2,43 €'))
		// A reservation is a separate purchase: its saving stays readable but not green (4b).
		expect(document.querySelector('.check-saving')?.classList.contains('is-plain')).toBe(true)
		// The card counts its answered checks once all have answered (1a).
		await waitFor(() => expect(document.querySelector('.trip-checks-count')?.textContent).toMatch(/^\d+ geprüft$/))
		expect(document.querySelector('.trip-checks-progress')).toBeNull()
		expect(screen.getByText('Sitzplatz', { selector: 'strong' })).toBeTruthy()
		expect(quote).toHaveBeenCalledTimes(1)
		expect(quote.mock.calls[0]?.[0]).toMatchObject({ train: { number: '1000', fromExtId: '8000183' } })
		// The note names the train the seat is for, because the row's connection
		// has two more trains that need none.
		expect(document.querySelector('.check-line.is-hit .check-note')?.textContent)
			.toMatch(/^ICE 1000 · ČD · ca\. 3,07 € statt 5,50 €$/)
	})

	it('automatically compares the live DB reservation fee with registered providers', async () => {
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		const client = api({ reservationPrice: vi.fn(async () => 5.5) })
		let finishCheckout: (() => void) | null = null
		const openCheckout = vi.fn(() => new Promise<void>(resolve => { finishCheckout = resolve }))
		const quote = vi.fn()
			.mockResolvedValueOnce({
				kind: 'available' as const,
				price: { amount: 74, currency: 'CZK' },
				booking: {
					url: 'bahnsparer-seller://open?state=initial-cd-reservation',
					precision: 'fare' as const,
					automation: 'same-origin-webview' as const,
				},
			})
			.mockResolvedValueOnce({
				kind: 'available' as const,
				price: { amount: 74, currency: 'CZK' },
				booking: {
					url: 'bahnsparer-seller://open?state=refreshed-cd-reservation',
					precision: 'fare' as const,
					automation: 'same-origin-webview' as const,
				},
			})
		const registry: ReservationProviderRegistry = {
			providers: [{
				id: 'cd', name: '\u010cD', experimental: true,
				supports: () => true,
				quote,
			}],
			currencyConverter: {
				toEuro: async () => ({
					amount: 74 / 24.1,
					rate: { currency: 'CZK', unitsPerEuro: 24.1, observedOn: '2026-08-24' },
				}),
			},
			checkout: { open: openCheckout },
		}
		await renderSummary([chosen], client, null, noFlix(), false, registry)

		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: /pr\u00fcfen/i })).toBeNull()
		// The row is the verdict in euro, its caption the euro evidence; the
		// foreign fee itself stays out of the collapsed row (Pixel review,
		// 2026-09-08). The open panel carries one primary and the DB
		// alternative as a text link (2b).
		await waitFor(() => expect(document.querySelector('.check-saving')?.textContent).toBe('\u22122,43 \u20ac'))
		expect(screen.getByText('Sitzplatz', { selector: 'strong' })).toBeTruthy()
		expect(document.querySelector('.check-line.is-hit .check-note')?.textContent)
			.toMatch(/^\u010cD \u00b7 ca\. 3,07 \u20ac statt 5,50 \u20ac$/)
		expect(document.querySelector('.check-line.is-hit .check-note')?.textContent).not.toMatch(/CZK/)
		expect(document.querySelector('.check-line.is-hit details')?.hasAttribute('open')).toBe(true)
		const saving = document.querySelector('.seat-reservation-saving') as HTMLElement
		expect(saving.textContent).not.toMatch(/74 CZK/)
		expect(saving.textContent).toContain('\u010cD weist den Platz zu')
		expect(saving.textContent).not.toMatch(/EZB|Kurs vom|24\.\s*Aug/)
		expect(within(saving).getAllByRole('button', { name: 'Bei \u010cD reservieren' })).toHaveLength(1)
		expect(within(saving).getByRole('link', { name: 'Oder bei DB im Sitzplan w\u00e4hlen' })).toBeTruthy()
		expect(screen.queryByText('Experimenteller Live-Check')).toBeNull()
		expect(screen.queryByLabelText('Angaben f\u00fcr die Reservierung')).toBeNull()
		expect(screen.getByText(/weist den Platz zu/)).toBeTruthy()
		const dbSeatLink = screen.getByRole('link', { name: 'Oder bei DB im Sitzplan w\u00e4hlen' })
		expect(dbSeatLink.classList.contains('is-quiet')).toBe(true)
		expect(dbSeatLink.getAttribute('href')).toContain('&ar=true')
		expect(dbSeatLink.getAttribute('href')).toContain('hd=2026-08-20T08:00:00')
		const reserve = screen.getByRole('button', { name: 'Bei \u010cD reservieren' })
		expect(reserve.classList.contains('is-quiet')).toBe(true)
		expect(reserve.querySelector('svg')).toBeTruthy()
		await userEvent.click(reserve)
		expect((screen.getByRole('button', {
			name: '\u010cD wird ge\u00f6ffnet ...',
		}) as HTMLButtonElement).disabled).toBe(true)
		expect(screen.getByRole('button', { name: '\u010cD wird ge\u00f6ffnet ...' })
			.getAttribute('aria-busy')).toBe('true')
		expect(document.querySelector('.sparcheck-provider-spinner')).toBeTruthy()
		expect(screen.getByRole('status').textContent).toBe(
			'\u010cD bereitet die Reservierung vor. Das kann bis zu 60 Sekunden dauern.',
		)
		await waitFor(() => expect(quote).toHaveBeenCalledTimes(2))
		expect(openCheckout).toHaveBeenCalledWith('bahnsparer-seller://open?state=refreshed-cd-reservation')
		await act(async () => { finishCheckout?.() })
		await waitFor(() => expect((screen.getByRole('button', {
			name: 'Bei \u010cD reservieren',
		}) as HTMLButtonElement).disabled).toBe(false))
	})

	it('keeps additional live reservation offers behind one compact disclosure', async () => {
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		const openCheckout = vi.fn(async () => undefined)
		const registry: ReservationProviderRegistry = {
			providers: [
				{
					id: 'cd', name: '\u010cD', experimental: false, supports: () => true,
					quote: vi.fn(async () => ({
						kind: 'available' as const,
						price: { amount: 74, currency: 'CZK' },
						booking: {
							url: 'bahnsparer-seller://open?state=cd', precision: 'fare' as const,
							automation: 'same-origin-webview' as const,
						},
					})),
				},
				{
					id: 'mav-reservation', name: 'M\u00c1V', experimental: false, supports: () => true,
					quote: vi.fn(async () => ({
						kind: 'available' as const,
						price: { amount: 1_250, currency: 'HUF' },
						booking: {
							url: 'bahnsparer-seller://open?state=mav', precision: 'fare' as const,
							automation: 'same-origin-webview' as const,
						},
					})),
				},
			],
			currencyConverter: {
				toEuro: async money => ({
					amount: money.currency === 'CZK' ? money.amount / 24.1 : money.amount / 362.75,
					rate: {
						currency: money.currency, unitsPerEuro: money.currency === 'CZK' ? 24.1 : 362.75,
						observedOn: '2026-08-24',
					},
				}),
			},
			checkout: { open: openCheckout },
		}

		await renderSummary(
			[chosen], api({ reservationPrice: vi.fn(async () => 5.5) }),
			null, noFlix(), false, registry,
		)
		await waitFor(() => expect(document.querySelector('.check-saving')?.textContent).toBe('\u22122,43 \u20ac'))
		const more = screen.getByText('Weitere Reservierungsangebote (1)')
		expect(more.closest('details')?.hasAttribute('open')).toBe(false)
		await userEvent.click(more)
		await userEvent.click(screen.getByRole('button', { name: 'Bei M\u00c1V reservieren' }))
		await waitFor(() => expect(openCheckout).toHaveBeenCalledWith('bahnsparer-seller://open?state=mav'))
	})

	it.each(['direct-link', 'same-origin-webview'] as const)('keeps every alternative train bookable through its %s handoff', async automation => {
		const first = leg({ to: 'Hannover Hbf', toExtId: '8000152', arrival: '2026-08-20T08:00:00Z' })
		const second = leg({ line: 'ICE 2', number: '2', from: 'Hannover Hbf', fromExtId: '8000152', departure: '2026-08-20T08:15:00Z' })
		const chosen = outboundLeg({ connection: connection({ changes: 1, legs: [first, second] }) })
		const open = vi.fn(async () => undefined)
		const quote = vi.fn(async (request: { train: Leg }) => ({
			kind: 'available' as const, price: { amount: 2, currency: 'EUR' },
			booking: { url: automation === 'direct-link'
				? `https://www.oebb.at/exact-${request.train.number}`
				: `bahnsparer-seller://open?state=alternative-${request.train.number}`,
				precision: 'fare' as const, automation },
		}))
		const registry: ReservationProviderRegistry = {
			providers: [{
				id: 'best', name: 'Bestpreis', experimental: false, supports: () => true,
				quote: async () => ({ kind: 'available', price: { amount: 1, currency: 'EUR' },
					booking: { url: 'https://www.cd.cz/', precision: 'fare', automation: 'direct-link' } }),
			}, { id: 'other', name: 'Alternative', experimental: false, supports: () => true, quote }],
			currencyConverter: { toEuro: async money => ({ amount: money.amount, rate: null }) }, checkout: { open },
		}
		await renderSummary([chosen], api({ reservationPrice: async () => 10 }), null, noFlix(), false, registry)
		const more = await screen.findByText('Weitere Reservierungsangebote (1)')
		expect(more.closest('details')?.hasAttribute('open')).toBe(false)
		await userEvent.click(more)
		const disclosure = within(more.closest('details') as HTMLElement)
		const actions = disclosure.getAllByRole(automation === 'direct-link' ? 'link' : 'button', { name: /Bei Alternative reservieren/ })
		expect(actions).toHaveLength(2)
		for (let index = 0; index < actions.length; index++) {
			expect(actions[index].textContent).toContain(`ICE ${index + 1} (${index + 1}/2)`)
			if (automation === 'direct-link') expect(actions[index].getAttribute('href')).toBe(`https://www.oebb.at/exact-${index + 1}`)
			else {
				await userEvent.click(actions[index])
				await waitFor(() => expect(open).toHaveBeenCalledWith(`bahnsparer-seller://open?state=alternative-${index + 1}`))
			}
		}
		expect(quote).toHaveBeenCalledTimes(automation === 'direct-link' ? 2 : 4)
		if (automation === 'direct-link') expect(open).not.toHaveBeenCalled()
	})

	it('recovers an expired one-use reservation checkout by refreshing its live quote', async () => {
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		const quote = vi.fn(async () => ({
			kind: 'available' as const,
			price: { amount: 74, currency: 'CZK' },
			booking: {
				url: 'bahnsparer-seller://open?state=exact-cd-reservation',
				precision: 'fare' as const,
				automation: 'same-origin-webview' as const,
			},
		}))
		const registry: ReservationProviderRegistry = {
			providers: [{
				id: 'cd', name: '\u010cD', experimental: false,
				supports: () => true,
				quote,
			}],
			currencyConverter: {
				toEuro: async () => ({
					amount: 74 / 24.1,
					rate: { currency: 'CZK', unitsPerEuro: 24.1, observedOn: '2026-08-24' },
				}),
			},
			checkout: { open: vi.fn(async () => {
				throw new Error('CD-Reservierungsdaten sind abgelaufen')
			}) },
		}

		await renderSummary(
			[chosen], api({ reservationPrice: vi.fn(async () => 5.5) }),
			null, noFlix(), false, registry,
		)
		await waitFor(() => expect(document.querySelector('.check-saving')?.textContent).toBe('\u22122,43 \u20ac'))
		await userEvent.click(screen.getByRole('button', { name: 'Bei \u010cD reservieren' }))

		expect((await screen.findByRole('alert')).textContent).toContain(
			'Die vorbereiteten \u010cD-Daten sind abgelaufen. Pr\u00fcfe den Preis erneut.',
		)
		await userEvent.click(screen.getByRole('button', { name: 'Preis erneut pr\u00fcfen' }))
		await waitFor(() => expect(quote).toHaveBeenCalledTimes(3))
	})

	it('shows the DB fee and no cheaper price when a provider has no offer', async () => {
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		const client = api({ reservationPrice: vi.fn(async () => 5.5) })
		const registry: ReservationProviderRegistry = {
			providers: [{
				id: 'cd', name: '\u010cD', experimental: true,
				supports: () => true,
				quote: vi.fn(async () => ({ kind: 'unavailable' as const })),
			}],
			currencyConverter: { toEuro: async () => null },
		}
		await renderSummary([chosen], client, null, noFlix(), false, registry)

			expect(await screen.findByText(/kein g\u00fcnstigerer Preis/)).toBeTruthy()
			expect(screen.getAllByText('5,50 \u20ac').length).toBeGreaterThan(0)
			expect(screen.queryByText('\u010cD')).toBeNull()
		})

		it('keeps a non-winning provider out of the compact result', async () => {
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		const registry: ReservationProviderRegistry = {
			providers: [{
				id: 'cd', name: '\u010cD', experimental: true,
				supports: () => true,
				quote: vi.fn(async () => ({
					kind: 'available' as const,
					price: { amount: 150, currency: 'CZK' },
					booking: {
						url: 'https://www.cd.cz/en/spojeni-a-jizdenka/',
						precision: 'fare' as const,
						automation: 'direct-link' as const,
					},
				})),
			}],
			currencyConverter: {
				toEuro: async () => ({
					amount: 150 / 24.1,
					rate: { currency: 'CZK', unitsPerEuro: 24.1, observedOn: '2026-08-24' },
				}),
			},
		}
		await renderSummary(
			[chosen], api({ reservationPrice: vi.fn(async () => 5.5) }),
			null, noFlix(), false, registry,
		)

			expect(await screen.findByText(/kein g\u00fcnstigerer Preis/)).toBeTruthy()
			expect(screen.queryByText('\u010cD')).toBeNull()
			expect(screen.queryByText(/EZB-Referenzkurs/)).toBeNull()
		})

		it('offers an exact provider reservation without inventing a saving when DB has none', async () => {
			const chosen = outboundLeg({ connection: connection({
				legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
			}) })
			const openCheckout = vi.fn(async () => undefined)
			const registry: ReservationProviderRegistry = {
				providers: [{
					id: 'mav-reservation', name: 'M\u00c1V', experimental: false,
					supports: () => true,
					quote: vi.fn(async () => ({
						kind: 'available' as const,
						price: { amount: 740, currency: 'HUF' },
						booking: {
							url: 'bahnsparer-seller://open?state=exact-mav-reservation',
							precision: 'fare' as const,
							automation: 'same-origin-webview' as const,
						},
					})),
				}, {
					id: 'oebb-reservation', name: '\u00d6BB', experimental: false,
					supports: () => true,
					quote: vi.fn(async () => ({ kind: 'unavailable' as const })),
				}],
				currencyConverter: {
					toEuro: async () => ({
						amount: 2.04,
						rate: { currency: 'HUF', unitsPerEuro: 362.75, observedOn: '2026-08-24' },
					}),
				},
				checkout: { open: openCheckout },
			}
			await renderSummary(
				[chosen], api({ reservationPrice: vi.fn(async () => null) }),
				null, noFlix(), false, registry,
			)

			// The verdict carries the euro figure, never the forint (Pixel review,
			// 2026-09-08); the missing DB reference sits in the row's caption.
			await waitFor(() => expect(document.querySelector('.check-result, .check-saving')?.textContent).toBe('ab ca. 2,04 \u20ac \u00fcber M\u00c1V'))
			expect(screen.queryByText(/g\u00fcnstiger als bei der DB/)).toBeNull()
			expect(document.querySelector('.check-note')?.textContent).toBe('DB nicht verf\u00fcgbar')
			await userEvent.click(screen.getByRole('button', { name: 'Bei M\u00c1V reservieren' }))
			await waitFor(() => expect(openCheckout).toHaveBeenCalledWith(
				'bahnsparer-seller://open?state=exact-mav-reservation',
			))
		})

		it('starts the reservation comparison for outbound and return without a tap', async () => {
		const quote = vi.fn(async () => ({ kind: 'unavailable' as const }))
		const reservationPrice = vi.fn(async () => 5.5)
		const registry: ReservationProviderRegistry = {
			providers: [{ id: 'cd', name: '\u010cD', experimental: true, supports: () => true, quote }],
			currencyConverter: { toEuro: async () => null },
		}
		const legs = [
			outboundLeg({ connection: connection({
				legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
			}) }),
			inboundLeg({ connection: connection({
				departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z',
				legs: [leg({
					from: 'Hamburg Hbf', to: 'Koeln Hbf', fromExtId: '8002549', toExtId: '8000207',
					departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z',
				})],
			}) }),
		]
		await renderSummary(legs, api({ reservationPrice }), 5, noFlix(), false, registry)

		await waitFor(() => expect(quote).toHaveBeenCalledTimes(2))
		await waitFor(() => expect(reservationPrice).toHaveBeenCalledTimes(2))
		// One card for the whole trip; each direction answers in one group row
		// and keeps its checks inside (15a, 2026-09-18).
		expect(screen.getAllByRole('heading', { name: /^Sparchecks/ })).toHaveLength(1)
		expect(screen.getByText('Hinfahrt', { selector: '.check-group > summary .check-label' })).toBeTruthy()
		expect(screen.getByText('R\u00fcckfahrt', { selector: '.check-group > summary .check-label' })).toBeTruthy()
		expect(screen.getAllByText('Sitzplatz', { selector: '.check-group-rows .check-label' })).toHaveLength(2)
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
	})

	it('names a seat only a provider sells in the closed group line and opens the group', async () => {
		// Pixel 7a, 2026-09-18: DB had no reservation for the night ICE, \u010cD did,
		// and the closed group read "2 gepr\u00fcft \u00b7 kein Vorteil" over that row.
		const quote = vi.fn(async () => ({
			kind: 'available' as const,
			price: { amount: 740, currency: 'HUF' },
			booking: {
				url: 'bahnsparer-seller://open?state=exact-mav-reservation',
				precision: 'fare' as const,
				automation: 'same-origin-webview' as const,
			},
		}))
		const registry: ReservationProviderRegistry = {
			providers: [{ id: 'mav-reservation', name: 'M\u00c1V', experimental: false, supports: () => true, quote }],
			currencyConverter: {
				toEuro: async () => ({
					amount: 2.04,
					rate: { currency: 'HUF', unitsPerEuro: 362.75, observedOn: '2026-08-24' },
				}),
			},
		}
		const legs = [
			outboundLeg({ connection: connection({
				legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
			}) }),
			inboundLeg({ connection: connection({
				departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z',
				legs: [leg({
					from: 'Hamburg Hbf', to: 'Koeln Hbf', fromExtId: '8002549', toExtId: '8000207',
					departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z',
				})],
			}) }),
		]
		await renderSummary(legs, api({ reservationPrice: vi.fn(async () => null) }), 5, noFlix(), false, registry)

		await waitFor(() => expect(quote).toHaveBeenCalledTimes(2))
		const groups = await waitFor(() => {
			const found = [...document.querySelectorAll<HTMLDetailsElement>('.check-group')]
			expect(found).toHaveLength(2)
			for (const group of found) {
				expect(group.querySelector('summary .check-note')?.textContent).toMatch(/Sitzplatz \u00fcber M\u00c1V/)
			}
			return found
		})
		// The row the traveller needs is on screen without a tap.
		for (const group of groups) expect(group.open).toBe(true)
		expect(screen.queryByText(/kein Vorteil$/, { selector: '.check-group > summary .check-note' })).toBeNull()
	})

	it('settles the seat row instead of checking forever when a provider answer never arrives', async () => {
		// Pixel 7a, 2026-09-18, Hamburg -> Oberstdorf: the rate lookup behind a CD
		// quote never answered and the row stayed on "wird geprüft" for minutes.
		vi.useFakeTimers({ shouldAdvanceTime: true })
		try {
			const quote = vi.fn(async () => ({
				kind: 'available' as const,
				price: { amount: 74, currency: 'CZK' },
				booking: {
					url: 'https://www.cd.cz/en/spojeni-a-jizdenka/',
					precision: 'fare' as const,
					automation: 'direct-link' as const,
				},
			}))
			const registry: ReservationProviderRegistry = {
				providers: [{ id: 'cd', name: 'ČD', experimental: false, supports: () => true, quote }],
				currencyConverter: { toEuro: () => new Promise(() => undefined) },
			}
			const chosen = outboundLeg({ connection: connection({
				legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
			}) })
			await renderSummary([chosen], api({ reservationPrice: vi.fn(async () => 5.5) }), null, noFlix(), false, registry)

			const seatRow = (): string => [...document.querySelectorAll('.check-row')]
				.map(row => row.textContent ?? '')
				.find(text => text.startsWith('Sitzplatz')) ?? ''
			await waitFor(() => expect(quote).toHaveBeenCalledTimes(1))
			expect(seatRow()).toMatch(/wird geprüft/)
			await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS)
			await waitFor(() => expect(seatRow()).toMatch(/konnte nicht geprüft werden/))
		} finally {
			vi.useRealTimers()
		}
	})

	it('calls a seat unchecked, not "kein Preis", when DB has none and the provider failed', async () => {
		// The same Pixel run with every CD request hanging: after the request
		// deadlines the row read "kein Preis", although CD was never asked.
		const quote = vi.fn(async () => {
			throw new Error('https://www.cd.cz/en/spojeni-a-jizdenka/ -> no response after 20 s')
		})
		const registry: ReservationProviderRegistry = {
			providers: [{ id: 'cd', name: 'ČD', experimental: false, supports: () => true, quote }],
			currencyConverter: { toEuro: async () => null },
		}
		const chosen = outboundLeg({ connection: connection({
			legs: [leg({ fromExtId: '8000207', toExtId: '8002549' })],
		}) })
		await renderSummary([chosen], api({ reservationPrice: vi.fn(async () => null) }), null, noFlix(), false, registry)

		const seatRow = (): string => [...document.querySelectorAll('.check-row')]
			.map(row => row.textContent ?? '')
			.find(text => text.startsWith('Sitzplatz')) ?? ''
		await waitFor(() => expect(seatRow()).toMatch(/konnte nicht geprüft werden/))
		expect(seatRow()).not.toMatch(/kein Preis/)
	})

	it('does not advertise the separate reservation price for unverified shapes', async () => {
		await renderSummary([
			outboundLeg({ connection: connection({ firstClass: true }) }),
			inboundLeg({
				connection: connection({
					changes: 1,
					legs: [leg(), leg({ line: 'ICE 2', number: '2' })],
				}),
			}),
		], api(), null)

		expect(screen.queryByText(/g\u00fcnstiger als bei der DB/)).toBeNull()
	})

	it('shows the chosen journey and savings before total and booking', async () => {
		const splittable = outboundLeg({
			connection: connection({ stopovers: [stop('Hannover')] }),
		})
		const { container } = await renderSummary([splittable], api(), null)

		expect(screen.getAllByText('40,00 €').length).toBeGreaterThan(0)
		const details = screen.getByRole('button', { name: 'Details anzeigen' })
		expect(details.getAttribute('aria-expanded')).toBe('false')
		expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
		expect(screen.queryByRole('heading', { name: 'Reiseverlauf' })).toBeNull()

		await openDetails()
		expect(screen.getByRole('button', { name: 'Details schlie\u00dfen' }).getAttribute('aria-expanded')).toBe('true')
		expect(screen.getByRole('heading', { name: 'Reiseverlauf' })).toBeTruthy()

		const journey = container.querySelector('.trip-journeys') as HTMLElement
		const total = container.querySelector('.trip-total') as HTMLElement
		const booking = screen.getByRole('link', { name: 'Bei bahn.de buchen' })
		expect(journey.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(total.compareDocumentPosition(booking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})

	it('keeps connection sharing visible while the checks run automatically', async () => {
		// A holder, so the Deutschlandticket check is one of the automatic ones.
		await renderSummary([outboundLeg()], api(), null, noFlix(), true)
		expect(screen.getByRole('button', { name: 'Verbindung teilen' })).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Details anzeigen' }).getAttribute('aria-expanded')).toBe('false')
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
		expect(screen.getByText('Deutschlandticket', { selector: '.check-label' })).toBeTruthy()
	})

	const watchDay = (over: Partial<WatchDay> = {}): WatchDay => ({
		leg: 'outbound', isoDay: '2026-08-20', price: 40, from: 'Koeln Hbf', to: 'Hamburg Hbf', watched: false, ...over,
	})

	it('offers the single price watch and the Fahrten handoff as two switches before the sticky foot', async () => {
		const onTrackJourney = vi.fn()
		const onWatchPrice = vi.fn(async () => undefined)
		render(
			<TripSummary
				legs={[outboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={vi.fn()}
				onTrackJourney={onTrackJourney}
				watchOffer={<NamedDayWatch days={[watchDay()]} title={null} onWatch={onWatchPrice} />}
			/>,
		)

		// Two switch rows with one line each (2026-09 design, 2b). In the DOM the
		// booking column comes first and the phone order is drawn by CSS, so the
		// follow-ups read after the primary they follow.
		const booking = screen.getByRole('link', { name: /^Bei bahn\.de buchen/ })
		const actions = screen.getByRole('group', { name: 'Nach dem Buchen' })
		expect(booking.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(within(actions).queryByText(/Automatische Pr\u00fcfungen/)).toBeNull()
		expect(within(actions).queryByRole('button', { name: /beobachten|verfolgen/ })).toBeNull()

		const watch = within(actions).getByRole('checkbox', { name: 'Preis beobachten' }) as HTMLInputElement
		expect(watch.checked).toBe(false)
		expect(within(actions).getByText('Limit 39,00 \u20ac')).toBeTruthy()
		await userEvent.click(watch)
		expect(onWatchPrice).toHaveBeenCalledTimes(1)
		expect(onWatchPrice).toHaveBeenCalledWith(expect.objectContaining({ isoDay: '2026-08-20' }), 39)
		await waitFor(() => expect(watch.checked).toBe(true))
		expect(watch.disabled).toBe(true)
		expect(within(actions).queryByRole('button', { name: '\u00c4ndern' })).toBeNull()

		const follow = within(actions).getByRole('checkbox', { name: 'Fahrt verfolgen' }) as HTMLInputElement
		expect(within(actions).getByText('Speichert unter Fahrten: Live-Zeiten, Gleise, Entsch\u00e4digung')).toBeTruthy()
		expect(follow.checked).toBe(false)
		await userEvent.click(follow)
		expect(onTrackJourney).toHaveBeenCalledTimes(1)
		expect(onTrackJourney).toHaveBeenCalledWith(outboundLeg().connection)
		expect(follow.checked).toBe(true)
		expect(follow.disabled).toBe(true)
	})

	it('watches both directions from one switch, each at its own limit edited behind Aendern', async () => {
		const onWatch = vi.fn(async () => undefined)
		render(
			<TripSummary
				legs={[outboundLeg(), inboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={5}
				onEdit={vi.fn()}
				watchOffer={(
					<NamedDayWatch
						days={[
							watchDay(),
							watchDay({ leg: 'inbound', isoDay: '2026-08-25', price: 30, from: 'Hamburg Hbf', to: 'Koeln Hbf' }),
						]}
						title={null}
						onWatch={onWatch}
					/>
				)}
			/>,
		)

		const actions = screen.getByRole('group', { name: 'Nach dem Buchen' })
		const watch = within(actions).getByRole('checkbox', { name: 'Preise beobachten' }) as HTMLInputElement
		expect(within(actions).getByText('Je Richtung ein Alarm \u00b7 Limit 39,00 \u20ac / 29,00 \u20ac')).toBeTruthy()
		// Nothing opens on its own; Aendern shows the existing limit editing.
		expect(screen.queryByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro')).toBeNull()
		await userEvent.click(within(actions).getByRole('button', { name: '\u00c4ndern' }))
		// While editing there is one way to activate: no checkbox, no per-day button.
		expect(within(actions).queryByRole('checkbox', { name: 'Preise beobachten' })).toBeNull()
		expect(within(actions).queryByRole('button', { name: /^(Hinfahrt|R\u00fcckfahrt) beobachten$/ })).toBeNull()
		const inbound = screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro')
		await userEvent.clear(inbound)
		expect(within(actions).getByRole('alert').textContent).toBe('Bitte g\u00fcltige Preislimits gr\u00f6\u00dfer als 0 \u20ac eingeben.')
		expect((within(actions).getByRole('button', { name: 'Mit diesen Limits beobachten' }) as HTMLButtonElement).disabled)
			.toBe(true)
		await userEvent.type(inbound, '25')
		await userEvent.click(within(actions).getByRole('button', { name: 'Mit diesen Limits beobachten' }))
		await waitFor(() => expect(onWatch).toHaveBeenCalledTimes(2))
		expect(onWatch).toHaveBeenNthCalledWith(1, expect.objectContaining({ leg: 'outbound' }), 39)
		expect(onWatch).toHaveBeenNthCalledWith(2, expect.objectContaining({ leg: 'inbound' }), 25)
		const done = within(actions).getByRole('checkbox', { name: 'Preise beobachten' }) as HTMLInputElement
		await waitFor(() => expect(done.checked).toBe(true))
		expect(done.disabled).toBe(true)
		expect(watch.isConnected).toBe(false)
	})

	it('puts the limits back when the limit editing is cancelled', async () => {
		const onWatch = vi.fn(async () => undefined)
		render(
			<TripSummary
				legs={[outboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={vi.fn()}
				watchOffer={<NamedDayWatch days={[watchDay()]} title={null} onWatch={onWatch} />}
			/>,
		)
		const actions = screen.getByRole('group', { name: 'Nach dem Buchen' })
		await userEvent.click(within(actions).getByRole('button', { name: '\u00c4ndern' }))
		const limit = screen.getByLabelText(/^Preislimit f\u00fcr /) as HTMLInputElement
		await userEvent.clear(limit)
		await userEvent.type(limit, '12')
		await userEvent.click(within(actions).getByRole('button', { name: 'Abbrechen' }))
		expect(screen.queryByLabelText(/^Preislimit f\u00fcr /)).toBeNull()
		expect(within(actions).getByText('Limit 39,00 \u20ac')).toBeTruthy()
		expect(within(actions).getByRole('checkbox', { name: 'Preis beobachten' })).toBeTruthy()
		expect(onWatch).not.toHaveBeenCalled()
	})

	it('takes a journey and an alarm laid in this session back with the same switch', async () => {
		// Entwurf E2 (2026-09-07): a ticked switch used to stay on and disabled,
		// so an accidental tick could only be undone under Fahrten or Preise.
		const onTrackJourney = vi.fn()
		const onUntrackJourney = vi.fn()
		const onWatchPrice = vi.fn(async () => undefined)
		const onUnwatch = vi.fn(async () => undefined)
		render(
			<TripSummary
				legs={[outboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={vi.fn()}
				onTrackJourney={onTrackJourney}
				onUntrackJourney={onUntrackJourney}
				watchOffer={<NamedDayWatch days={[watchDay()]} title={null} onWatch={onWatchPrice} onUnwatch={onUnwatch} />}
			/>,
		)
		const actions = screen.getByRole('group', { name: 'Nach dem Buchen' })
		// No standing sentence about unticking (16a, 2026-09-18): the set row's
		// own "Rückgängig" says it, and only once something is set.
		expect(within(actions).queryByText(/Abwählen nimmt/)).toBeNull()

		const follow = within(actions).getByRole('checkbox', { name: 'Fahrt verfolgen' }) as HTMLInputElement
		await userEvent.click(follow)
		expect(follow.checked).toBe(true)
		expect(follow.disabled).toBe(false)
		expect(within(actions).getByText(/Wird verfolgt · in Fahrten/)).toBeTruthy()
		await userEvent.click(within(actions).getByRole('button', { name: 'Rückgängig' }))
		expect(onUntrackJourney).toHaveBeenCalledWith(outboundLeg().connection)
		expect(follow.checked).toBe(false)
		expect(within(actions).getByText('Speichert unter Fahrten: Live-Zeiten, Gleise, Entschädigung')).toBeTruthy()

		const watch = within(actions).getByRole('checkbox', { name: 'Preis beobachten' }) as HTMLInputElement
		await userEvent.click(watch)
		await waitFor(() => expect(watch.checked).toBe(true))
		expect(watch.disabled).toBe(false)
		expect(within(actions).getByText('Beobachtet ab 39,00 €')).toBeTruthy()
		await userEvent.click(watch)
		await waitFor(() => expect(onUnwatch).toHaveBeenCalledWith(expect.objectContaining({ isoDay: '2026-08-20' })))
		await waitFor(() => expect(watch.checked).toBe(false))
		expect(within(actions).getByText('Limit 39,00 €')).toBeTruthy()
	})

	it('reads the watch switch as on when every chosen day already has its alarm', () => {
		render(
			<TripSummary
				legs={[outboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={vi.fn()}
				watchOffer={<NamedDayWatch days={[watchDay({ watched: true })]} title={null} onWatch={vi.fn()} />}
			/>,
		)
		const watch = screen.getByRole('checkbox', { name: 'Preis beobachten' }) as HTMLInputElement
		expect(watch.checked).toBe(true)
		expect(watch.disabled).toBe(true)
	})
})

/**
 * Both legs are chosen on their own screens, so nothing else compares the two
 * timestamps - and the day rule one step earlier cannot see it, because a
 * same-day return runs on the same date as the outbound.
 */
describe('a return that leaves too early', () => {
	it('says so when the return departs before the outbound arrives', async () => {
		const sameDay = inboundLeg({
			isoDay: '2026-08-20',
			connection: connection({
				departure: '2026-08-20T08:00:00Z', arrival: '2026-08-20T12:00:00Z', price: 30,
			}),
		})
		await renderSummary([outboundLeg(), sameDay], api(), 0)
		expect(screen.getByText(/bevor die Hinfahrt ankommt/)).toBeTruthy()
	})

	it('stays quiet when the return leaves after the outbound arrives', async () => {
		const sameDay = inboundLeg({
			isoDay: '2026-08-20',
			connection: connection({
				departure: '2026-08-20T18:00:00Z', arrival: '2026-08-20T22:00:00Z', price: 30,
			}),
		})
		await renderSummary([outboundLeg(), sameDay], api(), 0)
		expect(screen.queryByText(/bevor die Hinfahrt ankommt/)).toBeNull()
	})
})

/**
 * These checks cost requests - a split check up to twelve - so they start only
 * here, where exactly one connection per leg is left to spend them on.
 */
describe('the checks that cost requests', () => {
	it('starts one savings check on a journey that has somewhere to split', async () => {
		const splittable = outboundLeg({
			connection: connection({ stopovers: [stop('Hannover')] }),
		})
		await renderSummary([splittable])
		await openDetails()
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
	})

	it('shows the split-ticket loading state before earlier savings requests finish', async () => {
		const waiting = new Promise<Connection[]>(() => undefined)
		const client = api({ journeysAt: vi.fn(() => waiting) })
		const splittable = outboundLeg({
			connection: connection({ stopovers: [stop('Hannover')] }),
		})

		await renderSummary([splittable], client)

		expect(await screen.findByText(/Split-Tickets/)).toBeTruthy()
		expect(screen.getByText(/wird gepr\u00fcft \u2026 0\//)).toBeTruthy()
	})

	it('starts the purchase check without a tap and shows progress until it answers', async () => {
		const regional = connection({ price: 29.9, legs: [leg({ line: 'RE 1', product: 'REGIONAL', category: 'RE' })] })
		let answer!: (value: Connection[]) => void
		const pending = new Promise<Connection[]>(resolve => { answer = resolve })
		const client = api({ journeysAt: vi.fn(() => pending) })
		await renderSummary([outboundLeg({ connection: regional })], client)
		await waitFor(() => expect(client.journeysAt).toHaveBeenCalled())
		expect(screen.queryByRole('button', { name: 'Rechnen' })).toBeNull()
		expect(screen.getByText(/wird gepr\u00fcft/)).toBeTruthy()
		expect(document.querySelector('.sparcheck-provider-spinner')).toBeTruthy()
		answer([{ ...regional, price: 0 }])
		expect(await screen.findByText(/günstiger ab/)).toBeTruthy()
	})

	it('automatically names the trip count, and keeps a dearer ticket out of green', async () => {
		const regional = connection({ price: 29.9, legs: [leg({ line: 'RE 1', product: 'REGIONAL', category: 'RE' })] })
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [{ ...regional, price: null }] : [regional]),
		})
		await renderSummary([outboundLeg({ connection: regional })], client)
		await openDetails()
		const row = (await screen.findByText(/günstiger ab/)).closest('.check-line') as HTMLElement
		expect(row.textContent).toContain('günstiger ab 3 Fahrten im Monat')
		expect(row.textContent).toContain('+33,10')
		expect(row.querySelector('.check-saving.is-plain')).toBeTruthy()
		expect(row.textContent).toContain('Ab der 3. solchen Fahrt im selben Monat')
		expect(within(row).getByRole('link', { name: 'Bei der DB ansehen' }).getAttribute('href'))
			.toBe('https://www.bahn.de/angebot/regio/deutschland-ticket')
	})

	it('keeps a prospective monthly-ticket saving neutral while the booking total is unchanged', async () => {
		const regional = connection({ price: 71.4, legs: [leg({ line: 'RE 1', product: 'REGIONAL', category: 'RE' })] })
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [{ ...regional, price: null }] : [regional]),
		})
		await renderSummary([outboundLeg({ connection: regional })], client)
		await openDetails()
		const row = (await screen.findByText(/schon für diese Fahrt/)).closest('.check-line') as HTMLElement
		expect(row.textContent).toContain('−8,40')
		expect(row.querySelector('.check-saving.is-plain')).toBeTruthy()
		expect(document.querySelector('.trip-total-value')?.textContent).toBe('71,40 \u20ac')
	})

	it('offers no purchase check on a trip the ticket cannot cover at all', async () => {
		const ice = connection({ legs: [leg({ line: 'ICE 1', product: 'ICE', category: 'ICE' })] })
		await renderSummary([outboundLeg({ connection: ice })], api())
		await openDetails()
		expect(screen.queryByRole('button', { name: 'Rechnen' })).toBeNull()
		expect(screen.queryByText('Deutschlandticket', { selector: '.check-label' })).toBeNull()
	})

	it('still prices the missing ticket for a mixed party in the shared action', async () => {
		const regional = connection({
			legs: [leg({ line: 'RE 1', product: 'REGIONAL', category: 'RE' })],
		})
		const client = api({ journeysAt: vi.fn(async () => [{ ...regional, price: 0 }]) })
		await renderSummary([outboundLeg({ connection: regional })], client, 5, noFlix(), false,
			noReservationProviders(), undefined, [
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true },
				{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false },
			])
		await openDetails()
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', {
			name: 'D-Ticket-Kauf f\u00fcr diese Fahrt pr\u00fcfen',
		})).toBeNull()
		await waitFor(() => expect(document.querySelector('.dticket-purchase')?.textContent)
			.toContain('D-Ticket kaufen:'))
		expect(document.querySelector('.dticket-purchase')?.textContent).toContain('63,00\u00a0\u20ac')
	})

	it('starts the selected connection check automatically', async () => {
		await renderSummary([outboundLeg()], api(), 5, noFlix(), true)
		expect(screen.getByText('Deutschlandticket', { selector: '.check-label' })).toBeTruthy()
		await openDetails()
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
	})

	it('uses the Teilstreckenpreis when the D-Ticket covers the final regional leg', async () => {
		// Stefan Rudolph, Android 1.20.0: ICE to Kassel-Wilhelmshoehe, then RE.
		// DB prices only the ICE with the ticket; the summary must replace the
		// ordinary total instead of merely mentioning the saving in Sparchecks.
		const chosen = connection({
			changes: 1,
			price: 40,
			legs: [
				leg({
					line: 'ICE 1', from: 'Koeln Hbf', to: 'Dortmund Hbf',
					arrival: '2026-08-20T07:00:00Z',
				}),
				leg({
					line: 'RE 9', product: 'REGIONAL', category: 'RE', number: '9',
					from: 'Dortmund Hbf', departure: '2026-08-20T07:10:00Z',
				}),
			],
		})
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _at, options, extras) => {
				if (options.deutschlandTicketOnly) return []
				return extras?.deutschlandTicketOwned ? [{ ...chosen, price: 30 }] : [chosen]
			}),
		})
		await renderSummary([outboundLeg({ connection: chosen })], client, null, noFlix(), true)

		const row = screen.getByText('Deutschlandticket', { selector: '.check-label' }).closest('.check-line') as HTMLElement
		await waitFor(() => expect(row.querySelector('.check-saving')?.textContent).toBe('−10,00 €'))
		// This saving is in the footer price, so it keeps the green (4b, 2026-09-18).
		expect(row.querySelector('.check-saving')?.classList.contains('is-plain')).toBe(false)
		expect(row.querySelector('.check-note')?.textContent)
			.toBe('Nahverkehr mit D-Ticket · Restpreis 30,00 € statt 40,00 €')
		expect(document.querySelector('.trip-total-value')?.textContent).toBe('30,00 €')
	})

	it('names the border rest for a regional journey that leaves Germany', async () => {
		// Dresden -> Praha on regional trains: covered to the border, DB prices
		// the Czech rest with the ticket (tariftagebuch, 2026-08-21).
		const chosen = connection({
			changes: 0,
			price: 40,
			legs: [
				leg({
					line: 'RE 20', product: 'REGIONAL', category: 'RE', number: '20',
					from: 'Dresden Hbf', to: 'Praha hl.n.', fromExtId: '8010085', toExtId: '5400014',
				}),
			],
		})
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _at, options, extras) => {
				if (options.deutschlandTicketOnly) return [chosen]
				return extras?.deutschlandTicketOwned ? [{ ...chosen, price: 12.4 }] : [chosen]
			}),
		})
		await renderSummary([outboundLeg({ connection: chosen })], client, null, noFlix(), true)

		const row = screen.getByText('Deutschlandticket', { selector: '.check-label' }).closest('.check-line') as HTMLElement
		await waitFor(() => expect(row.querySelector('.check-saving')?.textContent).toBe('−27,60 €'))
		expect(row.querySelector('.check-note')?.textContent)
			.toBe('Bis zur Grenze mit D-Ticket · Restpreis 12,40 € statt 40,00 €')
	})

	it('asks for the selected Deutschlandticket price on summary arrival', async () => {
		const client = api()
		await renderSummary([outboundLeg()], client, 5, noFlix(), true)
		// A pure ICE cannot be covered, so only its exact remainder is requested.
		await waitFor(() => expect(client.journeysAt).toHaveBeenCalledTimes(1))
		expect((client.journeysAt as ReturnType<typeof vi.fn>).mock.calls[0]?.[4])
			.toEqual({ deutschlandTicketOwned: true })
	})

	it('shows a recoverable state when the exact Deutschlandticket request fails', async () => {
		const client = api({ journeysAt: vi.fn(async () => { throw new Error('Netzwerk nicht erreichbar') }) })
		await renderSummary([outboundLeg()], client, 5, noFlix(), true)
		await openDetails()

		await waitFor(() => {
			expect(screen.getByText(/Deutschlandticket-Preis konnte nicht gepr\u00fcft werden/)).toBeTruthy()
		})
		expect(screen.getByRole('button', { name: 'Deutschlandticket erneut pr\u00fcfen' })).toBeTruthy()
	})
})

describe('the facts checked last', () => {
	it('names where the changes are and how long they leave', async () => {
		const withChange = outboundLeg({
			connection: connection({
				changes: 1,
				legs: [
					leg({ to: 'Hannover Hbf', arrival: '2026-08-20T07:30:00Z' }),
					leg({ from: 'Hannover Hbf', departure: '2026-08-20T08:00:00Z' }),
				],
			}),
		})
		await renderSummary([withChange])
		expect(document.querySelector('.connection-transfer')?.textContent).toMatch(/Umstieg 30 min/)
		await openDetails()
		const transfer = screen.getByText(/30 min Umstieg/).closest('.itinerary-transfer') as HTMLElement
		expect(transfer.textContent).toContain('weiter 10:00')
		expect(screen.getAllByText('Hannover Hbf').length).toBeGreaterThan(0)
	})

	it('says a direct train is direct rather than saying nothing', async () => {
		await renderSummary([outboundLeg()])
		expect(document.querySelector('.connection-transfer')?.textContent).toBe('Direkt')
	})

	it('lets the traveller go back and change either decision', async () => {
		const user = userEvent.setup()
		const onEdit = vi.fn()
		render(
			<TripSummary
				legs={[outboundLeg(), inboundLeg()]}
				api={api()}
				vendoApi={makeVendoApi()}
				operators={[]}
				hiddenOperators={[]}
				options={defaultFareOptions()}
				ownsDeutschlandTicket={false}
				nights={5}
				onEdit={onEdit}
			/>,
		)
		await user.click(screen.getAllByRole('button', { name: 'Ändern' })[1])
		expect(onEdit).toHaveBeenCalledWith(1)
	})
})

/**
 * The other-operator comparison, as the traveller meets it.
 *
 * The gate is the interesting part: on a route Flix does not serve there must
 * be no heading at all. An empty panel saying "nichts gefunden" would imply the
 * question was asked and answered, when it was never askable - and it would
 * also mean a request was spent to learn nothing.
 */
describe('the other-operator check', () => {
	// Real DB coordinates, because the gate matches on them.
	const geo = (name: string, lat: number, lon: number): Station =>
		({ id: `A=1@O=${name}@`, extId: name, name, lat, lon })

	const BERLIN_GEO = geo('Berlin Hbf', 52.525589, 13.369549)
	const KOELN_GEO = geo('Koeln Hbf', 50.943125, 6.958729)
	const MUENCHEN_GEO = geo('Muenchen Hbf', 48.140229, 11.558339)

	/**
	 * A stub provider that serves Berlin -> Koeln and nothing else.
	 *
	 * Written against the OperatorProvider contract rather than against Flix, so
	 * this test keeps passing when a second provider is added - and fails if the
	 * contract itself changes, which is the point.
	 */
	const providerWith = (
		price: number | null, departureStation = 'Berlin Suedkreuz', arrivalStation = 'Koeln Hbf',
	): OperatorProvider[] => {
		const day = vi.fn(async () => (price === null ? [] : [{
			id: 'stub-trip',
			providerId: 'stub',
			operator: 'FlixTrain',
			departure: '2026-08-20T08:00:00+02:00',
			arrival: '2026-08-20T13:00:00+02:00',
			durationMs: 5 * 3600_000,
			price,
			changes: 0,
			departureStation,
			arrivalStation,
			departureStopId: 'berlin-suedkreuz',
			arrivalStopId: 'koeln-hbf',
		}]))
		return [{
			id: 'stub',
			name: 'FlixTrain',
			// Coordinates decide, exactly as the real gate does.
			serves: (origin, destination) => (
				resolveCorridor(origin, destination) ? { providerId: 'stub' } : null
			),
			blocks: () => null,
			day,
			bookingLink: () => ({ href: 'https://example.invalid/book', precision: 'route-day' }),
		}]
	}

	const legFor = (origin: Station, destination: Station): SummaryLeg => ({
		key: 'outbound',
		origin,
		destination,
		isoDay: '2026-08-20',
		connection: connection({ price: 40 }),
		dayPrice: 40,
	})

	it('offers no heading at all on a route Flix does not serve', async () => {
		const flix = providerWith(20)
		await renderSummary([legFor(BERLIN_GEO, MUENCHEN_GEO)], api(), null, flix)
		await openDetails()

		expect(screen.queryByText('Weitere Anbieter')).toBeNull()
		// And nothing was spent finding that out.
		expect(flix[0].day).not.toHaveBeenCalled()
	})

	it('automatically checks a route Flix serves', async () => {
		const flix = providerWith(20)
		await renderSummary([legFor(BERLIN_GEO, KOELN_GEO)], api(), null, flix)
		await openDetails()

		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		await waitFor(() => expect(flix[0].day).toHaveBeenCalledTimes(1))
	})

	it('names the carrier fare without inventing a saving from another station', async () => {
		// 25 against DB's 40, so the fare and the saving are different numbers -
		// with 20 the two would both read "20,00" and the assertion could pass
		// while the panel printed the wrong one in either slot.
		const flix = providerWith(25)
		const { container } = await renderSummary([legFor(BERLIN_GEO, KOELN_GEO)], api(), null, flix)
		await openDetails()

		await waitFor(() => expect(flix[0].day).toHaveBeenCalledTimes(1))
		const text = container.textContent ?? ''
		expect(text).toContain('FlixTrain')
		expect(text).toContain('25,00')
		expect(text).not.toContain('15,00')
		expect(text).not.toContain('weniger als bei der DB')
		expect(text).toContain('Anreise und Weiterfahrt')
		// The Flix "city" is not the station: this train leaves from Suedkreuz,
		// and a traveller standing at the Hauptbahnhof would miss it.
		expect(text).toContain('Berlin Suedkreuz')
	})

	it('says so plainly when Flix has no train that day', async () => {
		const flix = providerWith(null)
		await renderSummary([legFor(BERLIN_GEO, KOELN_GEO)], api(), null, flix)
		await openDetails()

		expect((await screen.findAllByText(/kein anderer Anbieter/)).length).toBeGreaterThan(0)
	})

	it('keeps a supported provider while naming why only its sibling was skipped', async () => {
		const supported = providerWith(20, 'Berlin Hbf')[0]
		const blocked: OperatorProvider = {
			id: 'blocked', name: 'Leo Express',
			serves: () => ({ providerId: 'blocked' }),
			blocks: () => 'party',
			blockReason: () => 'F\u00fcr Jugendliche fehlt eine g\u00fcltige Altersangabe.',
			day: vi.fn(async () => []),
			bookingLink: () => ({ href: '', precision: 'route-day' }),
		}
		await renderSummary(
			[legFor(BERLIN_GEO, KOELN_GEO)], api(), null, [supported, blocked],
		)
		await openDetails()

		await waitFor(() => expect(screen.getAllByText(/20,00 \u20ac/).length).toBeGreaterThan(0))
		expect(screen.getByText(
			'Leo Express ausgelassen: F\u00fcr Jugendliche fehlt eine g\u00fcltige Altersangabe.',
		)).toBeTruthy()
		expect(blocked.day).not.toHaveBeenCalled()
	})

	/**
	 * Eberswalde -> Koeln, the Mindelheim shape: the RE to Berlin is outside
	 * every operator's network, the ICE corridor behind it is not. The traveller
	 * asked for the ICE part's answer, so the row prices that part and names it
	 * - and only a completed journey with the feeder turns it into a saving.
	 */
	const ARROW = String.fromCodePoint(0x2192)
	const teilstrecke = () => {
		const stopId = (name: string, extId: string, lon: number, lat: number): string =>
			`A=1@O=${name}@X=${Math.round(lon * 1e6)}@Y=${Math.round(lat * 1e6)}@U=80@L=${extId}@`
		const chosen = connection({
			departure: '2026-08-20T06:30:00+02:00',
			arrival: '2026-08-20T12:02:00+02:00',
			changes: 1,
			price: 59,
			legs: [
				leg({
					line: 'RE 3', product: 'REGIONAL', category: 'RE', number: '3',
					from: 'Eberswalde Hbf', to: 'Berlin Hbf', fromExtId: '8010097', toExtId: '8098160',
					departure: '2026-08-20T06:30:00+02:00', arrival: '2026-08-20T07:20:00+02:00',
				}),
				leg({
					line: 'ICE 1000', number: '1000',
					from: 'Berlin Hbf', to: 'Koeln Hbf', fromExtId: '8098160', toExtId: '8000207',
					departure: '2026-08-20T07:34:00+02:00', arrival: '2026-08-20T12:02:00+02:00',
				}),
			],
			// No arrival/departure on the stops: this test is about the part, not
			// about split candidates spending requests on the same mock.
			stopovers: [
				{ id: stopId('Berlin Hbf', '8098160', 13.369549, 52.525589), extId: '8098160', name: 'Berlin Hbf', arrival: null, departure: null },
				{ id: stopId('Koeln Hbf', '8000207', 6.958729, 50.943125), extId: '8000207', name: 'Koeln Hbf', arrival: null, departure: null },
			],
		})
		const summaryLeg: SummaryLeg = {
			key: 'outbound',
			origin: geo('Eberswalde Hbf', 52.834167, 13.797222),
			destination: KOELN_GEO,
			isoDay: '2026-08-20',
			connection: chosen,
			dayPrice: 59,
		}
		return { chosen, summaryLeg }
	}

	it('prices the ICE corridor when the feeder town is outside the operator network', async () => {
		const { summaryLeg } = teilstrecke()
		const flix = providerWith(20, 'Berlin Hbf')
		const { container } = await renderSummary([summaryLeg], api(), null, flix)

		await waitFor(() => expect(flix[0].day).toHaveBeenCalledTimes(1))
		const row = screen.getByText('Weitere Anbieter', { selector: '.check-label' }).closest('.check-line') as HTMLElement
		await waitFor(() => expect(row.textContent).toContain('20,00'))
		expect(row.querySelector('.check-note')?.textContent).toBe(`nur Berlin Hbf ${ARROW} Koeln Hbf`)
		expect(row.classList.contains('is-hit')).toBe(false)
		expect(container.textContent).not.toContain('weniger als bei der DB')
		expect(within(row).queryByRole('button', { name: 'Gesamtpreis prüfen' })).toBeNull()
	})

	it('turns the corridor price into a saving only once the feeder is priced with it', async () => {
		const { summaryLeg } = teilstrecke()
		const flix = providerWith(20, 'Berlin Hbf')
		const feeder = connection({
			departure: '2026-08-20T06:00:00+02:00',
			arrival: '2026-08-20T07:20:00+02:00',
			durationMs: 80 * 60_000,
			price: 12,
			legs: [leg({
				line: 'RE 3', product: 'REGIONAL', category: 'RE', number: '3',
				from: 'Eberswalde Hbf', to: 'Berlin Hbf',
				departure: '2026-08-20T06:00:00+02:00', arrival: '2026-08-20T07:20:00+02:00',
			})],
		})
		const client = api({
			locations: vi.fn(async () => [{ id: 'A=1@O=Berlin Hbf@', extId: '8098160', name: 'Berlin Hbf' }]),
			journeysAt: vi.fn(async () => [feeder]),
		})
		await renderSummary([summaryLeg], client, null, flix)
		const row = screen.getByText('Weitere Anbieter', { selector: '.check-label' }).closest('.check-line') as HTMLElement

		// 12 for the RE at DB plus 20 at the operator against DB's 59 through fare.
		await waitFor(() => expect(row.querySelector('.check-saving')?.textContent).toBe('−27,00 €'))
		// Another operator is an alternative, not the footer price: amount in ink (4b).
		expect(row.querySelector('.check-saving')?.classList.contains('is-plain')).toBe(true)
		expect(row.querySelector('.check-note')?.textContent)
			.toBe('FlixTrain · Gesamtreise 32,00 € statt 59,00 €')
		// The feeder and the automatic D-Ticket purchase check each ask once.
		expect(client.journeysAt).toHaveBeenCalledTimes(2)
		expect(within(row).getByText('Anreise mit der Bahn')).toBeTruthy()
		expect(within(row).queryByRole('button', { name: 'Diese Gesamtreise verwenden' })).toBeNull()
	})

	it('compares an operator against the checked D-Ticket share, not the regular DB fare', async () => {
		const chosen = connection({
			departure: '2026-08-20T08:00:00+02:00',
			arrival: '2026-08-20T13:00:00+02:00',
			price: 40,
			legs: [leg({
				product: 'ICE', from: 'Berlin Hbf', to: 'Koeln Hbf',
				departure: '2026-08-20T08:00:00+02:00',
				arrival: '2026-08-20T13:00:00+02:00',
			})],
		})
		const client = api({
			journeysAt: vi.fn(async (_from, _to, _at, options, extras) => {
				if (options.deutschlandTicketOnly) return []
				return extras?.deutschlandTicketOwned ? [{ ...chosen, price: 30 }] : [chosen]
			}),
		})
		await renderSummary([{
			...legFor(BERLIN_GEO, KOELN_GEO), connection: chosen, dayPrice: 40,
		}], client, null, providerWith(35, 'Berlin Hbf'), true)
		await openDetails()

		await waitFor(() => expect(screen.getByText(/5,00 \u20ac mehr als bei der DB/)).toBeTruthy())
		expect(screen.queryByText(/5,00 \u20ac weniger als bei der DB/)).toBeNull()
	})
})

/**
 * DB's own questions, asked only of a DB leg.
 *
 * A Deutschlandticket is a DB tariff and buys nothing on another operator's
 * train, so offering the check beside one invites the traveller to deduct a
 * discount that does not exist.
 */
describe('checks that belong to DB only', () => {
	const geo = (name: string, lat: number, lon: number): Station =>
		({ id: `A=1@O=${name}@`, extId: name, name, lat, lon })

	const operatorLeg: SummaryLeg = {
		key: 'outbound',
		origin: geo('Berlin Hbf', 52.525589, 13.369549),
		destination: geo('Koeln Hbf', 50.943125, 6.958729),
		isoDay: '2026-08-20',
		connection: null,
		dayPrice: 40,
		operatorTrip: {
			id: 'trip-1',
			providerId: 'stub',
			operator: 'FlixTrain',
			departure: '2026-08-20T08:00:00+02:00',
			arrival: '2026-08-20T13:00:00+02:00',
			durationMs: 5 * 3600_000,
			price: 22.98,
			changes: 0,
			departureStation: 'Berlin Suedkreuz',
			arrivalStation: 'Koeln Hbf',
			departureStopId: 'berlin-suedkreuz',
			arrivalStopId: 'koeln-hbf',
		},
	}

	it('hides the Deutschlandticket check on a leg bought elsewhere', async () => {
		await renderSummary([operatorLeg], api(), null)
		expect(screen.queryByText('Deutschlandticket')).toBeNull()
	})

	it('hides the split-ticket check too, which needs a DB connection', async () => {
		await renderSummary([operatorLeg], api(), null)
		expect(screen.queryByText(/Split-Ticket/)).toBeNull()
	})

	it('opens an exact session-bound checkout for an independently found operator trip', async () => {
		const open = vi.fn(async () => undefined)
		const exactTrip = {
			...operatorLeg.operatorTrip!,
			providerId: 'european-sleeper',
			operator: 'European Sleeper',
			departureStation: 'Berlin Hbf',
			arrivalStation: 'Koeln Hbf',
			departureStopId: 'berlin',
			arrivalStopId: 'koeln',
			booking: {
				href: 'bahnsparer-seller://open?state=exact-european-sleeper',
				precision: 'fare' as const,
			},
		}
		const provider: OperatorProvider = {
			id: 'european-sleeper',
			name: 'European Sleeper',
			serves: () => ({ providerId: 'european-sleeper' }),
			blocks: () => null,
			day: vi.fn(async () => [{
				...exactTrip,
				booking: {
					href: 'bahnsparer-seller://open?state=fresh-european-sleeper',
					precision: 'fare' as const,
				},
			}]),
			bookingLink: (_route, _day, _options, trip) => trip?.booking ?? {
				href: '', precision: 'fare',
			},
		}
		const sellers: SellerQuoteRegistry = {
			providers: [],
			aliases: () => [],
			rates: {
				rates: async () => ({
					kind: 'failure' as const,
					failure: { code: 'network' as const, retryable: true },
				}),
				toApproximateEur: async () => null,
				savingAgainstEuro: async () => null,
			},
			checkout: { open },
		}

		await renderSummary(
			[{ ...operatorLeg, operatorTrip: exactTrip }], api(), null, [provider], false,
			noReservationProviders(), sellers,
		)
		await userEvent.click(screen.getByRole('button', { name: 'Bei European Sleeper buchen' }))
		expect(open).toHaveBeenCalledWith(
			'bahnsparer-seller://open?state=fresh-european-sleeper',
		)
		expect(provider.day).toHaveBeenCalledTimes(1)
	})

	it('adds a rail-only connector before calling the fare a total', async () => {
		const connector = connection({
			departure: '2026-08-20T03:30:00Z',
			arrival: '2026-08-20T05:30:00Z',
			durationMs: 2 * 3600_000,
			price: 5,
			legs: [leg({
				product: 'REGIONAL', category: 'RE', line: 'RE 3',
				departure: '2026-08-20T03:30:00Z', arrival: '2026-08-20T05:30:00Z',
			})],
		})
		const client = api({
			locations: vi.fn(async () => [{
				id: 'A=1@O=Berlin Suedkreuz@', extId: 'berlin-suedkreuz', name: 'Berlin Suedkreuz',
			}]),
			journeysAt: vi.fn(async () => [connector]),
		})
		await renderSummary([operatorLeg], client, null)
		expect(screen.queryByRole('button', { name: 'Gesamtpreis pr\u00fcfen' })).toBeNull()

		await waitFor(() => expect(screen.getAllByText('27,98 \u20ac')).toHaveLength(2))
		expect(client.journeysAt).toHaveBeenCalledTimes(1)
		expect(screen.getByText(/mindestens 30 Minuten/)).toBeTruthy()
		expect(screen.getByText(/Fahrgastrechte/)).toBeTruthy()
	})

	it('includes the Deutschlandticket in the shared check on an ordinary DB leg', async () => {
		await renderSummary([outboundLeg()], api(), null, noFlix(), true)
		await openDetails()
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
		expect(screen.getByText('Deutschlandticket', { selector: '.check-label' })).toBeTruthy()
	})
})

describe('the fare question after tracking', () => {
	const trackProps = (legs: SummaryLeg[], onTrackedFare: (connection: Connection, fare: number) => void) => ({
		legs,
		api: api(),
		vendoApi: makeVendoApi(),
		operators: [] as OperatorProvider[],
		hiddenOperators: [] as string[],
		options: defaultFareOptions(),
		ownsDeutschlandTicket: false,
		nights: null,
		onEdit: vi.fn(),
		onTrackJourney: vi.fn(),
		onTrackedFare,
	})
	const withoutPrice = () => outboundLeg({
		connection: connection({ price: null }),
		dayPrice: null,
	})
	const operatorJourney = (): SummaryLeg => outboundLeg({
		connection: null,
		dayPrice: 29,
		operatorTrip: {
			id: 'mav-trip-1',
			providerId: 'mav',
			operator: 'M\u00c1V',
			departure: '2026-08-20T06:00:00Z',
			arrival: '2026-08-20T10:00:00Z',
			durationMs: 4 * 3600_000,
			price: 29,
			changes: 0,
			departureStation: 'Koeln Hbf',
			arrivalStation: 'Hamburg Hbf',
			departureStopId: '8000207',
			arrivalStopId: '8002549',
			itinerary: { legs: [{
				mode: 'rail',
				origin: { identifiers: ['eva:8000207'], displayName: 'Koeln Hbf' },
				destination: { identifiers: ['eva:8002549'], displayName: 'Hamburg Hbf' },
				departure: '2026-08-20T06:00:00Z',
				arrival: '2026-08-20T10:00:00Z',
				trainCategory: 'EC',
				trainNumber: '172',
			}] },
		},
	})

	it('tracks an independently discovered provider journey through Fahrten', async () => {
		const onTrackJourney = vi.fn()
		render(<TripSummary {...trackProps([operatorJourney()], vi.fn())} onTrackJourney={onTrackJourney} />)

		await userEvent.click(screen.getByRole('checkbox', { name: 'Fahrt verfolgen' }))

		expect(onTrackJourney).toHaveBeenCalledTimes(1)
		const tracked = onTrackJourney.mock.calls[0][0] as Connection
		expect(tracked.price).toBe(29)
		expect(tracked.legs).toHaveLength(1)
		expect(tracked.legs[0]).toMatchObject({
			line: 'EC 172',
			operator: 'M\u00c1V',
			fromExtId: '8000207',
			toExtId: '8002549',
		})
	})

	it('asks once for the fare when the tracked connection has no usable price', async () => {
		const onTrackedFare = vi.fn()
		render(<TripSummary {...trackProps([withoutPrice()], onTrackedFare)} />)

		await userEvent.click(screen.getByRole('checkbox', { name: 'Fahrt verfolgen' }))
		const input = screen.getByLabelText(/Fahrpreis für diese Fahrt/)
		await userEvent.type(input, '89,90')
		await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

		expect(onTrackedFare).toHaveBeenCalledTimes(1)
		const [tracked, fare] = onTrackedFare.mock.calls[0]
		expect(tracked.departure).toBe('2026-08-20T06:00:00Z')
		expect(fare).toBeCloseTo(89.9)
		expect(screen.queryByLabelText(/Fahrpreis für diese Fahrt/)).toBeNull()
	})

	it('asks nothing when the search price already fills the fare', async () => {
		const onTrackedFare = vi.fn()
		render(<TripSummary {...trackProps([outboundLeg()], onTrackedFare)} />)

		await userEvent.click(screen.getByRole('checkbox', { name: 'Fahrt verfolgen' }))
		expect(screen.queryByLabelText(/Fahrpreis/)).toBeNull()
	})

	it('lets the question be put off without a value', async () => {
		const onTrackedFare = vi.fn()
		render(<TripSummary {...trackProps([withoutPrice()], onTrackedFare)} />)

		await userEvent.click(screen.getByRole('checkbox', { name: 'Fahrt verfolgen' }))
		await userEvent.click(screen.getByRole('button', { name: 'Später' }))

		expect(onTrackedFare).not.toHaveBeenCalled()
		expect(screen.queryByLabelText(/Fahrpreis/)).toBeNull()
	})

	it('records both directions from one switch and asks their fares one after the other', async () => {
		const onTrackJourney = vi.fn()
		const onTrackedFare = vi.fn()
		const legs = [
			withoutPrice(),
			inboundLeg({
				connection: connection({
					departure: '2026-08-25T14:00:00Z', arrival: '2026-08-25T18:00:00Z', price: null,
				}),
				dayPrice: null,
			}),
		]
		render(<TripSummary {...trackProps(legs, onTrackedFare)} onTrackJourney={onTrackJourney} />)

		const follow = screen.getByRole('checkbox', { name: 'Fahrten verfolgen' }) as HTMLInputElement
		expect(follow.checked).toBe(false)
		await userEvent.click(follow)
		expect(onTrackJourney).toHaveBeenCalledTimes(2)
		expect(onTrackJourney).toHaveBeenNthCalledWith(1, legs[0].connection)
		expect(onTrackJourney).toHaveBeenNthCalledWith(2, legs[1].connection)
		expect(follow.checked).toBe(true)
		expect(follow.disabled).toBe(true)

		// One quiet question at a time, each naming its direction.
		const form = () => screen.getByLabelText(/Fahrpreis für diese Fahrt/).closest('form') as HTMLElement
		expect(form().textContent).toMatch(/^Hinfahrt · /)
		await userEvent.type(screen.getByLabelText(/Fahrpreis für diese Fahrt/), '89,90')
		await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
		expect(onTrackedFare).toHaveBeenCalledTimes(1)
		expect(onTrackedFare.mock.calls[0][0]).toBe(legs[0].connection)
		expect(form().textContent).toMatch(/^Rückfahrt · /)
		await userEvent.click(screen.getByRole('button', { name: 'Später' }))
		expect(screen.queryByLabelText(/Fahrpreis/)).toBeNull()
		expect(onTrackedFare).toHaveBeenCalledTimes(1)
	})

	it('reads the tracking switch as on when every chosen connection is already tracked', () => {
		const legs = [outboundLeg(), inboundLeg()]
		render(
			<TripSummary
				{...trackProps(legs, vi.fn())}
				trackedKeys={legs.map(leg => trackingKey(leg.connection as Connection) as string)}
			/>,
		)
		const follow = screen.getByRole('checkbox', { name: 'Fahrten verfolgen' }) as HTMLInputElement
		expect(follow.checked).toBe(true)
		expect(follow.disabled).toBe(true)
	})

	it('rejects a fare of zero instead of storing it', async () => {
		const onTrackedFare = vi.fn()
		render(<TripSummary {...trackProps([withoutPrice()], onTrackedFare)} />)

		await userEvent.click(screen.getByRole('checkbox', { name: 'Fahrt verfolgen' }))
		await userEvent.type(screen.getByLabelText(/Fahrpreis für diese Fahrt/), '0')
		await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

		expect(onTrackedFare).not.toHaveBeenCalled()
		expect(screen.getByRole('alert').textContent).toMatch(/größer als 0/)
	})
})

describe('the missed-connection preview', () => {
	const tightTrip = () => connection({
		changes: 1,
		legs: [
			leg({ to: 'Fulda', toExtId: '8000115', arrival: '2026-08-20T08:00:00Z' }),
			leg({
				line: 'ICE 88', number: '88', from: 'Fulda', fromExtId: '8000115',
				departure: '2026-08-20T08:07:00Z', arrival: '2026-08-20T10:00:00Z',
			}),
		],
	})

	it('offers the check at a tight transfer and answers with the next arrival', async () => {
		const locations = vi.fn(async () => [{ id: 'A=1@O=Fulda@', extId: '8000115', name: 'Fulda' }])
		const alternative = connection({
			changes: 0,
			departure: '2026-08-20T08:30:00Z', arrival: '2026-08-20T10:52:00Z',
			legs: [leg({
				line: 'ICE 90', number: '90', from: 'Fulda', fromExtId: '8000115',
				departure: '2026-08-20T08:30:00Z', arrival: '2026-08-20T10:52:00Z',
			})],
		})
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [alternative])
		await renderSummary([outboundLeg({ connection: tightTrip() })], api({ locations, journeysAt }))

		expect(screen.queryByRole('button', { name: 'Nächste Verbindung prüfen' })).toBeNull()

		expect(await screen.findByText(/ICE 90/)).toBeTruthy()
		expect(screen.getByText(/\+52 min später/)).toBeTruthy()
		expect(journeysAt.mock.calls.some(call => call[0] === 'A=1@O=Fulda@')).toBe(true)
		// The destination station is already known, so only Fulda is looked up.
		expect(locations).toHaveBeenCalledTimes(1)
	})

	it('offers no check when every transfer is comfortable', async () => {
		const roomy = connection({
			changes: 1,
			legs: [
				leg({ to: 'Fulda', toExtId: '8000115', arrival: '2026-08-20T08:00:00Z' }),
				leg({
					line: 'ICE 88', number: '88', from: 'Fulda', fromExtId: '8000115',
					departure: '2026-08-20T08:40:00Z', arrival: '2026-08-20T10:00:00Z',
				}),
			],
		})
		await renderSummary([outboundLeg({ connection: roomy })])
		expect(screen.queryByRole('button', { name: 'Nächste Verbindung prüfen' })).toBeNull()
	})

	it('says when no later connection was found instead of going quiet', async () => {
		const locations = vi.fn(async () => [{ id: 'A=1@O=Fulda@', extId: '8000115', name: 'Fulda' }])
		const journeysAt = vi.fn(async () => [])
		await renderSummary([outboundLeg({ connection: tightTrip() })], api({ locations, journeysAt }))

		expect(await screen.findByText(/keine spätere Verbindung/)).toBeTruthy()
	})
})

// mydealz request, 2026-09-08: a personal DB voucher lowers the DB total, one
// code per booking, and the pay bar says the code still has to be typed.
describe('a personal DB voucher on the total', () => {
	it('lowers each DB leg above the minimum and says the code is entered at bahn.de', async () => {
		const { container } = await renderSummary([outboundLeg()], api(), 5, noFlix(), false,
			noReservationProviders(), undefined, undefined, {}, [{ amount: 10, minimum: 29.99 }])
		// The 40 EUR leg pays 30 - on the row and as the total.
		expect(container.querySelector('.trip-total-value')?.textContent).toBe('30,00 €')
		expect(screen.getByText('mit Gutschein statt 40,00 €')).toBeTruthy()
		expect(screen.getByText(/mit DB-Gutschein/)).toBeTruthy()
	})

	it('leaves a total below the minimum untouched and silent', async () => {
		await renderSummary([outboundLeg()], api(), 5, noFlix(), false, noReservationProviders(),
			undefined, undefined, {}, [{ amount: 10, minimum: 49.99 }])
		expect(screen.getAllByText('40,00 €').length).toBeGreaterThan(0)
		expect(screen.queryByText(/mit DB-Gutschein/)).toBeNull()
	})
})

// mydealz 2026-09-08: two readers took a missing Ticket-Shops row for a
// failed check. The row now stays and says why no shop was asked.
describe('the Ticket-Shops row when no shop is asked', () => {
	const registry = (code: 'route' | 'party'): SellerQuoteRegistry => ({
		providers: [{
			id: 'pkp', name: 'PKP Intercity',
			blocks: () => ({ code, reason: null }),
			quotes: vi.fn(async () => ({ kind: 'success' as const, quotes: [] })),
		}],
		aliases: (id, _name) => [`pkp:${id}`],
		rates: {
			rates: async () => ({ kind: 'failure', failure: { code: 'network', retryable: true } }),
			toApproximateEur: async () => null,
			savingAgainstEuro: async () => null,
		},
		checkout: null,
	})

	it('names the route as the reason', async () => {
		await renderSummary([outboundLeg()], api(), null, noFlix(), false, noReservationProviders(), registry('route'))
		const row = screen.getByText('Ticket-Shops', { selector: '.check-label' }).closest('.check-line') as HTMLElement
		expect(row.textContent).toContain('kein Shop verkauft diese Strecke')
		expect(row.classList.contains('is-hit')).toBe(false)
	})

	it('names the party as the reason', async () => {
		await renderSummary([outboundLeg()], api(), null, noFlix(), false, noReservationProviders(), registry('party'))
		expect(screen.getByText('kein Shop kann diese Reisenden berechnen')).toBeTruthy()
	})
})

it('adds the regional ticket sparcheck without replacing the selected fare footer', async () => {
	const departure = '2026-10-07T11:05:00+02:00'
	const arrival = '2026-10-07T12:47:00+02:00'
	const selected = connection({ departure, arrival, price: 31, legs: [leg({
		line: 'RE 1', product: 'REGIONAL', category: 'RE', number: '4044',
		from: 'M\u00fcnchen Hbf', to: 'N\u00fcrnberg Hbf', fromExtId: '8000261', toExtId: '8000284', departure, arrival,
	})] })
	const { fareQuoteItinerary } = await import('../../src/lib/types.js')
	const client = api({ fareLadder: vi.fn(async (_token, _date, options) => [{
		name: 'Bayern-Ticket', firstClass: false, price: 34, conditions: [], partial: false,
		requiresSecondClassTicket: false, isBahnCardOffer: false, bahncardSaving: null,
		regionalEvidence: { itinerary: fareQuoteItinerary(selected), currency: 'EUR', explicitlyUnavailable: false, coverageKnown: true, classKnown: true,
			partyKey: JSON.stringify(options.travellers),
			conditions: [{ shortText: 'Gilt am 07.10.2026 ab 9:00-3:00 Uhr des Folgetages', longText: '', type: 'GUELTIGKEIT' }],
		},
	}]) })
	const { container } = await renderSummary([outboundLeg({ connection: selected, isoDay: '2026-10-07' })], client)
	expect(await screen.findByRole('button', { name: 'Alle L\u00e4nder-Tickets ansehen' })).not.toBeNull()
	expect(await screen.findByRole('link', { name: 'Bayern-Ticket bei DB ausw\u00e4hlen' })).not.toBeNull()
	expect(container.querySelector('.trip-pay')?.textContent).toContain('31,00')
	expect(client.fareLadder).toHaveBeenCalledTimes(1)
})

/**
 * The leg card owns the row's details and share answer, so switching the leg
 * to an operator trip and back does not reset either.
 */
describe('the leg card across an operator switch', () => {
	const sellers: SellerQuoteRegistry = {
		providers: [],
		aliases: () => [],
		rates: {
			rates: async () => ({
				kind: 'failure' as const,
				failure: { code: 'network' as const, retryable: true },
			}),
			toApproximateEur: async () => null,
			savingAgainstEuro: async () => null,
		},
		checkout: { open: async () => undefined },
	}
	const card = (summaryLeg: SummaryLeg) => (
		<LegCard
			leg={summaryLeg}
			roundTrip={false}
			operators={[]}
			hiddenOperators={[]}
			options={defaultFareOptions()}
			ownsDeutschlandTicket={false}
			sellerRegistry={sellers}
			searchFirstClass={false}
			onEdit={vi.fn()}
		/>
	)

	it('keeps the details open and the share answer after an operator trip and back', async () => {
		const dbLeg = outboundLeg()
		const operatorLeg: SummaryLeg = {
			...dbLeg,
			operatorTrip: {
				id: 'trip-1',
				providerId: 'stub',
				operator: 'FlixTrain',
				departure: '2026-08-20T08:00:00+02:00',
				arrival: '2026-08-20T13:00:00+02:00',
				durationMs: 5 * 3600_000,
				price: 22.98,
				changes: 0,
				departureStation: 'Koeln Hbf',
				arrivalStation: 'Hamburg Hbf',
				departureStopId: 'koeln-hbf',
				arrivalStopId: 'hamburg-hbf',
			},
		}
		openShareSheet.mockResolvedValueOnce('copied')
		const { rerender } = render(card(dbLeg))
		await act(async () => { await Promise.all([loadDelayTable(), loadScoreModel()]) })

		await openDetails()
		await userEvent.click(screen.getByRole('button', { name: 'Verbindung teilen' }))
		expect(await screen.findByText('Kopiert')).not.toBeNull()

		rerender(card(operatorLeg))
		expect(screen.queryByRole('button', { name: 'Verbindung teilen' })).toBeNull()
		rerender(card(dbLeg))

		const details = screen.getAllByRole('button').filter(button => button.hasAttribute('aria-expanded'))
		expect(details[0]?.getAttribute('aria-expanded')).toBe('true')
		expect(screen.getByText('Kopiert')).not.toBeNull()
	})
})
