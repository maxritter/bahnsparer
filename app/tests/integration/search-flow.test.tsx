import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { windowLabel } from '../../src/components/SearchWhen.js'
import { addDays, berlinOffsetMs, MAX_RANGE_DAYS, todayInBerlin } from '../../src/lib/calendar.js'
import { cacheKey, type CachedDay, type SavedRouteSearch } from '../../src/lib/history.js'
import { optionsFromSettings, SETTINGS_VERSION } from '../../src/lib/settings.js'
import { emptyAppState } from '../../src/lib/storage.js'
import { BAHNCARD_LABELS } from '../../src/lib/labels.js'
import { noFilters, REGIONAL_PRODUCTS, type Connection, type DayFares, type FareInterval, type FareOptions } from '../../src/lib/types.js'

// The app talks to native storage and to DB. Both are stood in for here so the
// test can drive the real search flow rather than a re-implementation of it.
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
	registerPlugin: vi.fn(() => ({ setTheme: vi.fn(async () => undefined) })),
}))
vi.mock('@capacitor/app', () => ({
	App: {
		addListener: vi.fn(async () => ({ remove: vi.fn() })),
		// The real plugin has this; the app reads it for a share that cold-starts it.
		getLaunchUrl: vi.fn(async () => null),
	},
}))
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: vi.fn(), set: vi.fn() } }))
vi.mock('@capacitor/background-runner', () => ({ BackgroundRunner: { dispatchEvent: vi.fn() } }))
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: { checkPermissions: vi.fn(async () => ({ display: 'granted' })), schedule: vi.fn() },
}))

const KOELN = { id: 'A=1@O=Koeln Hbf@', extId: '8000207', name: 'Koeln Hbf' }
const HAMBURG = { id: 'A=1@O=Hamburg Hbf@', extId: '8002549', name: 'Hamburg Hbf' }
const HANNOVER = { id: 'A=1@O=Hannover Hbf@', extId: '8000152', name: 'Hannover Hbf' }

/**
 * A connection that actually runs on the day it was asked for.
 *
 * Dating every fixture the same means the return leg departs before the
 * outbound arrives, and the flow correctly refuses it - which is a real rule
 * firing on a fake timetable rather than a bug worth reproducing.
 */
const connection = (isoDay: string, price: number, hours: number): Connection => {
	const departure = `${isoDay}T06:00:00Z`
	const arrival = `${isoDay}T${String(6 + hours).padStart(2, '0')}:00:00Z`
	return {
		departure,
		arrival,
		durationMs: hours * 3600_000,
		changes: 0,
		price,
		refreshToken: `fare:${isoDay}:${price}`,
		legs: [{
			line: 'ICE 1', product: 'ICE', from: 'A', to: 'B', departure, arrival,
			fromPlatform: null, toPlatform: null, direction: null,
			amenities: [], occupancy: null, cancelled: false,
		}],
		stopovers: [],
		occupancy: null,
		notices: [],
		hasPartialPrice: false,
		cancelled: false,
	} as Connection
}

const fixtureDepartureInBerlin = (isoDay: string): string => `${isoDay}T${new Intl.DateTimeFormat('en-GB', {
	timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).format(new Date(`${isoDay}T06:00:00Z`))}`

/**
 * Holds every day request open, so the test can change a filter while the scan
 * is genuinely still in flight. That is the only state in which the race exists.
 */
let gate: { promise: Promise<void>, release: () => void } | null = null
let gatedFrom: string | null = null
let gatedFirstClassOnly = false
let requestedFrom: string[] = []
/** DB's reported sales horizon, when a test wants one (user report, 2026-09-08). */
let mockLastBookableDay: string | null = null
let requestedOptions: FareOptions[] = []
let requestedJourneysAt: string[] = []
/** Every exact-connection request with the flags the summary checks add. */
let requestedJourneyCalls: Array<{ options: FareOptions, extras?: { deutschlandTicketOwned?: boolean } }> = []
let dbListsFlix = false

const openGate = (from: string | null = null, firstClassOnly = false): void => {
	let release = (): void => {}
	const promise = new Promise<void>(resolve => { release = resolve })
	gate = { promise, release }
	gatedFrom = from
	gatedFirstClassOnly = firstClassOnly
}

const interval = (connections: Connection[]): FareInterval =>
	({
		from: '', to: '',
		price: Math.min(...connections.map(item => item.price as number)),
		isBest: true, partial: false, connections,
	})

vi.mock('../../src/lib/db-api.js', async () => {
	const actual = await vi.importActual<typeof import('../../src/lib/db-api.js')>('../../src/lib/db-api.js')
	return {
		...actual,
		createDbApi: () => ({
			locations: vi.fn(async () => [KOELN, HAMBURG, HANNOVER]),
			journeysAt: vi.fn(async (
				_f: string, _t: string, requestAt: string, options: FareOptions,
				extras?: { deutschlandTicketOwned?: boolean },
			) => {
				requestedJourneysAt.push(requestAt)
				requestedJourneyCalls.push({ options, extras })
				if (options.deutschlandTicketOnly) return []
				const isoDay = requestAt.slice(0, 10)
				const found = connection(isoDay, 35, 2)
				if (isoDay !== todayInBerlin()) return [found]
					const now = new Date()
					const endOfBerlinDay = Date.parse(`${todayInBerlin(now)}T23:59:59.999Z`) -
						berlinOffsetMs(now)
					const departureMs = Math.min(now.getTime() + 5 * 60_000, endOfBerlinDay)
					const departure = new Date(departureMs).toISOString()
					return [{
						...found,
						departure,
						arrival: new Date(endOfBerlinDay).toISOString(),
						durationMs: endOfBerlinDay - departureMs,
					}]
			}),
			fareLadder: vi.fn(async (refreshToken: string, _departure: string, options: FareOptions) => [{
				name: 'Super Sparpreis',
				firstClass: options.firstClass,
				price: Number(refreshToken.split(':').at(-1)),
				conditions: [],
				partial: false,
				requiresSecondClassTicket: false,
				bahncardSaving: null,
				isBahnCardOffer: false,
				acceptsDeutschlandTicketAsBase: false,
			}]),
			bestPriceForDay: vi.fn(async (
				_f: string, _t: string, isoDay: string, options: FareOptions,
			): Promise<DayFares> => {
				requestedFrom.push(_f)
				requestedOptions.push(options)
				if (
					gate &&
					(gatedFrom === null || gatedFrom === _f) &&
					(!gatedFirstClassOnly || options.firstClass)
				) await gate.promise
				const low = options.firstClass ? 28 : 20
				const high = options.firstClass ? 58 : 50
				const cheap = connection(isoDay, low, 9)
				if (dbListsFlix) cheap.legs = [{
					...cheap.legs[0],
					line: 'FLX 20',
					operator: 'FlixTrain GmbH',
				}]
				return {
					isoDay,
					messages: [],
					lastBookableDay: mockLastBookableDay,
					// A cheap slow train and a dearer fast one, so a duration filter
					// changes which price the grid shows.
					intervals: [interval([cheap, connection(isoDay, high, 2)])],
				}
			}),
		}),
	}
})

