import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { page } from 'vitest/browser'
import { afterEach, describe, expect, it } from 'vitest'
import { App } from '../../src/App.js'
import { ConnectionPicker } from '../../src/components/ConnectionPicker.js'
import { DayResults } from '../../src/components/DayResults.js'
import { ConnectionRow } from '../../src/components/ConnectionRow.js'
import { FareGrid } from '../../src/components/FareGrid.js'
import { JourneyList } from '../../src/components/JourneyList.js'
import { Onboarding } from '../../src/components/Onboarding.js'
import { JourneyOverview, WatchOverview } from '../../src/components/ProductOverview.js'
import { RouteChips } from '../../src/components/RouteChips.js'
import { StationInput } from '../../src/components/StationInput.js'
import { TripSummary, type SummaryLeg } from '../../src/components/TripSummary.js'
import { WatchCard } from '../../src/components/WatchCard.js'
import { NamedDayWatch, ThresholdWatch } from '../../src/components/WatchCta.js'
import { SyncSettings } from '../../src/components/SyncSettings.js'
import { TravellerEditor } from '../../src/components/TravellerEditor.js'
import { ThemeToggle } from '../../src/components/ThemeToggle.js'
import { ALL_WEEKDAYS } from '../../src/lib/calendar.js'
import type { DbApi } from '../../src/lib/db-api.js'
import { createDelayTable } from '../../src/lib/delay-table.js'
import type { VendoApi } from '../../src/lib/db-vendo.js'
import type { ConnectionScore } from '../../src/lib/score.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import { APP_STATE_KEY, emptyAppState, JOURNEYS_KEY, WATCHES_KEY } from '../../src/lib/storage.js'
import { userErrorMessage } from '../../src/lib/user-error.js'
import { shareButtonLabel } from '../../src/lib/share.js'
import {
	defaultFareOptions, emptyWatchState, noFilters,
	type CalendarCell, type Connection, type FareInterval, type Leg, type Station,
} from '../../src/lib/types.js'
import '../../src/styles.css'
import { makeConnection, makeDayFares, makeLeg } from '../support/factories.js'

const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	line: 'ICE 1107', product: 'ICE', category: 'ICE', number: '1107',
	from: 'Berlin Hbf', to: 'Nürnberg Hbf', fromExtId: '8011160', toExtId: '8000284',
	departure: '2026-08-15T20:37:00+02:00', arrival: '2026-08-15T23:25:00+02:00',
	fromPlatform: '8', toPlatform: '7', direction: 'München Hbf',
	...over,
})

const connection: Connection = makeConnection({
	departure: '2026-08-15T20:37:00+02:00',
	arrival: '2026-08-16T01:12:00+02:00',
	durationMs: 4 * 3_600_000 + 35 * 60_000,
	changes: 1,
	price: 70.99,
	refreshToken: 'layout-fixture',
	legs: [
		leg(),
		leg({
			line: 'ICE 685', number: '685', from: 'Nürnberg Hbf', to: 'München Hbf',
			departure: '2026-08-15T23:39:00+02:00', arrival: '2026-08-16T01:12:00+02:00',
		}),
	],
})

const score: ConnectionScore = {
	reliability: 30,
	uncovered: [],
	basis: 'train',
	observations: 120,
	parts: [
		{
			label: 'Umstieg in Nürnberg Hbf', probability: 0.61, observations: 120,
			basis: 'train', minutes: 14,
		},
		{
			label: 'Ankunft in München Hbf', probability: 0.49, observations: 150,
			basis: 'train', minutes: null,
		},
	],
	lateness: {
		minutes: 8, observations: 124, basis: 'train', window: 'season',
		from: '2026-01', to: '2026-07',
	},
	// The two new decision-level figures at their longest real shape, so the
	// geometry guard below measures them at 320 px and 200 % text.
	arrivalP90Minutes: 34,
	cancellations: [{ line: 'ICE 1107', percent: 19 }],
}

/**
 * Season rows for both fixture legs (51 % punctual, p90 34, median 8, 19 %
 * cancelled, 209 stops) plus a diverging 30-day row, so the expanded itinerary
 * renders the profile strip, its labels and the recent line under the guard.
 */
const layoutDelays = createDelayTable({
	von: '2026-01', bis: '2026-07',
	quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
	lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
	felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
		'ausfall', 'beobachtungen'],
	zuege: { '8000284': { ICE1107: '1f.y.8.1j.j.5t', ICE685: '1f.y.8.1j.j.5t' } },
	basis: {},
	aktuell: {
		tage: 30, bis: '2026-08-13', minBeobachtungen: 10,
		felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
		zuege: { '8000284': { ICE685: 'l.12.o' } },
		basis: {},
	},
})

interface Overflow {
	selector: string
	left: number
	right: number
	boundaryLeft: number
	boundary: number
	text: string
}

/**
 * Browser geometry, not jsdom guesses: every visible descendant must remain
 * inside the surface that owns it. An intentional horizontal scroller can opt
 * out with overflow-x:auto/scroll; normal app surfaces may not.
 */
const layoutOverflows = (root: HTMLElement): Overflow[] => {
	const boundary = root.getBoundingClientRect()
	const fragmentedWord = (element: HTMLElement): boolean => [...element.childNodes]
		.filter(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
		.some(node => {
			const content = node.textContent ?? ''
			return [...content.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}\u00ad-]*/gu)]
				.some(match => {
					const word = match[0]
					const wordStart = match.index
					if (word.length < 5 || wordStart === undefined) return false
					const range = document.createRange()
					range.setStart(node, wordStart)
					range.setEnd(node, wordStart + word.length)
					const lineTops = [...range.getClientRects()]
						.filter(rect => rect.width > 0 && rect.height > 0)
						.map(rect => rect.top)
						.filter((top, index, all) => all.findIndex(candidate =>
							Math.abs(candidate - top) <= 0.5) === index)
					return lineTops.length > 2
				})
		})
	return [...root.querySelectorAll<HTMLElement>('*')]
		.filter(element => {
			const rect = element.getBoundingClientRect()
			const style = getComputedStyle(element)
			if (element.classList.contains('sr-only')) return false
			if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) return false
			if (style.overflowX === 'auto' || style.overflowX === 'scroll') return false
			const textOutside = [...element.childNodes]
				.filter(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
				.some(node => {
					const content = node.textContent ?? ''
					const start = content.length - content.trimStart().length
					const end = content.trimEnd().length
					const range = document.createRange()
					range.setStart(node, start)
					range.setEnd(node, end)
					return [...range.getClientRects()].some(text =>
						text.left < boundary.left - 0.5 || text.right > boundary.right + 0.5)
				})
			return rect.left < boundary.left - 0.5 || rect.right > boundary.right + 0.5
				|| textOutside || fragmentedWord(element)
		})
		.map(element => {
			const rect = element.getBoundingClientRect()
			return {
				selector: [element.tagName.toLowerCase(), ...element.classList].join('.'),
				left: Math.round(rect.left),
				right: Math.round(rect.right),
				boundaryLeft: Math.round(boundary.left),
				boundary: Math.round(boundary.right),
				text: (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 100),
			}
		})
}

const renderedLineCount = (element: HTMLElement): number => {
	const range = document.createRange()
	range.selectNodeContents(element)
	return [...range.getClientRects()]
		.filter(rect => rect.width > 0 && rect.height > 0)
		.map(rect => rect.top)
		.filter((top, index, all) => all.findIndex(candidate => Math.abs(candidate - top) <= 0.5) === index)
		.length
}

afterEach(async () => {
	cleanup()
	localStorage.clear()
	document.documentElement.style.removeProperty('--native-text-size')
	await page.viewport(320, 900)
})