const { App } = await import('../../src/App.js')

beforeEach(() => {
	localStorage.clear()
	// A stored state, so the intro does not overlay the search. The shipped
	// default already opens on one week.
	localStorage.setItem('bahnsparer.state', JSON.stringify({ settings: {} }))
	gate = null
	gatedFrom = null
	gatedFirstClassOnly = false
	requestedFrom = []
	requestedOptions = []
	requestedJourneysAt = []
	requestedJourneyCalls = []
	dbListsFlix = false
	mockLastBookableDay = null
})

const search = async (user: ReturnType<typeof userEvent.setup>) => {
	await user.click(screen.getByLabelText('Startbahnhof'))
	await user.paste('Koeln')
	await user.click(await screen.findByText('Koeln Hbf'))
	await user.click(screen.getByLabelText('Zielbahnhof'))
	await user.paste('Hamburg')
	await user.click(await screen.findByText('Hamburg Hbf'))
	await user.click(screen.getByRole('button', {
		name: /Preise f.r \d+ Tage suchen|Verbindungen am Reisetag zeigen|Preise für Hin- und Rückfahrt suchen/,
	}))
}

describe('the search flow', () => {
	it('exposes the work area and explains the default search', async () => {
		render(<App />)
		await settledDefaults()

		expect(screen.getByRole('main')).toBeTruthy()
		expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
			'Suche', 'Preise', 'Fahrten', 'Profil',
		])
		expect(screen.queryByRole('tab', { name: 'Bahnhof' })).toBeNull()
		expect(screen.getByRole('button', { name: 'Preise für 7 Tage suchen' })).toBeTruthy()
		// The search action already names seven days; the calendar repeats the
		// count only while a range is being chosen.
		expect(screen.queryByText('7 Tage im Vergleich')).toBeNull()
		expect(screen.queryByText('Nachtzüge ausgeblendet')).toBeNull()
	})

	it('shows the unfiltered cheapest fare', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await search(user)
		await waitFor(() => expect(screen.getAllByLabelText(/20,00 Euro/).length).toBeGreaterThan(0), { timeout: 10_000 })
	})

	it('ignores a cached Flix headline and prices live DB cells without hidden Flix trains', {
		timeout: 25_000,
	}, async () => {
		const state = emptyAppState()
		state.settings.defaults.filters = { ...noFilters(), hiddenOperators: ['flix'] }
		const options = optionsFromSettings(state.settings)
		const cachedDay: CachedDay = {
			price: 9.99,
			durationMs: 9 * 3600_000,
			changes: 0,
			partial: false,
			intervals: [{ from: '', to: '', price: 9.99, isBest: true, partial: false }],
		}
		state.cache = {
			[cacheKey(KOELN.id, HAMBURG.id, options)]: {
				storedAt: Date.now(),
				days: Object.fromEntries(Array.from({ length: 8 }, (_, index) => [
					addDays(todayInBerlin(), index), cachedDay,
				])),
			},
		}
		localStorage.setItem('bahnsparer.state', JSON.stringify(state))
		dbListsFlix = true
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()
		await search(user)

		await waitFor(() => expect(screen.getAllByLabelText(/50,00 Euro/).length).toBeGreaterThan(0), {
			timeout: 12_000,
		})
		expect(screen.queryAllByLabelText(/9,99 Euro|20,00 Euro/)).toHaveLength(0)
		expect(requestedFrom.length).toBeGreaterThan(0)
	})

	it('keeps the search summary at the top when moving from Tag to Zug', { timeout: 25_000 }, async () => {
		const original = Element.prototype.scrollIntoView
		const targets: Element[] = []
		Element.prototype.scrollIntoView = function () { targets.push(this) }
		try {
			const user = userEvent.setup()
			render(<App />)
			await search(user)
			await settled()

			const pricedDays = await screen.findAllByLabelText(/20,00 Euro/)
			await user.click(pricedDays[0])
			await user.click(screen.getByRole('button', { name: /Verbindungen am/ }))

			await waitFor(() => expect(targets.some(target =>
				target.classList.contains('trip-flow'))).toBe(true))
		} finally {
			if (original) Element.prototype.scrollIntoView = original
			else delete (Element.prototype as Partial<Pick<Element, 'scrollIntoView'>>).scrollIntoView
		}
	})

	it('never turns an ICE into a zero-euro D-Ticket connection', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await openOptions(user)
		await user.click(screen.getByLabelText('D-Ticket vorhanden f\u00fcr Person 1'))
		await applyOptions(user)
		await search(user)
		await settled()

		const pricedDays = await screen.findAllByLabelText(/20,00 Euro/)
		await user.click(pricedDays[0])
		await user.click(screen.getByRole('button', { name: /Verbindungen am/ }))
		await waitFor(() => expect(requestedOptions.some(option =>
			option.deutschlandTicketOnly)).toBe(true))
		await waitFor(() => expect(screen.queryByText(
			/Die App pr\u00fcft Deutschlandticket-Verbindungen/,
		)).toBeNull())

		expect(screen.getAllByText('ICE 1').length).toBeGreaterThan(0)
		expect(screen.queryAllByText('0,00 \u20ac')).toHaveLength(0)
		expect(document.querySelector('.connection-price-source')).toBeNull()
		expect(screen.getAllByText('20,00 \u20ac').length).toBeGreaterThan(0)
	})

	it('applies changed search defaults immediately when returning from the profile', { timeout: 35_000 }, async () => {
		// A stored two-week preference from an older build no longer applies:
		// every search opens on one week, extended in the date fields alone.
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			settings: { version: SETTINGS_VERSION, defaults: { weeks: 2 } },
		}))
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()
		await search(user)
		await settled()

		await user.click(screen.getByRole('tab', { name: /Profil/ }))
		await user.click(screen.getByRole('button', { name: /^Reisende & Klasse/ }))
		await user.click(within(screen.getByRole('group', { name: 'Standardklasse' }))
			.getByRole('button', { name: '1. Klasse' }))
		await user.click(screen.getByRole('button', { name: 'Fertig' }))
		await user.click(screen.getByRole('tab', { name: /Suche/ }))

		// The completed search reopened as an editable query with the changed
		// default applied, still on the fixed one-week opening.
		expect(screen.getByLabelText('Startbahnhof')).toBeTruthy()
		expect(screen.getAllByText(/1 Erwachsener · 1\. Klasse/).length).toBeGreaterThan(0)
		expect(screen.getByRole('button', { name: defaultRangeName() })).toBeTruthy()
		// The loaded prices answer the old class, so the button asks to reload.
		expect(screen.getByRole('button', { name: 'Preise neu laden' })).toBeTruthy()
	})

	it('preserves a completed search after a profile visit with no default change', { timeout: 25_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await search(user)
		await settled()
		await user.click(screen.getByRole('tab', { name: /Profil/ }))
		await user.click(screen.getByRole('tab', { name: /Suche/ }))
		expect(screen.getByRole('region', { name: 'Suchergebnis' })).toBeTruthy()
		expect(screen.queryByLabelText('Startbahnhof')).toBeNull()
	})

	/**
	 * The comparison row is a CHOICE, not a new search.
	 *
	 * It used to re-run the whole calendar in first class - a second scan of one
	 * request per day - to answer a question already answered for the day on
	 * screen, and it replaced the second-class prices the traveller was
	 * comparing against with first-class ones.
	 */
	it('picks the first-class connection without re-scanning the calendar', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await search(user)
		await settled()

		const pricedDays = await screen.findAllByLabelText(/20,00 Euro/)
		await user.click(pricedDays[2])
		// The trains live on the Zug step now; the day step only chooses the day.
		await user.click(screen.getByRole('button', { name: /Verbindungen am/ }))
		const openedDay = await screen.findByRole('heading', { name: /\d{1,2}\./ })
		const openedDayName = openedDay.textContent as string
		const comparison = (await screen.findByText('Gleicher Zug \u00b7 1. Klasse'))
			.closest('li') as HTMLElement
		const choose = within(comparison).getByRole('button', { name: 'W\u00e4hlen' })
		// The class is said once in the day head; only the row in the OTHER
		// class carries a tag (2026-08 design).
		expect(document.querySelector('.flow-day-copy > .caption:not(.flow-day-route)')?.textContent)
			.toMatch(/2\. Klasse \u00b7 1\. Klasse im Vergleich/)
		expect(screen.queryAllByText('2. Klasse', { selector: '.travel-class-tag' })).toHaveLength(0)
		expect(screen.getByText('1. Klasse', { selector: '.travel-class-tag' })).toBeTruthy()

		// One day request per calendar day plus the one first-class comparison
		// for the opened day. Choosing the row must add none.
		const dayRequests = requestedOptions.length
		await user.click(choose)

		await waitFor(() => {
			expect(within(choose.closest('li') as HTMLElement)
				.getByRole('button', { name: 'Gew\u00e4hlt' })).toBeTruthy()
		}, { timeout: 15_000 })

		expect(requestedOptions.length).toBe(dayRequests)
		// The day the traveller opened, and the second-class prices they were
		// comparing against, both stay exactly where they were.
		expect(screen.getByRole('heading', { name: openedDayName })).toBeTruthy()
		expect(screen.getAllByText('20,00 €').length).toBeGreaterThan(0)
		expect(document.querySelector('.flow-day-copy > .caption:not(.flow-day-route)')?.textContent).toContain('2. Klasse')
		expect(screen.queryByLabelText('Startbahnhof')).toBeNull()
	})

	it('sends the bicycle choice with every fare request', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await openOptions(user)
		await user.click(screen.getByRole('checkbox', { name: 'Fahrradmitnahme' }))
		await applyOptions(user)
		await search(user)
		await settled()

		expect(requestedOptions.length).toBeGreaterThan(0)
		expect(requestedOptions.every(options => options.bikeCarriage)).toBe(true)
	})

	it('keeps the editor during the scan, then replaces it with an editable query summary', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		openGate()
		render(<App />)
		await search(user)

		// The live scan collapses the query to the Tag head (T3) and fills the
		// calendar in underneath: no editor, no tappable day yet. The head is
		// the same one the Tag step shows once the days are in (Pixel,
		// 2026-09-08), so the page keeps its shape.
		await waitFor(() => expect(document.querySelector('.scan-view .day-head')).not.toBeNull(), { timeout: 10_000 })
		const scanHead = document.querySelector('.scan-view .day-head') as HTMLElement
		expect(within(scanHead).getByText(/Koeln Hbf/)).toBeTruthy()
		expect(within(scanHead).getByText(/Hamburg Hbf/)).toBeTruthy()
		expect(screen.queryByLabelText('Startbahnhof')).toBeNull()
		expect(document.querySelector('.fare-cell.is-tappable')).toBeNull()

		gate?.release()
		await waitFor(() => expect(document.querySelector('.scan-view')).toBeNull(), { timeout: 10_000 })
		const head = document.querySelector('.day-head') as HTMLElement
		expect(within(head).getByText(/Koeln Hbf/)).toBeTruthy()
		expect(within(head).getByText(/Hamburg Hbf/)).toBeTruthy()

		// The head states the query and nothing else. Filters moved to the Zug
		// step's own Filter action - naming them here as well doubled the same
		// information (user report, 2026-08-20).
		expect(within(head).queryByText('Filter')).toBeNull()

		// The day-view menu is the only head action; editing still belongs to the rail.
		expect(within(head).getAllByRole('button')).toHaveLength(1)
		expect(within(head).getByRole('button', { name: /^Ansicht und Reisetage:/ })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Suche' }))
		expect(screen.getByLabelText('Startbahnhof')).toBeTruthy()
	}, 20_000)

	it('names the return phase before its first day resolves', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		openGate(HAMBURG.id)
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))
		await user.click(screen.getByLabelText('Startbahnhof'))
		await user.paste('Koeln')
		await user.click(await screen.findByText('Koeln Hbf'))
		await user.click(screen.getByLabelText('Zielbahnhof'))
		await user.paste('Hamburg')
		await user.click(await screen.findByText('Hamburg Hbf'))
		await user.click(screen.getByRole('button', { name: 'Preise für Hin- und Rückfahrt suchen' }))

		try {
			expect(await screen.findByText('Rückfahrt wird berechnet', {}, { timeout: 10_000 })).toBeTruthy()
			expect(screen.getByText('0 von 7 Tagen')).toBeTruthy()
			expect(screen.getByRole('progressbar', { name: 'Rückfahrt wird berechnet' })).toBeTruthy()
		} finally {
			gate?.release()
		}
		await settled()
	})

	it('starts the return scan while the outbound scan is still in flight', { timeout: 20_000 }, async () => {
		const user = userEvent.setup()
		openGate(KOELN.id)
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))
		await user.click(screen.getByLabelText('Startbahnhof'))
		await user.paste('Koeln')
		await user.click(await screen.findByText('Koeln Hbf'))
		await user.click(screen.getByLabelText('Zielbahnhof'))
		await user.paste('Hamburg')
		await user.click(await screen.findByText('Hamburg Hbf'))
		await user.click(screen.getByRole('button', { name: 'Preise für Hin- und Rückfahrt suchen' }))

		try {
			await waitFor(() => expect(requestedFrom).toContain(HAMBURG.id))
		} finally {
			gate?.release()
		}
		await settled()
	})
})

const defaultRangeName = (): string => `Hinfahrt ausw\u00e4hlen: ${windowLabel({
	kind: 'range',
	from: addDays(todayInBerlin(), 1),
	to: addDays(todayInBerlin(), 7),
})}`

/** The stored one-week default, once loadAppState has come back. */
const settledDefaults = () => waitFor(() => expect(
	screen.getByRole('button', { name: defaultRangeName() }),
).toBeTruthy())

const chooseRange = async (
	user: ReturnType<typeof userEvent.setup>,
	from: string,
	to: string,
	legIndex = 0,
): Promise<void> => {
	const cards = [...document.querySelectorAll<HTMLButtonElement>('button.when-card')]
	await user.click(cards[legIndex])

	const findDay = async (isoDay: string): Promise<HTMLButtonElement> => {
		for (let tries = 0; tries < 18; tries++) {
			const found = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${isoDay}"]`)
			if (found) return found
			const first = document.querySelector<HTMLButtonElement>('.range-calendar-day[data-day]')
			if (!first?.dataset.day) throw new Error('Range calendar has no visible day')
			const direction = first.dataset.day.slice(0, 7) < isoDay.slice(0, 7)
				? 'N\u00e4chster Monat'
				: 'Vorheriger Monat'
			await user.click(screen.getByRole('button', { name: direction }))
		}
		throw new Error(`Range calendar did not reach ${isoDay}`)
	}

	await user.click(await findDay(from))
	await user.click(await findDay(to))
}