describe('narrow-screen layout guard', () => {
	it('keeps station fields above the iOS focus-zoom font floor', () => {
		document.documentElement.style.setProperty('--native-text-size', '12px')
		const api: DbApi = {
			locations: async () => [],
			bestPriceForDay: async (_from, _to, isoDay) => makeDayFares({ isoDay }),
			journeysAt: async () => [],
			fareLadder: async () => [],
			journeyFromShare: async () => null,
		}
		render(
			<StationInput
				api={api}
				label="Startbahnhof"
				placeholder="Von"
				value={null}
				onChange={() => undefined}
			/>,
		)

		const input = screen.getByRole('combobox', { name: 'Startbahnhof' })
		expect(Number.parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16)
	})

	it('hides the app behind onboarding from the accessibility tree', async () => {
		const view = render(<App />)
		await screen.findByRole('dialog')

		expect(view.container.querySelector('.masthead')).toHaveAttribute('aria-hidden', 'true')
		expect(view.container.querySelector('main')).toHaveAttribute('aria-hidden', 'true')
		expect(view.container.querySelector('.navbar')).toHaveAttribute('aria-hidden', 'true')
		expect(screen.getByRole('button', { name: 'Weiter' })).toBeTruthy()
	})

	it.each([
		{ width: 320, nativeSize: '16px', textSize: 'normal', columns: 1 },
		{ width: 320, nativeSize: '32px', textSize: '200 %', columns: 1 },
		{ width: 390, nativeSize: '16px', textSize: 'normal', columns: 2 },
		{ width: 1024, nativeSize: '16px', textSize: 'normal', columns: 2 },
		{ width: 1024, nativeSize: '32px', textSize: '200 %', columns: 2 },
	])('keeps the two journey statistics inside $width px at $textSize text with $columns columns', async ({
		width, nativeSize, columns,
	}) => {
		await page.viewport(width, 1000)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const measured: TrackedJourney = {
			id: 'layout-measured', createdAt: 0, farePaidEur: null, lastCheckedAt: 1,
			legs: [{
				line: 'ICE 691', category: 'ICE', number: '691',
				from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf', fromExtId: '8011160', toExtId: '8000261',
				departure: '2026-08-12T08:00:00+02:00', arrival: '2026-08-12T12:00:00+02:00',
				actualArrival: '2026-08-12T14:10:00+02:00', cancelled: false,
			}],
		}
		const view = render(
			<div data-testid="journey-overview-surface">
				<JourneyOverview journeys={[measured]} now={Date.parse('2026-08-13T12:00:00+02:00')} />
			</div>,
		)
		const surface = view.getByTestId('journey-overview-surface')
		const grid = surface.querySelector<HTMLElement>('.stats')
		expect(grid).not.toBeNull()
		expect(layoutOverflows(surface)).toEqual([])
		// auto-fit collapses the unused tracks to 0px; only the filled ones count.
		expect(getComputedStyle(grid!).gridTemplateColumns.split(' ').filter(track => track !== '0px'))
			.toHaveLength(columns)
	})

	it.each([
		{ width: 320, nativeSize: '16px' },
		{ width: 320, nativeSize: '32px' },
		{ width: 1024, nativeSize: '16px' },
	])('keeps the price overview beside the journey statistics inside $width px', async ({
		width, nativeSize,
	}) => {
		await page.viewport(width, 1200)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<div data-testid="overview-pair">
				<WatchOverview watches={[]} />
				<JourneyOverview journeys={[]} now={0} />
			</div>,
		)
		const surface = view.getByTestId('overview-pair')
		// Both overviews are the same two-stat strip (2026-08 design).
		expect(surface.querySelectorAll('.stats')).toHaveLength(2)
		expect(surface.querySelectorAll('.stat')).toHaveLength(4)
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps every onboarding panel inside 320 px with one type scale at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const user = userEvent.setup()
		const view = render(
			<Onboarding
				background={{ platform: 'android', state: 'available', powerSaveMode: false }}
				permission="prompt"
				onRequestPermission={async () => 'granted'}
				onOpenSettings={async () => true}
				onDone={() => undefined}
			/>,
		)
		const titleSizes = new Set<string>()

		// Every panel, however many the tour has - a hardcoded count silently
		// skipped panels added later.
		for (;;) {
			const panel = view.container.querySelector<HTMLElement>('.onboarding-panel')
			const title = view.container.querySelector<HTMLElement>('.onboarding-title')
			expect(panel).not.toBeNull()
			expect(title).not.toBeNull()
			if (panel) expect(layoutOverflows(panel)).toEqual([])
			if (title) titleSizes.add(getComputedStyle(title).fontSize)
			const next = screen.queryByRole('button', { name: 'Weiter' })
			if (!next) break
			await user.click(next)
		}

		expect(titleSizes.size).toBe(1)
		expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
			'Sp\u00e4ter',
			'Mitteilungen erlauben',
		])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the intent and advanced connection sorts inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const interval: FareInterval = {
			from: '2026-08-15T00:00:00+02:00', to: '2026-08-15T07:00:00+02:00',
			price: connection.price, isBest: true, partial: false, connections: [connection],
		}
		const cell: CalendarCell = {
			isoDay: '2026-08-15', past: false, price: connection.price, intervals: [interval],
		}
		const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })
		const api: DbApi = {
			locations: async () => [],
			bestPriceForDay: async () => makeDayFares({ isoDay: cell.isoDay, intervals: [interval] }),
			journeysAt: async () => [],
			fareLadder: async () => [],
			journeyFromShare: async () => null,
		}
		const view = render(
			<ConnectionPicker
				cell={cell}
				api={api}
				operators={[]}
				origin={station('Berlin Hbf')}
				destination={station('M\u00fcnchen Hbf')}
				filters={noFilters()}
				options={defaultFareOptions()}
				compareFirstClass={false}
				ownsDeutschlandTicket={false}
				selected={connection}
				selectedTrip={null}
				watched={false}
				offerWatch={false}
				onSelect={() => undefined}
				onSelectTrip={() => undefined}
				onWatchDay={() => undefined}
				onFilters={() => undefined}
			/>,
		)
		const surface = view.container.querySelector<HTMLElement>('.picker')
		expect(surface).not.toBeNull()
		if (!surface) return

		// One menu button names the order; at 320 px it stacks above the labelled
		// filter so neither control becomes a vertical word at 200 % text.
		const menu = screen.getByRole('button', { name: /Sortiert nach Empfohlen/ })
		const filter = screen.getByRole('button', { name: 'Filter' })
		// At most two lines of copy at either text size, never a clipped name.
		expect(menu.getBoundingClientRect().height).toBeLessThanOrEqual(parseFloat(nativeSize) * 3.5)
		expect(filter.getBoundingClientRect().top).toBeGreaterThanOrEqual(menu.getBoundingClientRect().bottom - 1)
		expect(layoutOverflows(surface)).toEqual([])
		await userEvent.click(menu)
		const sortSheet = screen.getByRole('dialog', { name: 'Sortieren' })
		expect(screen.getByRole('radio', { name: /Sicherer Anschluss/ })).toBeTruthy()
		expect(layoutOverflows(sortSheet)).toEqual([])
		await userEvent.click(screen.getByRole('button', { name: 'Schlie\u00dfen' }))
		await userEvent.click(screen.getByRole('button', { name: 'Filter' }))
		const sheet = screen.getByRole('dialog', { name: 'Filter' })
		expect(renderedLineCount(sheet.querySelector<HTMLElement>('.sheet-head h2')!)).toBe(1)
		expect(layoutOverflows(sheet)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps journey occupancy, changes, and both actions inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const upcoming: TrackedJourney = {
			id: 'layout-upcoming', createdAt: 0, farePaidEur: null, lastCheckedAt: null,
			options: defaultFareOptions(),
			legs: [{
				line: 'ICE 691', category: 'ICE', number: '691',
				from: 'Berlin Hauptbahnhof', to: 'M\u00fcnchen Hauptbahnhof',
				fromExtId: '8011160', toExtId: '8000261',
				departure: '2026-09-12T08:00:00+02:00', arrival: '2026-09-12T12:00:00+02:00',
				actualArrival: null, cancelled: false, occupancy: { first: 2, second: 4 },
			}],
			connectionCheck: {
				checkedAt: Date.parse('2026-09-11T18:00:00+02:00'), resolvedLegs: 1, totalLegs: 1,
				changes: [{
					kind: 'stop-missing', legIndex: 0,
					station: 'M\u00fcnchen Hauptbahnhof',
				}],
			},
		}
		const view = render(
			<div data-testid="journey-refresh-layout-surface">
				<JourneyList journeys={[upcoming]} now={Date.parse('2026-09-11T10:00:00+02:00')}
					onFare={() => undefined} onRefresh={async () => undefined} onRemove={() => undefined} />
			</div>,
		)
		const surface = view.getByTestId('journey-refresh-layout-surface')
		await userEvent.click(screen.getByRole('button', { name: 'Details' }))
		expect(screen.getByRole('button', { name: 'Verbindung neu einlesen' })).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Fahrt l\u00f6schen' })).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the claim actions and official steps inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const late: TrackedJourney = {
			id: 'layout-claim', createdAt: 0, farePaidEur: null, lastCheckedAt: 1,
			legs: [{
				line: 'ICE 691', category: 'ICE', number: '691',
				from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf', fromExtId: '8011160', toExtId: '8000261',
				departure: '2026-08-12T08:00:00+02:00', arrival: '2026-08-12T12:00:00+02:00',
				actualArrival: '2026-08-12T13:13:00+02:00', cancelled: false,
			}],
		}
		const view = render(
			<div data-testid="claim-layout-surface">
				<JourneyList journeys={[late]} focusJourneyId={late.id}
					now={Date.parse('2026-08-12T14:00:00+02:00')}
					onFare={() => undefined} onRemove={() => undefined} />
			</div>,
		)
		const surface = view.getByTestId('claim-layout-surface')
		expect(screen.getByRole('link', { name: 'Zum DB-Antrag' })).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])
		const claimFacts = view.container.querySelector<HTMLElement>('.claim-facts')
		expect(claimFacts).not.toBeNull()
		if (claimFacts) expect(claimFacts.getBoundingClientRect().height).toBe(0)

		await userEvent.click(screen.getByText('Erfasste Fakten f\u00fcr den Antrag'))
		if (claimFacts) expect(claimFacts.getBoundingClientRect().height).toBeGreaterThan(0)
		expect(layoutOverflows(surface)).toEqual([])

		await userEvent.click(screen.getByRole('button', { name: 'Antragsschritte anzeigen' }))
		const dialog = screen.getByRole('dialog')
		expect(screen.getByRole('link', { name: 'Vergangene Reisen \u00f6ffnen' })).toBeTruthy()
		expect(layoutOverflows(dialog)).toEqual([])
	})

	it('credits the solo developer without suggesting a company or team', async () => {
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		const view = render(<App />)
		const user = userEvent.setup()

		await screen.findByRole('button', { name: /Preise für \d+ Tage suchen/ })
		expect(view.container.querySelector('.footer')).toBeNull()
		await user.click(screen.getByRole('tab', { name: 'Preise' }))
		expect(view.container.querySelector('.footer')).toBeNull()
		await user.click(screen.getByRole('tab', { name: 'Fahrten' }))
		expect(view.container.querySelector('.footer')).toBeNull()
		await user.click(screen.getByRole('tab', { name: 'Profil' }))
		await screen.findByRole('heading', { name: 'Profil' })
		const footer = view.container.querySelector('.footer')?.textContent ?? ''
		// The line above it already disclaims any DB affiliation, so the credit is
		// only the concise developer attribution.
		expect(footer).toContain('Entwickelt von ')
		expect(footer).not.toContain('\u2764')
		expect(footer).not.toContain('Ein-Personen-Projekt')
		expect(footer).not.toContain('Solo-Projekt')
		expect(footer).not.toContain('in der Freizeit')
		expect(view.container.querySelector('.footer a')).toHaveAttribute('href', 'https://www.maxritter.net/')
		expect(view.container.querySelector('.footer a')).toHaveTextContent('Max Ritter')
		// Inline credits are still links a thumb has to hit: every one keeps the
		// 44 px floor although it sits in a caption line.
		for (const link of view.container.querySelectorAll<HTMLAnchorElement>('.footer a')) {
			expect(link.getBoundingClientRect().height, link.textContent ?? '').toBeGreaterThanOrEqual(44)
		}
	})

	it.each([
		{ width: 320, nativeSize: '16px' },
		{ width: 320, nativeSize: '32px' },
		{ width: 360, nativeSize: '16px' },
		{ width: 360, nativeSize: '32px' },
	])('keeps both quick filters equal at $width px with $nativeSize text', async ({ width, nativeSize }) => {
		await page.viewport(width, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		render(<App />)

		const quickChoices = await screen.findByRole('group', { name: 'Schnellauswahl' })
		const chips = [...quickChoices.querySelectorAll<HTMLLabelElement>('label.chip')]
		expect(chips.map(chip => chip.textContent)).toEqual(['Nur ICE', 'Nur direkt'])
		const [ice, direct] = chips.map(chip => chip.getBoundingClientRect())
		expect(Math.abs(ice.width - direct.width)).toBeLessThan(1)
		expect(Math.abs(ice.top - direct.top)).toBeLessThan(1)
		expect(layoutOverflows(quickChoices)).toEqual([])
	})

	it.each([
		{ width: 555, nativeSize: '16px', oneLine: true },
		{ width: 390, nativeSize: '16px', oneLine: true },
		{ width: 320, nativeSize: '32px', oneLine: false },
	])('keeps a person\'s three chips on one line at $width px', async ({
		width, nativeSize, oneLine,
	}) => {
		await page.viewport(width, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		// The sheet body's own 16 px inset, not a card inside it: that is where
		// the editor lives in Suche and Profil.
		const view = render(
			<div
				data-testid="traveller-layout-surface"
				style={{ width: `${width}px`, padding: '16px', boxSizing: 'border-box' }}
			>
				<TravellerEditor
					travellers={[
						{ type: 'ERWACHSENER', bahncard: 'BC50_2', deutschlandTicket: true },
						{ type: 'JUGENDLICHER', bahncard: null, deutschlandTicket: false, age: 17 },
					]}
					bikeCarriage={false}
					onChange={() => undefined}
					onBikeCarriage={() => undefined}
				/>
			</div>,
		)

		const surface = view.getByTestId('traveller-layout-surface')
		for (const name of ['Person 1', 'Person 2']) {
			// Three chips plus the remove control share the line (two travellers,
			// so both may be removed).
			const chips = [...screen.getByRole('group', { name }).querySelectorAll<HTMLElement>('.choice, .choice-remove')]
			expect(chips).toHaveLength(4)
			const tops = new Set(chips.map(chip => Math.round(chip.getBoundingClientRect().top)))
			// At 200 % text the chips may wrap; that is the one allowed case.
			if (oneLine) expect(tops.size, name).toBe(1)
			for (const chip of chips) expect(chip.getBoundingClientRect().height).toBeGreaterThanOrEqual(40)
		}
		if (oneLine) {
			const actionTops = [...surface.querySelectorAll<HTMLElement>('.traveller-actions button')]
				.map(button => Math.round(button.getBoundingClientRect().top))
			expect(new Set(actionTops).size).toBe(1)
		}
		expect(layoutOverflows(surface)).toEqual([])

		// The open type menu spans the row and stays inside the surface.
		await userEvent.setup().click(screen.getByRole('group', { name: 'Person 1' }).querySelector('button')!)
		const menu = screen.getByRole('listbox', { name: 'Person 1' })
		expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(surface.getBoundingClientRect().left)
		expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(surface.getBoundingClientRect().right + 0.5)
	})

	it.each([
		{ nativeSize: '16px', textSize: 'normal' },
		{ nativeSize: '20.8px', textSize: '130 %' },
		{ nativeSize: '32px', textSize: '200 %' },
	])('keeps the reported iPhone 14 return-search state inside 390 px at $textSize text', async ({
		nativeSize,
	}) => {
		await page.viewport(390, 844)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		const view = render(<App />)
		const user = userEvent.setup()

		await screen.findByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ })
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))
		await user.click(screen.getByRole('checkbox', { name: 'Nur ICE' }))
		await user.click(screen.getByRole('checkbox', { name: 'Nur direkt' }))

		expect(screen.getByText(/nur ICE.*direkt/)).toBeTruthy()
		expect(getComputedStyle(view.container.querySelector('main')!).minWidth).toBe('0px')
		expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the longest share failure label inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<div className="settings" data-testid="share-failure-surface">
				<div className="card settings-card">
					<button type="button" className="disclosure-row">
						<span className="disclosure-row-copy">
							<strong>{shareButtonLabel('unavailable', 'Bahnsparer empfehlen', 'Link kopiert')}</strong>
						</span>
					</button>
				</div>
			</div>,
		)

		expect(screen.getByRole('button', { name: 'Teilen nicht m\u00f6glich' })).toBeTruthy()
		expect(layoutOverflows(view.getByTestId('share-failure-surface'))).toEqual([])
	})

	it.each([
		{ width: 320, nativeSize: '16px' },
		{ width: 320, nativeSize: '32px' },
		{ width: 360, nativeSize: '16px' },
		{ width: 360, nativeSize: '32px' },
	])('keeps a paused alert as one line with one action at $width px with $nativeSize text', async ({
		width, nativeSize,
	}) => {
		await page.viewport(width, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<WatchCard
				watch={{
					...emptyWatchState(),
					id: 'layout-paused-watch',
					origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
					destination: { id: 'munich', extId: '8000261', name: 'M\u00fcnchen Hbf' },
					options: defaultFareOptions(),
					filters: noFilters(),
					threshold: null,
					days: 1,
					dates: ['2026-09-26'],
					createdAt: 0,
					paused: true,
					observations: { '2026-09-26': [{ at: 1, price: 31.99, connection: null }] },
				}}
				today="2026-08-18"
				ownsDeutschlandTicket={false}
				compact
				onRemove={() => undefined}
				onPatch={() => undefined}
				onClone={() => undefined}
			/>,
		)

		// The one action keeps the right edge; the copy wraps under it rather
		// than colliding when the row is too narrow for both (P7).
		const summary = view.container.querySelector<HTMLElement>('.watch-row > summary')
		const copy = summary?.querySelector<HTMLElement>('.watch-row-copy')
		const action = summary?.querySelector<HTMLElement>('.chip-button')
		expect(copy).toBeTruthy()
		expect(action).toBeTruthy()
		expect(copy!.textContent).toContain('pausiert')
		expect(copy!.textContent).toContain('31,99')
		const copyRect = copy!.getBoundingClientRect()
		const actionRect = action!.getBoundingClientRect()
		expect(actionRect.right).toBeLessThanOrEqual(summary!.getBoundingClientRect().right + 0.5)
		expect(actionRect.left >= copyRect.right - 0.5 || actionRect.top >= copyRect.bottom - 0.5).toBe(true)
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ width: 320, nativeSize: '16px' },
		{ width: 320, nativeSize: '32px' },
		{ width: 390, nativeSize: '16px' },
	])('keeps the open alert card, its tools and its calendar inside $width px with $nativeSize text', async ({
		width, nativeSize,
	}) => {
		await page.viewport(width, 1400)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const user = userEvent.setup()
		const now = Date.parse('2026-08-18T10:00:00+02:00')
		const view = render(
			<WatchCard
				watch={{
					...emptyWatchState(),
					id: 'layout-open-watch',
					origin: { id: 'munich', extId: '8000261', name: 'M\u00fcnchen Hbf' },
					destination: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
					options: { ...defaultFareOptions(), products: ['ICE'] },
					filters: { ...noFilters(), departureAfterMinutes: 8 * 60 },
					threshold: 16.99,
					days: 7,
					dates: ['2026-09-11', '2026-09-12', '2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'],
					createdAt: 0,
					lastCheckedAt: now - 12 * 60_000,
					observations: {
						'2026-09-11': [{ at: now - 3 * 86_400_000, price: 45.99, connection: null }],
						'2026-09-15': [
							{ at: now - 3 * 86_400_000, price: 21.99, connection: null },
							{ at: now - 86_400_000, price: 17.99, connection: null },
						],
						'2026-09-17': [{ at: now - 2 * 86_400_000, price: 89.99, connection: null }],
					},
				}}
				today="2026-08-18"
				now={now}
				ownsDeutschlandTicket={false}
				onRemove={() => undefined}
				onPatch={() => undefined}
				onClone={() => undefined}
			/>,
		)

		await user.click(view.container.querySelector<HTMLElement>('.watch-row > summary')!)
		const surface = view.container.querySelector<HTMLElement>('.watch-row')!
		const right = surface.getBoundingClientRect().right
		// The six icon tools under the head and the booking hand-off at the foot
		// stay inside the card, each a 44 px target (P3).
		const tools = [
			...view.container.querySelectorAll<HTMLElement>('.watch-head-tools > button, .watch-tools > a'),
		]
		expect(tools).toHaveLength(7)
		for (const tool of tools) {
			expect(tool.getBoundingClientRect().right).toBeLessThanOrEqual(right + 0.5)
			expect(tool.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
		}
		expect(view.container.querySelector('.watch-fare')?.textContent).toContain('17,99')
		// Fri 11 to Thu 17 spans two calendar rows, as the search grid draws them.
		expect(view.container.querySelectorAll('.fare-grid td')).toHaveLength(14)
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ width: 320, nativeSize: '32px', grid: null },
		{ width: 360, nativeSize: '20.8px', grid: null },
		{ width: 390, nativeSize: '16px', grid: null },
		{ width: 412, nativeSize: '16px', grid: null },
		{ width: 412, nativeSize: '20.8px', grid: null },
		// The tablet Tag step draws the grid in a side column: 48px days on an
		// 820px screen, where "1206 83" overflowed (visual sweep, 2026-09-29).
		{ width: 820, nativeSize: '16px', grid: 340 },
		{ width: 820, nativeSize: '20.8px', grid: 340 },
	])('keeps three- and four-digit day prices inside their own cell at $width px with $nativeSize text (grid $grid)', async ({
		width, nativeSize, grid,
	}) => {
		// "133 99" was clipped on both sides of a Pixel 7a day cell (2026-09-29).
		await page.viewport(width, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const prices = [9.99, 49.99, 133.99, 999.99, 1234.99, 100, 250.5]
		const cells: CalendarCell[] = prices.map((price, index) => ({
			isoDay: `2026-09-${21 + index}`,
			past: false, resolved: true, price,
			durationMs: 4 * 3_600_000 + 25 * 60_000, changes: index === 2 ? 0 : 1,
			fromNow: index === 1,
			// "Teilpreis" is the longest word a day cell shows.
			partial: index === 4,
		}))
		// The page gutter and the card's own padding, as the Tag step draws the grid.
		const view = render(
			<div style={grid === null ? { padding: '0 32px' } : { width: `${grid}px` }}>
				<FareGrid cells={cells} onOpenDay={() => undefined} />
			</div>,
		)
		const dayCells = [...view.container.querySelectorAll<HTMLElement>('.fare-grid .fare-cell')]
			.filter(cell => cell.querySelector('.fare-price sup'))
		expect(dayCells).toHaveLength(prices.length)
		for (const cell of dayCells) expect(layoutOverflows(cell)).toEqual([])
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '130 %', nativeSize: '20.8px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps every primary screen and both manual-add sheets inside the viewport at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const user = userEvent.setup()
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		const view = render(<App />)

		await screen.findByRole('button', { name: /Preise für \d+ Tage suchen/ })
		expect(layoutOverflows(view.container)).toEqual([])
		const wrappedNavLabels = [...view.container.querySelectorAll<HTMLElement>('.nav-label')]
			.filter(label => {
				const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight)
				return label.getBoundingClientRect().height > lineHeight + 1
			})
			.map(label => label.textContent)
		expect(wrappedNavLabels).toEqual([])
		for (const label of view.container.querySelectorAll<HTMLElement>('.nav-label')) {
			const button = label.closest('button')
			expect(button).not.toBeNull()
			if (!button) continue
			const labelRect = label.getBoundingClientRect()
			const buttonRect = button.getBoundingClientRect()
			expect(labelRect.left).toBeGreaterThanOrEqual(buttonRect.left - 0.5)
			expect(labelRect.right).toBeLessThanOrEqual(buttonRect.right + 0.5)
		}

		await user.click(screen.getByRole('tab', { name: 'Preise' }))
		await screen.findByRole('heading', { name: 'Preisalarme' })
		expect(layoutOverflows(view.container)).toEqual([])
		await user.click(screen.getByRole('button', { name: 'Preisalarm hinzufügen' }))
		expect(layoutOverflows(view.container)).toEqual([])
		await user.click(screen.getByRole('button', { name: 'Schließen' }))

		await user.click(screen.getByRole('tab', { name: 'Fahrten' }))
		await screen.findByRole('heading', { name: 'Fahrten' })
		expect(layoutOverflows(view.container)).toEqual([])
		await user.click(screen.getByRole('button', { name: 'Fahrt hinzufügen' }))
		expect(layoutOverflows(view.container)).toEqual([])
		await user.click(screen.getByRole('button', { name: 'Schließen' }))

		await user.click(screen.getByRole('tab', { name: 'Profil' }))
		await screen.findByRole('heading', { name: 'Profil' })
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the Daten & Sync sheet and the DB login confirmation inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const user = userEvent.setup()
		const view = render(
			<div className="sheet-body" data-testid="sync-layout-surface">
				<SyncSettings
					platform="ios"
					iCloud={{ enabled: false, phase: 'idle', lastSyncedAt: null, message: null }}
					db={{ phase: 'signedOut', identity: null, summary: null, message: null }}
					onEnableICloud={() => undefined}
					onRetryICloud={() => undefined}
					onDbLogin={() => undefined}
					onDbRefresh={() => undefined}
					onDbLogout={() => undefined}
				/>
			</div>,
		)
		const surface = view.getByTestId('sync-layout-surface')

		expect(layoutOverflows(surface)).toEqual([])
		expect(screen.getByRole('checkbox', { name: /^iCloud-Sync/ })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Bei DB anmelden' }))
		expect(screen.getByRole('heading', { name: 'DB-Konto verbinden?' })).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each(['16px', '32px'])('keeps all outer borders and whole labels at %s in a settings card', async nativeSize => {
		await page.viewport(320, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(<div className="settings-card"><ThemeToggle /></div>)
		const group = within(view.container).getByRole('group', { name: 'Farbschema' })
		for (const label of ['Hell', 'Dunkel', 'System']) {
			await userEvent.click(within(group).getByRole('button', { name: label }))
			const style = getComputedStyle(group)
			expect([style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]).toEqual(['1px', '1px', '1px', '1px'])
			for (const button of group.querySelectorAll('button')) {
				const range = document.createRange()
				range.selectNodeContents(button)
				expect(range.getBoundingClientRect().width).toBeLessThanOrEqual(button.clientWidth)
			}
			expect(layoutOverflows(view.container)).toEqual([])
		}
	})

	it.each([
		{ textSize: '130 %', nativeSize: '20.8px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps expanded search and profile controls inside the viewport at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const user = userEvent.setup()
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		const view = render(<App />)

		await screen.findByRole('button', { name: /Preise für \d+ Tage suchen/ })
		for (const summary of view.container.querySelectorAll<HTMLElement>('main details > summary')) {
			await user.click(summary)
		}
		expect(layoutOverflows(view.container)).toEqual([])

		await user.click(screen.getByRole('tab', { name: 'Profil' }))
		await screen.findByRole('heading', { name: 'Profil' })
		expect(layoutOverflows(view.container)).toEqual([])
		// Every row on the overview reads the same way: bold label, value caption.
		const rows = [...view.container.querySelectorAll<HTMLElement>('.settings-card > .disclosure-row > .disclosure-row-copy > strong')]
		expect(rows.length).toBeGreaterThan(8)
		expect(new Set(rows.map(row => getComputedStyle(row).fontSize)).size).toBe(1)
		// Opened on purpose: the geometry check is about the sheets one level
		// below fitting the surface, which the closed overview would not exercise.
		for (const label of ['Reisende & Klasse', 'Standardfilter', 'Weitere Anbieter', 'Z\u00fcge & Umstiege']) {
			await user.click(screen.getByRole('button', { name: new RegExp(`^${label.replace(/[&]/g, '&')}`) }))
			const sheet = await screen.findByRole('dialog')
			expect(sheet.getAttribute('aria-labelledby')).not.toBeNull()
			expect(layoutOverflows(sheet)).toEqual([])
			await user.click(screen.getByRole('button', { name: 'Fertig' }))
		}
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the Zuverl\u00e4ssigste marker inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<div className="picker" data-testid="reliable-marker-surface">
				<ul className="connections">
					<ConnectionRow
						connection={connection}
						expanded={false}
						firstClass={false}
						markers={['safest']}
						delays={layoutDelays}
						score={score}
						onToggle={() => undefined}
					/>
				</ul>
			</div>,
		)
		const surface = view.getByTestId('reliable-marker-surface')
		expect(screen.getByText('Zuverl\u00e4ssigste')).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ viewportWidth: 320, surfaceWidth: 320, textSize: 'normal', nativeSize: '16px', state: 'collapsed', expanded: false },
		{ viewportWidth: 320, surfaceWidth: 320, textSize: 'normal', nativeSize: '16px', state: 'expanded', expanded: true },
		{ viewportWidth: 360, surfaceWidth: 360, textSize: 'normal', nativeSize: '16px', state: 'collapsed', expanded: false },
		{ viewportWidth: 360, surfaceWidth: 360, textSize: 'normal', nativeSize: '16px', state: 'expanded', expanded: true },
		{ viewportWidth: 320, surfaceWidth: 320, textSize: '200 %', nativeSize: '32px', state: 'collapsed', expanded: false },
		{ viewportWidth: 320, surfaceWidth: 320, textSize: '200 %', nativeSize: '32px', state: 'expanded', expanded: true },
		{ viewportWidth: 360, surfaceWidth: 360, textSize: '200 %', nativeSize: '32px', state: 'collapsed', expanded: false },
		{ viewportWidth: 360, surfaceWidth: 360, textSize: '200 %', nativeSize: '32px', state: 'expanded', expanded: true },
		{ viewportWidth: 720, surfaceWidth: 320, textSize: 'normal', nativeSize: '16px', state: 'nested', expanded: false },
		{ viewportWidth: 720, surfaceWidth: 360, textSize: 'normal', nativeSize: '16px', state: 'nested', expanded: false },
		{ viewportWidth: 720, surfaceWidth: 320, textSize: '200 %', nativeSize: '32px', state: 'nested', expanded: false },
		{ viewportWidth: 720, surfaceWidth: 360, textSize: '200 %', nativeSize: '32px', state: 'nested', expanded: false },
	])('keeps the $state 1st-class comparison inside a $surfaceWidth px surface at $textSize text', async ({
		viewportWidth, surfaceWidth, nativeSize, expanded,
	}) => {
		await page.viewport(viewportWidth, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<div className="picker" data-testid="layout-surface" style={{ width: `${surfaceWidth}px` }}>
				<ul className="connections">
					<ConnectionRow
						connection={connection}
						expanded={expanded}
						selected
						firstClass
						showClass
						className="is-first-class-comparison"
						delays={layoutDelays}
						score={score}
						fastestDurationMs={4 * 3_600_000 + 5 * 60_000}
						action={(
							<button type="button" className="chip-button">
								Suche auf 1. Klasse umstellen
							</button>
						)}
						onToggle={() => undefined}
					/>
				</ul>
			</div>,
		)

		const surface = view.getByTestId('layout-surface')
		expect(document.documentElement.clientWidth).toBe(viewportWidth)
		expect(layoutOverflows(surface)).toEqual([])

		// The Kennzahl line and the action share the footer without touching;
		// opened, the action moves under the details with Schliessen beside it.
		const facts = surface.querySelector<HTMLElement>('.connection-facts')
		const action = screen.getByRole('button', { name: 'Suche auf 1. Klasse umstellen' })
		const reliability = surface.querySelector<HTMLElement>('.connection-reliability')
		const occupancy = surface.querySelector<HTMLElement>('.connection-load')
		const textRects = (element: HTMLElement): DOMRect[] => {
			const range = document.createRange()
			range.selectNodeContents(element)
			return [...range.getClientRects()]
		}
		const intersects = (left: DOMRect, right: DOMRect): boolean =>
			Math.min(left.right, right.right) - Math.max(left.left, right.left) > 0.5
			&& Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 0.5

		expect(facts).not.toBeNull()
		expect(reliability).not.toBeNull()
		expect(occupancy).not.toBeNull()
		if (facts) expect(intersects(facts.getBoundingClientRect(), action.getBoundingClientRect())).toBe(false)
		if (reliability && occupancy) {
			expect(textRects(reliability).some(left =>
				textRects(occupancy).some(right => intersects(left, right)),
			)).toBe(false)
		}
		if (expanded) {
			const close = screen.getByRole('button', { name: 'Details schließen' })
			const itinerary = surface.querySelector<HTMLElement>('.itinerary')!
			expect(action.getBoundingClientRect().top).toBeGreaterThanOrEqual(itinerary.getBoundingClientRect().bottom - 0.5)
			expect(intersects(close.getBoundingClientRect(), action.getBoundingClientRect())).toBe(false)
		}
		// The class of a row in the OTHER class stays legible beside the vendor.
		const classTag = screen.getByText('1. Klasse', { selector: '.travel-class-tag' })
		expect(classTag.getBoundingClientRect().right).toBeLessThanOrEqual(surface.getBoundingClientRect().right + 0.5)
	})

	it('separates large-text leg times, stations and mixed class labels at 320 px', async () => {
		await page.viewport(320, 1100)
		document.documentElement.style.setProperty('--native-text-size', '32px')
		const mixedClassConnection: Connection = {
			...connection,
			firstClass: true,
			legs: [
				{ ...connection.legs[0], firstClassUnavailable: false },
				{
					...connection.legs[1],
					line: 'S 4', product: 'SBAHN', category: 'S', number: '4',
					from: 'München-Pasing', firstClassUnavailable: true,
				},
			],
		}
		const view = render(
			<div className="picker" data-testid="mixed-class-leg-surface">
				<ul className="connections">
					<ConnectionRow
						connection={mixedClassConnection}
						expanded
						selected
						firstClass
						delays={layoutDelays}
						score={score}
						action={<button type="button" className="book is-compact">Gewählt</button>}
						onToggle={() => undefined}
					/>
				</ul>
			</div>,
		)

		const surface = view.getByTestId('mixed-class-leg-surface')
		expect(screen.getByText('Preis 1. Klasse')).toBeTruthy()
		expect(screen.getByText('Zug nur 2. Klasse')).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])

		for (const row of surface.querySelectorAll<HTMLElement>('.itinerary-leg')) {
			const times = [...row.querySelectorAll<HTMLElement>(':scope > .itinerary-time')]
			const stations = [...row.querySelectorAll<HTMLElement>(':scope > .itinerary-stop')]
			expect(times).toHaveLength(2)
			expect(stations).toHaveLength(2)
			for (let index = 0; index < times.length; index++) {
				const range = document.createRange()
				range.selectNodeContents(times[index])
				const rects = [...range.getClientRects()]
				const timeRight = Math.max(...rects.map(rect => rect.right))
				const timeBottom = Math.max(...rects.map(rect => rect.bottom))
				// Beside the stop where the width allows, above it at 200 % text -
				// never over it.
				const beside = timeRight <= stations[index].getBoundingClientRect().left + 0.5
				const above = timeBottom <= stations[index].getBoundingClientRect().top + 0.5
				expect(beside || above).toBe(true)
			}
		}
	})

	it.each([
		{ viewportWidth: 948, nativeSize: '32px', stacked: false, textSize: '200 %' },
		{ viewportWidth: 390, nativeSize: '16px', stacked: false, textSize: 'normal' },
		{ viewportWidth: 320, nativeSize: '16px', stacked: false, textSize: 'normal' },
		{ viewportWidth: 320, nativeSize: '32px', stacked: true, textSize: '200 %' },
	])('keeps the three row anchors on one line at $viewportWidth px and $textSize text, or stacks them', async ({
		viewportWidth, nativeSize, stacked,
	}) => {
		await page.viewport(viewportWidth, 900)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const view = render(
			<div className="picker" data-testid="anchor-layout-surface">
				<ul className="connections">
					<ConnectionRow
						connection={connection}
						expanded={false}
						selected={false}
						firstClass={false}
						delays={layoutDelays}
						score={score}
						action={<button type="button" className="chip-button">Wählen</button>}
						onToggle={() => undefined}
					/>
				</ul>
			</div>,
		)

		const surface = view.getByTestId('anchor-layout-surface')
		const clock = surface.querySelector<HTMLElement>('.connection-clock')!.getBoundingClientRect()
		const duration = surface.querySelector<HTMLElement>('.connection-duration')!.getBoundingClientRect()
		const price = surface.querySelector<HTMLElement>('.connection-price')!.getBoundingClientRect()
		if (stacked) {
			// 320 px at 200 % text: one anchor per line, none of them cut.
			expect(price.top).toBeGreaterThanOrEqual(clock.bottom - 0.5)
			expect(duration.top).toBeGreaterThanOrEqual(price.bottom - 0.5)
		} else {
			// Clock left, duration between, price right - one line, in that order.
			// Baseline-aligned, so the two type sizes differ in top by a few px.
			expect(Math.abs(clock.top - price.top)).toBeLessThan(6)
			expect(duration.left).toBeGreaterThanOrEqual(clock.right - 0.5)
			expect(price.left).toBeGreaterThanOrEqual(duration.right - 0.5)
		}
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ nativeSize: '20px', textSize: '125 %', columns: 3 },
		{ nativeSize: '32px', textSize: '200 %', columns: 2 },
	])('keeps six time windows and connection prices inside a 360 px Android card at $textSize text', async ({
		nativeSize, columns,
	}) => {
		await page.viewport(360, 1100)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const pricedConnection: Connection = {
			...connection,
			departure: '2026-08-20T05:06:00+02:00',
			arrival: '2026-08-20T09:14:00+02:00',
			durationMs: 4 * 3_600_000 + 8 * 60_000,
			changes: 3,
			price: 120.99,
			legs: [{
				...connection.legs[0],
				departure: '2026-08-20T05:06:00+02:00',
				arrival: '2026-08-20T09:14:00+02:00',
			}],
		}
		const windows = [
			['22:00', '05:00', 120.99],
			['05:00', '08:00', 129.99],
			['08:00', '11:00', 133.74],
			['11:00', '14:00', 129.99],
			['14:00', '17:00', 124.74],
			['17:00', '22:00', 137.49],
		] as const
		const intervals: FareInterval[] = windows.map(([from, to, price], index) => ({
			from: `2026-08-${index === 0 ? '19' : '20'}T${from}:00+02:00`,
			to: `2026-08-20T${to}:00+02:00`,
			price,
			isBest: index === 0,
			partial: false,
			connections: index === 1 ? [pricedConnection] : [],
		}))
		const result: CalendarCell = {
			isoDay: '2026-08-20', past: false, price: 120.99, intervals,
		}
		const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })
		const client: DbApi = {
			locations: async () => [],
			bestPriceForDay: async () => makeDayFares({ isoDay: result.isoDay, intervals }),
			journeysAt: async () => [],
			fareLadder: async () => [],
			journeyFromShare: async () => null,
		}
		const view = render(
			<ConnectionPicker
				cell={result}
				api={client}
				operators={[]}
				origin={station('Berlin Hbf')}
				destination={station('M\u00fcnchen Hbf')}
				filters={noFilters()}
				options={defaultFareOptions()}
				compareFirstClass={false}
				ownsDeutschlandTicket={false}
				selected={null}
				selectedTrip={null}
				watched={false}
				offerWatch={false}
				onSelect={() => undefined}
				onSelectTrip={() => undefined}
				onWatchDay={() => undefined}
			/>,
		)

		const surface = view.container.querySelector<HTMLElement>('.picker')!
		expect(surface.querySelectorAll('.interval')).toHaveLength(6)
		// Count rendered columns: the strip is a <fieldset>, whose grid lives on an anonymous
		// inner box, so its computed grid-template-columns stays the declared value.
		const columnStarts = new Set(Array.from(surface.querySelectorAll<HTMLElement>('.interval'),
			interval => Math.round(interval.getBoundingClientRect().left)))
		expect(columnStarts.size).toBe(columns)
		for (const interval of surface.querySelectorAll<HTMLElement>('.interval')) {
			expect(interval.getBoundingClientRect().width).toBeGreaterThanOrEqual(48)
			expect(interval.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
		}
		for (const label of surface.querySelectorAll<HTMLElement>('.interval .caption')) {
			expect(renderedLineCount(label)).toBe(1)
		}
		for (const price of surface.querySelectorAll<HTMLElement>('.interval .num')) {
			expect(renderedLineCount(price)).toBe(1)
		}
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ width: 320, textSize: 'normal', nativeSize: '16px' },
		{ width: 320, textSize: '200 %', nativeSize: '32px' },
		{ width: 360, textSize: 'normal', nativeSize: '16px' },
		{ width: 360, textSize: '200 %', nativeSize: '32px' },
	])('keeps both individual watch limits inside $width px at $textSize text', async ({
		width, nativeSize,
	}) => {
		await page.viewport(width, 1100)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		render(
			<div className="picker" data-testid="watch-layout-surface">
				<ThresholdWatch
					native
					routes={[
						{
							leg: 'outbound',
							from: 'M\u00fcnchen Hauptbahnhof',
							to: 'Hamburg Hauptbahnhof',
							stats: {
								cheapest: 39.99,
								dearest: 111.99,
								median: 54.99,
								priced: 14,
								cheapestDay: '2026-08-26',
								cheapestWeekday: 2,
							},
							window: { from: '2026-08-24', to: '2026-08-30' },
							dated: true,
						},
						{
							leg: 'inbound',
							from: 'Hamburg Hauptbahnhof',
							to: 'M\u00fcnchen Hauptbahnhof',
							stats: {
								cheapest: 63.99,
								dearest: 124.99,
								median: 79.99,
								priced: 14,
								cheapestDay: '2026-09-01',
								cheapestWeekday: 1,
							},
							window: { from: '2026-08-31', to: '2026-09-06' },
							dated: true,
						},
					]}
					onWatch={() => undefined}
				/>
			</div>,
		)

		const user = userEvent.setup()
		await user.click(screen.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ }))
		// The sheet is the surface: a phone-height dialog whose body scrolls
		// under the pinned title and footer.
		const sheet = document.querySelector<HTMLElement>('dialog.sheet')!
		expect(screen.getAllByText('Melden, wenn der Preis unter', { exact: true })).toHaveLength(2)
		expect(screen.getByRole('button', { name: 'Hinfahrt beobachten' })).toBeTruthy()
		expect(screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' })).toBeTruthy()
		expect(sheet.getBoundingClientRect().width).toBeLessThanOrEqual(width)
		expect(layoutOverflows(sheet)).toEqual([])
		const foot = sheet.querySelector<HTMLElement>('.sheet-foot')!
		const body = sheet.querySelector<HTMLElement>('.sheet-body')!
		expect(foot.getBoundingClientRect().top).toBeGreaterThanOrEqual(body.getBoundingClientRect().bottom - 0.5)
		expect(foot.getBoundingClientRect().bottom).toBeLessThanOrEqual(sheet.getBoundingClientRect().bottom + 2)
		expect(sheet.getBoundingClientRect().height)
			.toBeLessThanOrEqual(Math.max(window.innerHeight, document.documentElement.clientHeight) + 2)
	})

	it.each([
		{ width: 320, textSize: 'normal', nativeSize: '16px' },
		{ width: 320, textSize: '200 %', nativeSize: '32px' },
		{ width: 390, textSize: 'normal', nativeSize: '16px' },
		{ width: 1024, textSize: 'normal', nativeSize: '16px' },
	])('keeps the search form rows and date cards inside $width px at $textSize text', async ({
		width, nativeSize,
	}) => {
		await page.viewport(width, 1100)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		localStorage.setItem(APP_STATE_KEY, JSON.stringify({ ...emptyAppState(), onboardedAt: Date.now() }))
		localStorage.setItem(WATCHES_KEY, '[]')
		localStorage.setItem(JOURNEYS_KEY, '[]')
		const view = render(<App />)
		const user = userEvent.setup()
		await screen.findByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ })
		await user.click(screen.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }))
		await user.click(document.querySelector<HTMLElement>('.when-card')!)

		// Every station row keeps its one 44px action on the same line.
		const rows = [...document.querySelectorAll<HTMLElement>('.field-row')]
		expect(rows.length).toBeGreaterThanOrEqual(2)
		const swap = screen.getByRole('button', { name: 'Start und Ziel tauschen' })
		const origin = screen.getByRole('combobox', { name: 'Startbahnhof' })
		expect(swap.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
		expect(swap.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
		const centre = (element: Element): number => {
			const rect = element.getBoundingClientRect()
			return (rect.top + rect.bottom) / 2
		}
		expect(Math.abs(centre(swap) - centre(origin))).toBeLessThan(2)
		// Two stable summaries stay equal; the selected leg opens the calendar.
		const cards = [...document.querySelectorAll<HTMLElement>('.when-card')]
		expect(cards).toHaveLength(2)
		if (width >= 390 && nativeSize === '16px') {
			expect(Math.abs(cards[0].getBoundingClientRect().top - cards[1].getBoundingClientRect().top)).toBeLessThan(1)
		}
		// The return's "x" lives in the card's corner, so adding a return does
		// not make its card taller than the Hinfahrt card (Pixel review,
		// 2026-09-08), and the dates never run under the control.
		const legs = [...document.querySelectorAll<HTMLElement>('.when-leg')]
		expect(legs).toHaveLength(1)
		expect(Math.abs(legs[0].getBoundingClientRect().height - cards[0].getBoundingClientRect().height)).toBeLessThan(1)
		const remove = screen.getByRole('button', { name: 'Rückfahrt entfernen' })
		expect(remove.getBoundingClientRect().width).toBeGreaterThanOrEqual(40)
		expect(remove.getBoundingClientRect().height).toBeGreaterThanOrEqual(40)
		expect(legs[0].getBoundingClientRect().right - remove.getBoundingClientRect().right).toBeLessThan(6)
		const returnDate = cards[1].querySelector<HTMLElement>('strong')!
		expect(returnDate.getBoundingClientRect().right).toBeLessThanOrEqual(remove.getBoundingClientRect().left)
		expect(cards.every(card => card.querySelector('input[type="date"]') === null)).toBe(true)
		const calendar = screen.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })
		expect(calendar.querySelectorAll('input[type="date"]')).toHaveLength(0)
		const days = [...calendar.querySelectorAll<HTMLElement>('.range-calendar-day')]
		expect(days.length).toBeGreaterThanOrEqual(28)
		for (const day of days) {
			expect(day.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
			expect(day.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
		}
		// Feedback 2026-09-23: paging months moved the arrows by a whole week
		// row, so a quick second tap missed. Every month now keeps six rows.
		const next = within(calendar).getByRole('button', { name: 'Nächster Monat' }) as HTMLButtonElement
		// Read positions only once the sheet has finished sliding in.
		const settledTop = async (element: HTMLElement): Promise<number> => {
			let last = Number.NaN
			for (let frame = 0; frame < 90; frame++) {
				await new Promise(resolve => requestAnimationFrame(resolve))
				const top = element.getBoundingClientRect().top
				if (Math.abs(top - last) < 0.5) return top
				last = top
			}
			return last
		}
		const arrowTop = await settledTop(next)
		for (let step = 0; step < 5 && !next.disabled; step++) {
			await user.click(next)
			expect(Math.abs(await settledTop(next) - arrowTop)).toBeLessThan(1)
		}
		expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
		expect(layoutOverflows(view.container)).toEqual([])
	})

	it.each([
		{ width: 320, textSize: 'normal', nativeSize: '16px', columns: 1 },
		{ width: 320, textSize: '200 %', nativeSize: '32px', columns: 1 },
		{ width: 360, textSize: 'normal', nativeSize: '16px', columns: 1 },
		{ width: 360, textSize: '200 %', nativeSize: '32px', columns: 1 },
		{ width: 690, textSize: 'normal', nativeSize: '16px', columns: 1 },
		{ width: 690, textSize: '200 %', nativeSize: '32px', columns: 1 },
		{ width: 1024, textSize: 'normal', nativeSize: '16px', columns: 2 },
		{ width: 1024, textSize: '200 %', nativeSize: '32px', columns: 2 },
	])('keeps the reordered overview inside $width px at $textSize text', async ({
		width, nativeSize, columns,
	}) => {
		await page.viewport(width, 1200)
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const origin: Station = { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' }
		const destination: Station = { id: 'A=1@O=Muenchen Hbf@', extId: '8000261', name: 'Muenchen Hbf' }
		const chosen = {
			...connection,
			legs: connection.legs.map(part => ({ ...part, product: 'REGIONAL', category: 'RE' })),
		}
		const api: DbApi = {
			locations: async () => [],
			bestPriceForDay: async (_from, _to, isoDay) => makeDayFares({ isoDay }),
			journeysAt: async (_from, _to, _when, options) =>
				options.deutschlandTicketOnly ? [chosen] : [],
			fareLadder: async () => [],
			journeyFromShare: async () => null,
		}
		const vendoApi: VendoApi = {
			searchStations: async () => [],
			nearbyStations: async () => [],
			departures: async () => [],
			arrivals: async () => [],
			trainRun: async () => { throw new Error('not used') },
		}
		const options = defaultFareOptions()
		options.travellers = options.travellers.map(traveller => ({
			...traveller, deutschlandTicket: true,
		}))
		const summaryLeg: SummaryLeg = {
			key: 'outbound', origin, destination, isoDay: '2026-08-15',
			connection, dayPrice: connection.price,
		}
		// The page's side padding: the booking foot bleeds exactly that far
		// (2026-09 audit, 2b), so the guard measures it as the app does.
		const view = render(
			<div className="picker" data-testid="savings-layout-surface" style={{ paddingInline: 'var(--space-4)' }}>
				<TripSummary
					legs={[summaryLeg]}
					api={api}
					vendoApi={vendoApi}
					operators={[]}
					hiddenOperators={[]}
					options={options}
					ownsDeutschlandTicket
					nights={null}
					onEdit={() => undefined}
					onTrackJourney={() => undefined}
					watchOffer={(
						<NamedDayWatch
							days={[{
								leg: 'outbound',
								isoDay: '2026-08-15',
								price: connection.price,
								from: 'Berlin Hbf',
								to: 'M\u00fcnchen Hbf',
								watched: false,
							}]}
							onWatch={() => undefined}
						/>
					)}
				/>
			</div>,
		)
		const surface = view.getByTestId('savings-layout-surface')

		expect(screen.getByRole('button', { name: 'Details anzeigen' }).getAttribute('aria-expanded')).toBe('false')
		expect(screen.getByRole('heading', { name: 'Sparchecks' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeNull()
		const booking = screen.getByRole('link', { name: /^Bei bahn\.de buchen/ })
		const nextActions = screen.getByRole('group', { name: 'Nach dem Buchen' })
		const journeys = surface.querySelector<HTMLElement>('.trip-journeys')!
		const checks = surface.querySelector<HTMLElement>('.trip-checks')!
		// Two switch rows in one card, the booking in a sticky foot (2026-09
		// audit, 2b); from 64 rem the checks stand right of the legs, whatever
		// the text size (D2).
		const follow = screen.getByRole('checkbox', { name: /Fahrt verfolgen/ })
		const watch = screen.getByRole('checkbox', { name: /Preis beobachten/ })
		const pay = surface.querySelector<HTMLElement>('.trip-pay')!
		expect(pay.contains(booking)).toBe(true)
		expect(getComputedStyle(pay).position).toBe('sticky')
		expect(follow.getBoundingClientRect().height).toBeGreaterThanOrEqual(24)
		if (columns === 2) {
			expect(checks.getBoundingClientRect().left).toBeGreaterThanOrEqual(journeys.getBoundingClientRect().right - 0.5)
			expect(nextActions.getBoundingClientRect().left).toBeGreaterThanOrEqual(pay.getBoundingClientRect().right - 0.5)
		} else {
			expect(checks.getBoundingClientRect().top).toBeGreaterThanOrEqual(journeys.getBoundingClientRect().bottom - 0.5)
			expect(nextActions.getBoundingClientRect().top).toBeGreaterThanOrEqual(checks.getBoundingClientRect().bottom - 0.5)
		}
		// Each row keeps its switch beside its copy, never over it.
		const watchNote = document.getElementById(watch.getAttribute('aria-describedby')!)!
		expect(watchNote.textContent).toMatch(/Limit/)
		expect(watch.getBoundingClientRect().right).toBeLessThanOrEqual(
			watchNote.getBoundingClientRect().left + 0.5)
		expect(layoutOverflows(surface)).toEqual([])

		// "Aendern" opens the limit field under the row and nothing spills.
		await userEvent.click(within(nextActions).getByRole('button', { name: /\u00c4ndern/ }))
		expect(within(nextActions).getAllByLabelText(/Preislimit/).length).toBeGreaterThanOrEqual(1)
		expect(within(nextActions).queryByRole('checkbox', { name: /Preis beobachten/ })).toBeNull()
		expect(within(nextActions).getByRole('button', { name: /^Mit diesem? Limits? beobachten$/ })).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])

		await screen.findByText('Deutschlandticket', { selector: '.check-label' })
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps every Fahrten archive status inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const archived: TrackedJourney = {
			id: 'layout-archive',
			createdAt: Date.parse('2026-06-01T07:00:00+02:00'),
			legs: [{
				line: 'ICE 706', category: 'ICE', number: '706',
				from: 'M\u00fcnchen Hbf', to: 'Berlin Hbf',
				fromExtId: '8000261', toExtId: '8098160',
				departure: '2026-06-01T08:55:00+02:00', arrival: '2026-06-01T12:33:00+02:00',
				actualArrival: null, cancelled: false,
			}],
			farePaidEur: null,
			lastCheckedAt: null,
		}
		const view = render(
			<div data-testid="archive-layout-surface">
				<JourneyList
					journeys={[archived]}
					now={Date.parse('2026-08-18T10:00:00+02:00')}
					onFare={() => undefined}
					onRemove={() => undefined}
				/>
			</div>,
		)
		const surface = view.getByTestId('archive-layout-surface')
		await userEvent.click(screen.getByText('Archiv'))
		expect(screen.getByText('Ankunft nicht erfasst')).toBeTruthy()
		expect(layoutOverflows(surface)).toEqual([])
	})

	/*
	 * The blocked-source message is one of the longest errors the app can show,
	 * because it names both honest recovery paths. Taken from
	 * userErrorMessage rather than pasted, so rewording the copy re-runs this
	 * geometry rather than quietly outgrowing it.
	 */
	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps the longest error message inside 320 px at $textSize text', async ({ nativeSize }) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const blocked = Object.assign(new Error('OPS_BLOCKED'), { name: 'BlockedError' })
		const view = render(
			<div data-testid="error-layout-surface">
				<p className="error" role="alert">{userErrorMessage(blocked)}</p>
			</div>,
		)
		const surface = view.getByTestId('error-layout-surface')
		expect(screen.getByRole('alert').textContent).toContain('Versuche es sp\u00e4ter')
		expect(layoutOverflows(surface)).toEqual([])
	})

	it.each([
		{ width: 390, height: 844 },
		{ width: 1280, height: 900 },
	])('keeps the Tag filter row, its chips and the calendar inside $width px', async ({ width, height }) => {
		await page.viewport(width, height)
		const days = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11']
		const cells: CalendarCell[] = days.map(isoDay => ({ isoDay, past: false, resolved: true, price: 29.99, changes: 0, durationMs: 14_400_000 }))
		const view = render(
			<div data-testid="day-filter-surface">
				<DayResults
					origin="Berlin Hbf" destination={'M\u00fcnchen Hbf'} direction={null}
					range={{ from: '2026-10-05', until: '2026-10-11' }} cells={cells} day="2026-10-07"
					options={defaultFareOptions()} alternative={null} operators={[]} view="calendar" onView={() => undefined}
					weekdays={ALL_WEEKDAYS} onWeekdays={() => undefined} onPickDay={() => undefined}
					filters={{
						...noFilters(), departureAfterMinutes: 9 * 60, departureBeforeMinutes: 15 * 60,
						maxExtraDurationMinutes: 60, excludeBus: true, overnight: 'exclude', maxOccupancy: 2,
					}}
					onFilters={() => undefined}
				/>
			</div>,
		)
		const surface = view.getByTestId('day-filter-surface')
		const trigger = screen.getByRole('button', { name: 'Filter (5)' })
		const card = surface.querySelector<HTMLElement>('.day-card')!
		const row = surface.querySelector<HTMLElement>('.day-filters')!
		expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
		expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(card.getBoundingClientRect().top)
		expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(surface.querySelector('.day-head')!.getBoundingClientRect().bottom - 1)
		expect(layoutOverflows(surface)).toEqual([])
		await userEvent.click(trigger)
		expect(layoutOverflows(screen.getByRole('dialog', { name: 'Filter' }))).toEqual([])
	})

	it.each([
		{ textSize: 'normal', nativeSize: '16px' },
		{ textSize: '200 %', nativeSize: '32px' },
	])('keeps route favourites, the zero-favourites hint and 48 px star targets inside 320 px at $textSize text', async ({
		nativeSize,
	}) => {
		document.documentElement.style.setProperty('--native-text-size', nativeSize)
		const now = Date.parse('2026-11-14T10:00:00+01:00')
		const berlin: Station = { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' }
		const munich: Station = { id: 'A=1@O=M\u00fcnchen Hbf@', extId: '8000261', name: 'M\u00fcnchen Hbf' }
		const view = render(
			<div className="search-routes" data-testid="route-favorites-surface" style={{ padding: '0 16px' }}>
				<RouteChips
					routes={[{
						id: 'hamburg>koeln',
						origin: { id: 'hamburg', extId: '', name: 'Hamburg Hbf' },
						destination: { id: 'koeln', extId: '', name: 'K\u00f6ln Hbf' },
						lastUsedAt: now - 3_600_000,
						pinned: false,
						lastCheapest: 39.99,
					}]}
					currentRoute={{ origin: berlin, destination: munich }}
					onPick={() => undefined}
					onTogglePin={() => undefined}
					onToggleFavoriteRoute={() => undefined}
					onRemoveRecent={() => undefined}
					onRestoreRecent={() => undefined}
				/>
			</div>,
		)
		const surface = view.getByTestId('route-favorites-surface')
		const saveCurrent = screen.getByRole('button', { name: 'Berlin Hbf nach M\u00fcnchen Hbf als Favorit speichern' })
		const star = screen.getByRole('button', { name: 'Hamburg Hbf nach K\u00f6ln Hbf als Favorit speichern' })
		expect(screen.getByText('Zuletzt gesucht')).toBeTruthy()
		expect(screen.getByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toBeTruthy()
		expect(saveCurrent.getBoundingClientRect().height).toBeGreaterThanOrEqual(47.5)
		expect(star.getBoundingClientRect().width).toBeGreaterThanOrEqual(47.5)
		expect(star.getBoundingClientRect().height).toBeGreaterThanOrEqual(47.5)
		expect(layoutOverflows(surface)).toEqual([])
	})
})