const chooseFixedDay = async (
	user: ReturnType<typeof userEvent.setup>,
	isoDay: string,
	legIndex = 0,
): Promise<void> => {
	const cards = [...document.querySelectorAll<HTMLButtonElement>('button.when-day-card')]
	await user.click(cards[legIndex])
	for (let tries = 0; tries < 18; tries++) {
		const found = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${isoDay}"]`)
		if (found) {
			await user.click(found)
			return
		}
		const first = document.querySelector<HTMLButtonElement>('.range-calendar-day[data-day]')
		if (!first?.dataset.day) throw new Error('Date calendar has no visible day')
		await user.click(screen.getByRole('button', {
			name: first.dataset.day.slice(0, 7) < isoDay.slice(0, 7) ? 'Nächster Monat' : 'Vorheriger Monat',
		}))
	}
	throw new Error(`Date calendar did not reach ${isoDay}`)
}

/**
 * The summary appears the moment a scan starts (the calendar fills in under
 * it), so "settled" is the flow that follows it.
 */
const settled = async () => {
	await screen.findByRole('region', { name: 'Suchergebnis' }, { timeout: 25_000 })
	await waitFor(() => expect(document.querySelector('.trip-flow')).not.toBeNull(), { timeout: 25_000 })
}

/** The options are a sheet with a draft: open, change, then hand it over. */
const openOptions = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: /Reisende & Tickets/ }))
}
const applyOptions = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: '\u00dcbernehmen' }))
}
const openConnections = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	await user.click(screen.getByRole('button', { name: /Verbindungen & Filter/ }))
}
const chooseType = async (user: ReturnType<typeof userEvent.setup>, index: number, name: string): Promise<void> => {
	const values: Record<string, string> = { Senior: 'SENIOR', Kind: 'KIND', Erwachsener: 'ERWACHSENER', Jugendlicher: 'JUGENDLICHER' }
	await user.selectOptions(screen.getByLabelText(`Alter / Reisender f\u00fcr Person ${index}`), values[name])
}
const chooseCard = async (user: ReturnType<typeof userEvent.setup>, index: number, name: string): Promise<void> => {
	const card = Object.entries(BAHNCARD_LABELS).find(([, label]) => label === name)?.[0]
	if (!card) throw new Error(`Unknown test BahnCard ${name}`)
	await user.selectOptions(screen.getByLabelText(`BahnCard f\u00fcr Person ${index}`), card)
}

/** The 50 EUR / 2 h train. The list opens on the 20 EUR / 9 h cheapest. */
const pickDearer = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	const price = await screen.findByText('50,00 €')
	const row = price.closest('li')
	if (!row) throw new Error('expected the 50 EUR train to render as a list row')
	await user.click(within(row).getByRole('button', { name: 'Wählen' }))
	expect(within(row).getByRole('button', { name: 'Gewählt' })).toBeTruthy()
}

const seedSavedRoute = (lastSearch: SavedRouteSearch): void => {
	localStorage.setItem('bahnsparer.state', JSON.stringify({
		...emptyAppState(),
		onboardedAt: Date.now(),
		routes: [{
			id: `${KOELN.id}>${HAMBURG.id}`,
			origin: KOELN,
			destination: HAMBURG,
			lastUsedAt: Date.now(),
			pinned: true,
			lastSearch,
		}],
	}))
}

describe('saved-route travel dates', () => {
	it('restores future outbound and return dates from Angeheftet', async () => {
		const user = userEvent.setup()
		const outbound = addDays(todayInBerlin(), 14)
		const inbound = addDays(outbound, 5)
		seedSavedRoute({
			outbound: { kind: 'day', day: outbound },
			inbound: { kind: 'day', day: inbound },
		})

		render(<App />)
		await user.click(await screen.findByRole('button', { name: 'Koeln Hbf \u2192 Hamburg Hbf' }))

		expect(screen.getByRole('button', {
			name: `Reisetag Hinfahrt auswählen: ${windowLabel({ kind: 'day', day: outbound })}`,
		})).toBeTruthy()
		expect(screen.getByRole('button', {
			name: `Reisetag Rückfahrt auswählen: ${windowLabel({ kind: 'day', day: inbound })}`,
		})).toBeTruthy()
		// A return that is set shows as its own card with Entfernen (2026-09, 8b).
		expect(screen.getByRole('button', { name: 'R\u00fcckfahrt entfernen' })).toBeTruthy()
	})

	it('moves an expired saved date to today', async () => {
		const user = userEvent.setup()
		seedSavedRoute({
			outbound: { kind: 'day', day: addDays(todayInBerlin(), -6) },
			inbound: null,
		})

		render(<App />)
		await user.click(await screen.findByRole('button', { name: 'Koeln Hbf \u2192 Hamburg Hbf' }))

		expect(screen.getByRole('button', {
			name: `Reisetag auswählen: ${windowLabel({ kind: 'day', day: todayInBerlin() })}`,
		})).toBeTruthy()
		expect(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'R\u00fcckfahrt entfernen' })).toBeNull()
	})
})

/**
 * The complaint this answers: a week count and a row of month chips were the app
 * asking its own question back. Nobody plans a trip as "twelve weeks from
 * today", and "October" cannot say "the second half of October".
 */
describe('the flexible range', () => {
	it('can include today and labels its remaining fare', async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		const today = todayInBerlin()
		await chooseRange(user, today, addDays(today, 1))

		await search(user)
		await settled()

		expect(requestedJourneysAt.some(value => value.startsWith(`${today}T`))).toBe(true)
		await waitFor(() => {
			const stored = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}') as {
				cache?: Record<string, { days?: Record<string, unknown> }>
			}
			const cachedDays = Object.values(stored.cache ?? {})
				.flatMap(entry => Object.keys(entry.days ?? {}))
			expect(cachedDays).not.toContain(today)
		})
	})

	it('scans exactly the days between the two dates', async () => {
		const user = userEvent.setup()
		render(<App />)

		// The stored search length arrives asynchronously and overwrites the
		// opening window, so a date typed before it lands is silently discarded.
		await settledDefaults()

		const from = addDays(todayInBerlin(), 10)
		const to = addDays(from, 2)
		await chooseRange(user, from, to)

		await search(user)
		await settled()

		const priced = screen.getAllByLabelText(/auswählen/)
		expect(priced).toHaveLength(3)
	}, 30_000)

	// The cap is the request budget made structural: 28 days is 28 requests one
	// way and 56 for a round trip, and a range is one keystroke from a year.
	it('will not let the range end run past two weeks', async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()
		const from = addDays(todayInBerlin(), 10)
		const beyond = addDays(from, MAX_RANGE_DAYS)
		const cards = [...document.querySelectorAll<HTMLButtonElement>('button.when-card')]
		await user.click(cards[0])
		const start = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${from}"]`)
		if (!start) await user.click(screen.getByRole('button', { name: 'N\u00e4chster Monat' }))
		await user.click(document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${from}"]`)!)
		// The day past the limit may sit in the next month, which the calendar
		// legitimately still opens: turn the page, then the day itself is barred.
		let outside = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${beyond}"]`)
		if (!outside) {
			await user.click(screen.getByRole('button', { name: 'N\u00e4chster Monat' }))
			outside = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${beyond}"]`)
		}
		expect(outside).not.toBeNull()
		expect(outside!.disabled).toBe(true)
	})

	// User report 2026-09-08 (Samsung S24, 1.17.0): after a search neither the
	// fixed date nor the range could be changed. DB had named one service's
	// planning end as the day's horizon, and a horizon on or before today
	// clamped every date control to it.
	it('keeps the date controls usable when DB names a horizon that is already over', async () => {
		mockLastBookableDay = addDays(todayInBerlin(), -30)
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()
		await search(user)
		await screen.findByRole('button', { name: /Verbindungen am .* zeigen/ })
		await user.click(screen.getByRole('button', { name: 'Suche' }))

		const cards = [...document.querySelectorAll<HTMLButtonElement>('button.when-card')]
		expect(cards.length).toBeGreaterThan(0)
		await user.click(cards[0])
		const nextWeek = addDays(todayInBerlin(), 5)
		let day = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${nextWeek}"]`)
		if (!day) {
			await user.click(screen.getByRole('button', { name: 'N\u00e4chster Monat' }))
			day = document.querySelector<HTMLButtonElement>(`.range-calendar-day[data-day="${nextWeek}"]`)
		}
		expect(day).not.toBeNull()
		expect(day!.disabled).toBe(false)
	})
})

/**
 * The bug this answers: both directions shared one window, so naming a Reisetag
 * priced the SAME seven days each way and "hin am 20., zurueck am 25." could not
 * be asked at all.
 */
describe('a round trip with two fixed travel days', () => {
	it('prices each direction on its own day and books both through one link', async () => {
		const user = userEvent.setup()
		render(<App />)

		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))

		const out = addDays(todayInBerlin(), 14)
		const back = addDays(out, 5)
		expect(document.querySelectorAll('button.when-day-card')).toHaveLength(2)
		await chooseFixedDay(user, out, 0)
		await chooseFixedDay(user, back, 1)

		await search(user)
		await settled()

		// Named days have their Tag steps answered, so the flow opens on the
		// outbound's trains, under its own banner - and none of them books.
		expect(screen.getByRole('button', { name: 'Zug' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.getAllByText(/Hinfahrt ·/).length).toBeGreaterThan(0)
		expect(screen.getAllByRole('button', { name: /Wählen|Gewählt/ }).length).toBeGreaterThan(0)
		expect(screen.queryAllByRole('link', { name: /buchen/ })).toHaveLength(0)

		// The return walks straight to its own trains under its own banner.
		await user.click(screen.getByRole('button', { name: /Weiter zur Rückfahrt/ }))
		expect(screen.getByRole('button', { name: 'Zug' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.getAllByText(/Rückfahrt ·/).length).toBeGreaterThan(0)

		// Buchen: what the two chosen trains cost, and the links that book them.
		await user.click(screen.getByRole('button', { name: /Weiter zur Übersicht/ }))

		// ONE link carrying both legs, each opening on the train that was chosen
		// rather than on a whole-day list. bahn.de reads `hd` and `rd` as Berlin
		// wall-clock times, including winter dates reached by these moving fixtures.
		const href = screen.getByRole('link', { name: /^Bei bahn\.de buchen/ })
			.getAttribute('href') as string
		expect(href).toContain(`hd=${fixtureDepartureInBerlin(out)}`)
		expect(href).toContain(`rd=${fixtureDepartureInBerlin(back)}`)

		// And each direction on its own, because DB sells two independent
		// Sparpreise either way and the return may still be uncertain.
		expect(screen.getByRole('link', { name: /Nur Hinfahrt buchen/ })).toBeTruthy()
		expect(screen.getByRole('link', { name: /Nur Rückfahrt buchen/ })).toBeTruthy()
	}, 40_000)

	// TripFlow used to own the chosen trains. Switching to Preise unmounted the
	// search, so Übersicht came back on the cheapest default - not the trains
	// that had just been booked.
	it('keeps the chosen trains after a detour to Preise', async () => {
		const user = userEvent.setup()
		render(<App />)

		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))

		const out = addDays(todayInBerlin(), 14)
		const back = addDays(out, 5)
		await chooseFixedDay(user, out, 0)
		await chooseFixedDay(user, back, 1)

		await search(user)
		await settled()

		await pickDearer(user)
		await user.click(screen.getByRole('button', { name: /Weiter zur Rückfahrt/ }))
		await pickDearer(user)
		await user.click(screen.getByRole('button', { name: /Weiter zur Übersicht/ }))

		expect(screen.getByText('100,00 €')).toBeTruthy()

		await user.click(screen.getByRole('tab', { name: /Preise/ }))
		await user.click(screen.getByRole('tab', { name: /Suche/ }))

		expect(screen.getByRole('button', { name: 'Buchen' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.getByText('100,00 €')).toBeTruthy()
		const href = screen.getByRole('link', { name: /^Bei bahn\.de buchen/ })
			.getAttribute('href') as string
		expect(href).toContain(`hd=${fixtureDepartureInBerlin(out)}`)
		expect(href).toContain(`rd=${fixtureDepartureInBerlin(back)}`)
	}, 40_000)

	// The rule the steps exist to make visible: a return cannot leave before the
	// outbound. Choosing a later outbound has to take the earlier return with it,
	// or the summary prices a trip nobody can take.
	it('blocks return days that fall before the chosen outbound', async () => {
		const user = userEvent.setup()
		render(<App />)

		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))

		// Outbound scans out..out+3, return scans out+2..out+8. Picking the
		// outbound's LAST day puts exactly one return day - out+2 - behind the
		// departure.
		const out = addDays(todayInBerlin(), 14)
		await chooseRange(user, out, addDays(out, 3), 0)
		await chooseRange(user, addDays(out, 2), addDays(out, 8), 1)

		await search(user)
		await settled()

		// Only the outbound grid is on screen at its Tag step, so the last cell
		// is out+3.
		const outboundCells = screen.getAllByRole('button', { name: /Euro/ })
		expect(outboundCells).toHaveLength(4)
		await user.click(outboundCells[outboundCells.length - 1])

		await user.click(screen.getByRole('button', { name: /Verbindungen am/ }))
		await user.click(screen.getByRole('button', { name: /Weiter zur Rückfahrt/ }))

		// The day before the departure is present but dead, so the reason it cannot
		// be picked is on screen rather than implied by a hole in the calendar.
		expect(screen.queryAllByLabelText(/liegt vor der Hinfahrt/)).toHaveLength(1)
	}, 40_000)

	// A watch is a question about ONE route, so a round trip makes two - and the
	// return leg's watch must run München -> Berlin, not the outbound again.
	it('watches each direction on its own route', async () => {
		const user = userEvent.setup()
		render(<App />)

		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))

		const out = addDays(todayInBerlin(), 14)
		await chooseFixedDay(user, out, 0)
		await chooseFixedDay(user, addDays(out, 5), 1)

		await search(user)
		await settled()

		// Named days land straight on the Zug step, where the watch offer sits
		// beside the trains it would watch: one row per direction, the limit
		// one euro under the day's low and editable behind Aendern.
		const rows = screen.getAllByText(/Limit 19,00/)
		expect(rows).toHaveLength(2)
		await user.click(within(rows[1].closest('li') as HTMLElement).getByRole('button', { name: '\u00c4ndern' }))
		const inboundLimit = screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro') as HTMLInputElement
		expect(inboundLimit.value).toBe('19.00')
		await user.clear(inboundLimit)
		await user.type(inboundLimit, '18.50')

		await user.click(screen.getByRole('button', { name: 'Hinfahrt beobachten' }))
		expect((screen.getByRole('button', { name: 'Hinfahrt beobachten' }) as HTMLButtonElement).disabled).toBe(true)
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' }))
		expect((screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' }) as HTMLButtonElement).disabled).toBe(true)

		// Each direction was added independently; the list is still only a tab away.
		await user.click(screen.getByRole('tab', { name: /Preise/ }))
		await waitFor(() => {
			const routes = [...document.querySelectorAll('.watch-row-title')]
				.map(element => element.textContent ?? '')
			expect(routes.some(route => /Koeln Hbf.+Hamburg Hbf/.test(route))).toBe(true)
			expect(routes.some(route => /Hamburg Hbf.+Koeln Hbf/.test(route))).toBe(true)
		})
		// The limit as the card's quiet line (P3), one per direction.
		const limits = [...document.querySelectorAll('.watch-limit-line')].map(line => line.textContent)
		expect(limits.some(line => /Dein Limit 19,00/.test(line ?? ''))).toBe(true)
		expect(limits.some(line => /Dein Limit 18,50/.test(line ?? ''))).toBe(true)
	}, 40_000)

	it('creates flexible range watches one direction at a time with separate limits', async () => {
		const user = userEvent.setup()
		render(<App />)
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))

		await search(user)
		await settled()

		// A range keeps its Tag step, and the watch offer sits under its calendar
		// as one quiet button that opens the sheet (2026-08 design).
		await user.click(screen.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ }))

		const outboundLimit = screen.getByLabelText('Preislimit f\u00fcr Hinfahrt in Euro') as HTMLInputElement
		const inboundLimit = screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro') as HTMLInputElement
		expect(outboundLimit.value).toBe('19.00')
		expect(inboundLimit.value).toBe('19.00')
		await user.clear(outboundLimit)
		await user.type(outboundLimit, '17.50')

		await user.click(screen.getByRole('button', { name: 'Hinfahrt beobachten' }))
		await waitFor(() => expect(
			(screen.getByRole('button', { name: 'Hinfahrt wird beobachtet' }) as HTMLButtonElement).disabled,
		).toBe(true))
		expect((screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' }) as HTMLButtonElement).disabled)
			.toBe(false)
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' }))
		await user.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))

		await user.click(screen.getByRole('tab', { name: /Preise/ }))
		await waitFor(() => {
			const limits = [...document.querySelectorAll('.watch-limit-line')].map(line => line.textContent)
			expect(limits.some(line => /Dein Limit 17,50/.test(line ?? ''))).toBe(true)
			expect(limits.some(line => /Dein Limit 19,00/.test(line ?? ''))).toBe(true)
		})
	}, 40_000)
})

/**
 * The complaint this answers, reported 2026-08-20: "when I am not flexible and
 * I do not want the three days before or after shown, why do I still need to
 * select this day under 2 - Tag?" A fixed Termin prices exactly one day -
 * comparing days is what "Ich bin flexibel" is for - so the flow opens on the
 * trains and omits a Tag step that would have no choice to make.
 */
describe('a fixed travel day', () => {
	it('checks an explicitly saved alarm for today immediately', async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull()
		await chooseFixedDay(user, todayInBerlin())
		await search(user)
		await settled()

		const before = requestedJourneysAt.length
		await user.click(screen.getByRole('button', { name: 'Diese Fahrt beobachten' }))
		await screen.findByText(/wurde sofort gepr\u00fcft/)
		expect(requestedJourneysAt.length).toBeGreaterThan(before)
	}, 30_000)

	it('opens straight on the trains with one day request', async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		const travelDay = addDays(todayInBerlin(), 14)
		await chooseFixedDay(user, travelDay)

		await user.click(screen.getByLabelText('Startbahnhof'))
		await user.paste('Koeln')
		await user.click(await screen.findByText('Koeln Hbf'))
		await user.click(screen.getByLabelText('Zielbahnhof'))
		await user.paste('Hamburg')
		await user.click(await screen.findByText('Hamburg Hbf'))
		await user.click(screen.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }))
		await settled()
		await waitFor(() => {
			const stored = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}') as {
				routes?: Array<{ lastSearch?: unknown }>
			}
			expect(stored.routes?.[0]?.lastSearch).toEqual({
				outbound: { kind: 'day', day: travelDay },
				inbound: null,
			})
		})

		// The flow lands on the Zug step: the day's trains, no grid to tap first.
		expect(screen.getByRole('button', { name: 'Zug' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull()
		expect(screen.getAllByRole('button', { name: /W\u00e4hlen|Gew\u00e4hlt/ }).length).toBeGreaterThan(0)
		// One day request for the named day - no neighbours exist to price.
		expect(requestedOptions.filter(option => !option.firstClass)).toHaveLength(1)

		// Editing a fixed day belongs to the search form, where the date can
		// actually be changed. It must not open a read-only intermediate screen.
		await user.click(screen.getByRole('button', { name: 'Datum \u00e4ndern' }))
		expect(screen.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ })).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Suche' }).getAttribute('aria-pressed')).toBe('true')
	}, 40_000)
})

/**
 * The first-class comparison, from the search box to the recorded journey.
 *
 * `compareFirstClass` ships ON, so this is the default experience: every
 * second-class search offers one first-class connection per opened day, and here
 * DB prices the SAME physical train in both classes - the ordinary case, and the
 * one the bug needed. Measured in the browser 2026-08-23 on
 * Koeln Hbf -> Muenchen Hbf, choosing the first-class row left the second-class
 * fare of that train still marked "Gewaehlt", listed the train again tagged
 * "2. Klasse", and opened an overview reading "2. Klasse" over a `kl=1` booking
 * link - the app disagreeing with itself at every visible point.
 */
describe('choosing the first-class comparison', () => {
	const openComparison = async (user: ReturnType<typeof userEvent.setup>) => {
		render(<App />)
		await search(user)
		await settled()
		const pricedDays = await screen.findAllByLabelText(/20,00 Euro/)
		await user.click(pricedDays[0])
		await user.click(screen.getByRole('button', { name: /Verbindungen am/ }))
		await screen.findByText('Gleicher Zug \u00b7 1. Klasse', {}, { timeout: 20_000 })
		return document.querySelector('li.is-first-class-comparison') as HTMLElement
	}

	it('marks only the row that was chosen, and lists its train once', async () => {
		const user = userEvent.setup()
		const comparison = await openComparison(user)

		await user.click(within(comparison).getByRole('button', { name: 'W\u00e4hlen' }))

		const chosen = screen.getAllByRole('button', { name: 'Gew\u00e4hlt' })
		expect(chosen).toHaveLength(1)
		expect((document.querySelector('li.is-first-class-comparison') as HTMLElement)
			.contains(chosen[0])).toBe(true)
		const secondClass = [...document.querySelectorAll('li.connection')]
			.find(row => row.textContent?.includes('20,00 \u20ac')) as HTMLElement
		expect(within(secondClass).getByRole('button', { name: 'W\u00e4hlen' })).toBeTruthy()
	}, 40_000)

	it('books and records the class that was chosen, not the class searched', async () => {
		const user = userEvent.setup()
		const comparison = await openComparison(user)
		await user.click(within(comparison).getByRole('button', { name: 'W\u00e4hlen' }))
		await user.click(screen.getByRole('button', { name: /Weiter zur/ }))

		const booked = await screen.findByRole('region', { name: 'Deine Fahrt' })
		const row = booked.querySelector('li.connection') as HTMLElement
		expect(within(row).getByText('1. Klasse')).toBeTruthy()
		expect(within(row).queryByText('2. Klasse')).toBeNull()
		expect(screen.getByRole('link', { name: /Bei bahn\.de buchen/ })
			.getAttribute('href')).toContain('kl=1')

		// And the journey it records is a first-class journey: the stored options
		// are what later labels it and picks the coaches its Wagenreihung shows.
		// "Fahrt verfolgen" is a switch row on the summary (2026-09 audit, 2b).
		await user.click(screen.getByRole('checkbox', { name: /Fahrt verfolgen/ }))
		await user.click(screen.getByRole('tab', { name: /Fahrten/ }))
		const recorded = (await screen.findByRole('heading', { name: 'N\u00e4chste Fahrt' }))
			.closest('section') as HTMLElement
		await user.click(within(recorded).getByRole('button', { name: 'Details' }))
		expect(within(recorded).getByText('1. Klasse \u00b7 1 Erwachsener')).toBeTruthy()
		expect(within(recorded).queryByText(/2\. Klasse/)).toBeNull()
	}, 40_000)
})

/**
 * What Reisende, Optionen and Profil decide has to reach the request and the
 * summary every time. The Deutschlandticket case is the one a user reported on
 * 2026-08-27: no box ticked, and the summary still led with "D-Ticket kaufen".
 */
describe('the settings a search has to honour', () => {
	/** A fixed day two weeks out, so the flow lands straight on the trains. */
	const openFixedDay = async (
		user: ReturnType<typeof userEvent.setup>,
		before: () => Promise<void> = async () => undefined,
	): Promise<void> => {
		render(<App />)
		await settledDefaults()
		await user.click(screen.getByRole('button', { name: 'Fester Tag' }))
		await chooseFixedDay(user, addDays(todayInBerlin(), 14))
		await before()
		await search(user)
		await settled()
	}

	const openSummary = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
		await pickDearer(user)
		await user.click(screen.getByRole('button', { name: /Weiter zur Übersicht/ }))
		await waitFor(() => expect(
			screen.getByRole('button', { name: 'Buchen' }).getAttribute('aria-pressed'),
		).toBe('true'))
	}

	it('offers no Deutschlandticket on the summary when nobody ticked one', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		await openFixedDay(user, async () => {
			await openOptions(user)
			const box = screen.getByLabelText('D-Ticket vorhanden für Person 1') as HTMLInputElement
			expect(box.checked).toBe(false)
			await user.click(screen.getByRole('button', { name: 'Schließen' }))
		})
		await openSummary(user)

		expect(screen.getAllByText('50,00 €').length).toBeGreaterThan(0)
		expect(screen.queryByRole('heading', { name: 'Deutschlandticket' })).toBeNull()
		expect(screen.queryByText(/Deutschlandticket/)).toBeNull()
		expect(screen.queryByText(/D-Ticket kaufen|Lohnt sich/)).toBeNull()
		expect(document.querySelector('.dticket-purchase')).toBeNull()
		expect(requestedJourneyCalls.every(call =>
			!call.options.deutschlandTicketOnly && call.extras?.deutschlandTicketOwned !== true)).toBe(true)
	})

	it('prices the summary for the one traveller who ticked a Deutschlandticket', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		await openFixedDay(user, async () => {
			await openOptions(user)
			await user.click(screen.getByLabelText('D-Ticket vorhanden für Person 1'))
			await applyOptions(user)
		})
		await openSummary(user)

		expect(await screen.findByText('Deutschlandticket', { selector: '.check-label' })).toBeTruthy()
		// The selected ICE cannot be covered end to end, so only its exact
		// D-Ticket remainder is requested.
		await waitFor(() => expect(requestedJourneyCalls.some(call =>
			call.extras?.deutschlandTicketOwned === true)).toBe(true))
		expect(requestedJourneyCalls.some(call => call.options.deutschlandTicketOnly)).toBe(false)
		expect((await screen.findByText(/Fahrpreis:/)).closest('.dticket-fare')?.textContent).toContain('35,00')
		// One holder, nobody missing a ticket: no purchase arithmetic either.
		expect(screen.queryByText(/D-Ticket kaufen/)).toBeNull()
	})

	it('carries every profile default into the next search and its requests', { timeout: 35_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('tab', { name: /Profil/ }))
		// The search stays mounted behind the profile, so scope to the profile card.
		const profile = () => within(document.querySelector('.settings') as HTMLElement)
		await user.click(profile().getByRole('button', { name: /^Reisende & Klasse/ }))
		await user.click(within(profile().getByRole('group', { name: 'Standardklasse' }))
			.getByRole('button', { name: '1. Klasse' }))
		// By role: the hidden search form carries the same rows, and getByRole
		// leaves hidden controls out.
		await user.click(profile().getByRole('group', { name: 'Person 1' }).querySelectorAll('button[aria-haspopup]')[1])
		await user.click(profile().getByRole('option', { name: 'BahnCard 50, 1. Kl.' }))
		await user.click(profile().getByRole('checkbox', { name: 'D-Ticket vorhanden für Person 1' }))
		await user.click(profile().getByRole('checkbox', { name: 'Fahrradmitnahme als Standard' }))
		await user.click(profile().getByRole('button', { name: 'Fertig' }))
		await user.click(screen.getByRole('tab', { name: /Suche/ }))

		expect(screen.getAllByText(/1 Erwachsener · BC 50 · 1\. Klasse · 1 mit D-Ticket · Fahrrad/).length)
			.toBeGreaterThan(0)
		await openOptions(user)
		expect((screen.getByLabelText('D-Ticket vorhanden für Person 1') as HTMLInputElement).checked).toBe(true)
		expect((screen.getByLabelText('BahnCard f\u00fcr Person 1') as HTMLSelectElement).value).toBe('BC50_1')
		expect((screen.getByRole('checkbox', { name: 'Fahrradmitnahme' }) as HTMLInputElement).checked).toBe(true)
		await user.click(screen.getByRole('button', { name: 'Schließen' }))

		await search(user)
		await settled()
		expect(requestedOptions.length).toBeGreaterThan(0)
		for (const options of requestedOptions) {
			expect(options).toMatchObject({
				firstClass: true,
				bikeCarriage: true,
				travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_1', deutschlandTicket: true }],
			})
		}
	})

	it('carries every search option into the fare requests', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await openOptions(user)
		await user.click(within(screen.getAllByRole('group', { name: 'Klasse' })[0])
			.getByRole('button', { name: '1. Klasse' }))
		await chooseType(user, 1, 'Senior')
		await chooseCard(user, 1, 'BahnCard 25, 1. Kl.')
		await user.click(screen.getByRole('button', { name: 'Person hinzufügen' }))
		await chooseType(user, 2, 'Kind')
		await applyOptions(user)
		await openConnections(user)
		await user.click(screen.getByRole('button', { name: 'Nahverkehr' }))
		await user.selectOptions(screen.getByLabelText('Umstiege h\u00f6chstens'), '0')
		await user.selectOptions(screen.getByLabelText('Mindest-Umsteigezeit'), '30')
		await user.click(screen.getByRole('checkbox', { name: /DB-Suche nach Ankunft/ }))
		await applyOptions(user)

		await search(user)
		await settled()
		expect(requestedOptions.length).toBeGreaterThan(0)
		for (const options of requestedOptions) {
			expect(options).toMatchObject({
				firstClass: true,
				products: REGIONAL_PRODUCTS,
				maxTransfers: 0,
				minTransferMinutes: 30,
				arriveBy: true,
				bikeCarriage: false,
				deutschlandTicketOnly: false,
				travellers: [
					{ type: 'SENIOR', bahncard: 'BC25_1' },
					{ type: 'KIND', bahncard: null, deutschlandTicket: false },
				],
			})
		}
	})

	it('restricts the calendar to Deutschlandticket connections only when asked', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await openOptions(user)
		await user.click(screen.getByLabelText('D-Ticket vorhanden für Person 1'))
		await user.click(screen.getByRole('checkbox', { name: /Nur D-Ticket-Verbindungen/ }))
		await applyOptions(user)
		await search(user)
		await settled()

		expect(requestedOptions.length).toBeGreaterThan(0)
		expect(requestedOptions.every(options =>
			options.deutschlandTicketOnly && !options.firstClass)).toBe(true)
	})
})

describe('the rest of the search settings, through the real flow', () => {
	/*
	 * A Standardfilter set in Profil is not a request option: it has to change
	 * which fare the very next calendar shows, without a single extra request.
	 * The mock prices every day with a 20 EUR / 9 h train and a 50 EUR / 2 h one.
	 */
	it('applies a Standardfilter from Profil to the next calendar without a new request', { timeout: 35_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await user.click(screen.getByRole('tab', { name: /Profil/ }))
		const profile = () => within(document.querySelector('.settings') as HTMLElement)
		await user.click(profile().getByRole('button', { name: /^Standardfilter/ }))
		await user.selectOptions(profile().getByRole('combobox', { name: 'Maximale Fahrzeit' }), '5')
		await user.click(profile().getByRole('button', { name: 'Fertig' }))
		expect(profile().getByRole('button', { name: /^Standardfilter/ }).textContent)
			.toContain('höchstens 5 h')
		await user.click(screen.getByRole('tab', { name: /Suche/ }))

		await search(user)
		await settled()
		await waitFor(() => expect(screen.getAllByLabelText(/50,00 Euro/).length).toBeGreaterThan(0), { timeout: 10_000 })
		expect(screen.queryAllByLabelText(/20,00 Euro/)).toHaveLength(0)
		// The filter is local: one day-price request per future day of the week
		// (today is priced through the timetable), none for the filter.
		expect(requestedOptions.filter(options => !options.firstClass)).toHaveLength(7)
	})

	it('sends a via stop and its stay with every fare request', { timeout: 30_000 }, async () => {
		const user = userEvent.setup()
		render(<App />)
		await settledDefaults()

		await openConnections(user)
		// The via box opens behind "+ Ueber Bahnhof" (2026-09 audit, 3b).
		await user.click(screen.getByRole('button', { name: /^Über Bahnhof/ }))
		await user.click(screen.getByRole('combobox', { name: 'Über Bahnhof' }))
		await user.paste('Hann')
		await user.click(await screen.findByText('Hannover Hbf'))
		await user.selectOptions(screen.getByLabelText('Mindestzeit in Hannover Hbf'), '5')
		await applyOptions(user)
		expect(screen.getAllByText(/über Hannover Hbf/).length).toBeGreaterThan(0)

		await search(user)
		await settled()
		expect(requestedOptions.length).toBeGreaterThan(0)
		for (const options of requestedOptions) {
			expect(options.via).toEqual([{ id: HANNOVER.id, name: 'Hannover Hbf', dwellMinutes: 5 }])
		}
	})
})
