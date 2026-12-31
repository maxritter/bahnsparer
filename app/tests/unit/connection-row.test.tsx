import { describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { ConnectionRow } from '../../src/components/ConnectionRow.js'
import { VouchersContext } from '../../src/components/VoucherContext.js'
import { createDelayTable, type RawDelayTable } from '../../src/lib/delay-table.js'
import type { ConnectionScore } from '../../src/lib/score.js'
import type { Connection, Leg } from '../../src/lib/types.js'
import { makeLeg } from '../support/factories.js'

const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	line: 'ICE 519', product: 'ICE', category: 'ICE', number: '519',
	from: 'A', to: 'B', fromExtId: null, toExtId: null,
	departure: '', arrival: '',
	...over,
})

/**
 * The journey a tester sent on 2026-08-20: Stuttgart Flughafen/Messe ->
 * Muenchen Hbf, where DB encodes the transfer as its own sections - a
 * zero-minute "Fahrrad" one at the same stop, then a 12-minute Fussweg to the
 * Hbf. The itinerary rendered "0 min Umstieg in Hauptbf (Arnulf-Klett-Platz),
 * Stuttgart - knapp" between a tram and the walk that IS the transfer.
 */
const transferViaWalk = (): Connection => ({
	departure: '2026-08-28T15:27:00+02:00',
	arrival: '2026-08-28T18:29:00+02:00',
	durationMs: 182 * 60_000,
	changes: 1,
	price: 21.74,
	legs: [
		leg({
			line: 'STB U6', product: 'TRAM', category: 'STB', number: null,
			from: 'Stuttgart Flughafen/Messe, Leinfelden-Echterdingen',
			to: 'Hauptbf (Arnulf-Klett-Platz), Stuttgart',
			departure: '2026-08-28T15:27:00+02:00', arrival: '2026-08-28T15:59:00+02:00',
		}),
		leg({
			line: 'Fahrrad', product: 'WALK', category: null, number: null,
			from: 'Hauptbf (Arnulf-Klett-Platz), Stuttgart',
			to: 'Hauptbf (Arnulf-Klett-Platz), Stuttgart',
			departure: '2026-08-28T15:59:00+02:00', arrival: '2026-08-28T15:59:00+02:00',
		}),
		leg({
			line: 'Fußweg', product: 'WALK', category: null, number: null,
			from: 'Hauptbf (Arnulf-Klett-Platz), Stuttgart',
			to: 'Stuttgart Hbf',
			departure: '2026-08-28T15:59:00+02:00', arrival: '2026-08-28T16:11:00+02:00',
		}),
		leg({
			from: 'Stuttgart Hbf', to: 'München Hbf',
			departure: '2026-08-28T16:17:00+02:00', arrival: '2026-08-28T18:29:00+02:00',
		}),
	],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
})

const renderRow = (connection: Connection): void => {
	render(
		<ul>
			<ConnectionRow
				connection={connection}
				expanded
				firstClass={false}
				delays={null}
				score={null}
				onToggle={vi.fn()}
			/>
		</ul>,
	)
}

describe('the itinerary around a transfer on foot', () => {
	const breclavTransfer = (): Connection => ({
		...transferViaWalk(),
		departure: '2026-09-17T11:28:00+02:00',
		arrival: '2026-09-17T19:49:00+02:00',
		price: 119.99,
		durationMs: 501 * 60_000,
		legs: [
			leg({
				line: 'RJ 175', product: 'EC_IC', category: 'RJ', number: '175',
				from: 'Berlin Hbf', to: 'B\u0159eclav', fromExtId: '8011160', toExtId: '5400202',
				departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
			}),
			leg({
				line: 'Fu\u00dfweg', product: 'WALK', category: null, number: null,
				from: 'B\u0159eclav', to: 'B\u0159eclav', fromExtId: '5400202', toExtId: '5400202',
				departure: '2026-09-17T18:47:00+02:00', arrival: '2026-09-17T18:55:00+02:00',
			}),
			leg({
				line: 'EC 207', product: 'EC_IC', category: 'EC', number: '207',
				from: 'B\u0159eclav', to: 'Wien Hbf', fromExtId: '5400202', toExtId: '8103000',
				departure: '2026-09-17T18:55:00+02:00', arrival: '2026-09-17T19:49:00+02:00',
			}),
		],
	})

	it('shows the full eight-minute same-station transfer, not zero minutes after its walk', () => {
		renderRow(breclavTransfer())
		const transfer = document.querySelector('.itinerary-transfer')
		expect(transfer?.textContent).toContain('8 min Umstieg')
		expect(transfer?.textContent).toContain('weiter 18:55')
		expect(screen.queryByText(/0 min Umstieg/)).toBeNull()
		expect(screen.getByText('Fu\u00dfweg')).toBeTruthy()
	})

	it.each(['missing', 'different'] as const)('does not infer a same-station transfer from equal names with %s station IDs', kind => {
		const connection = breclavTransfer()
		connection.legs[1].fromExtId = kind === 'missing' ? null : '5400999'
		renderRow(connection)
		expect(document.querySelector('.itinerary-transfer')?.textContent).toContain('0 min Umstieg')
	})

	it('renders no Umstieg warning into a walk, which is itself the transfer', () => {
		renderRow(transferViaWalk())
		expect(screen.queryByText(/0 min Umstieg/)).toBeNull()
		expect(screen.queryByText(/Umstieg in Hauptbf/)).toBeNull()
	})

	it('hides a zero-minute walk section, which carries no instruction', () => {
		renderRow(transferViaWalk())
		expect(screen.queryByText('Fahrrad')).toBeNull()
	})

	it('keeps the walk itself and the tight boarding window after it', () => {
		renderRow(transferViaWalk())
		expect(screen.getByText('Fußweg')).toBeTruthy()
		// The change into the ICE is one box in the timeline: its window, and
		// that it is tight. The station stands on the stop row above it.
		const transfer = screen.getByText(/6 min Umstieg/)
		expect(transfer.textContent).toContain('knapp')
		expect(transfer.closest('.itinerary-transfer')?.textContent).toContain('weiter 16:17')
		expect(screen.getAllByText('Stuttgart Hbf').length).toBeGreaterThan(0)
	})

	it('separates onboard equipment from the ICE Sprinter train type', () => {
		const connection = transferViaWalk()
		connection.legs[connection.legs.length - 1].amenities = ['Bordbistro', 'Sprinter']
		renderRow(connection)

		// One service line under the departure stop: the train, then its facts
		// as chips - type, facilities - never one comma-joined sentence.
		const service = screen.getByText('ICE 519', { selector: 'strong' }).closest('.itinerary-service') as HTMLElement
		const chips = [...service.querySelectorAll('.fact-chip')].map(chip => chip.textContent)
		expect(chips).toEqual(['Sprinter', 'Bordbistro'])
		expect(service.textContent).not.toContain('Bordbistro, Sprinter')
	})
})

describe('Deutschlandticket group copy', () => {
	it('renders umlauts instead of escape sequences in the pending group price', () => {
		renderRow({
			...transferViaWalk(),
			price: null,
			deutschlandTicketCovered: true,
		})
		const copy = screen.getByText(/Restpreis der Gruppe/)
		expect(copy.textContent).toContain('folgt in der \u00dcbersicht')
		expect(copy.textContent).not.toContain('\\u00')
	})
})

describe('the delay evidence a traveller decides by', () => {
	const direct = (): Connection => {
		const one = leg({
			departure: '2026-09-15T08:00:00+02:00', arrival: '2026-09-15T12:00:00+02:00',
			from: 'Berlin Hbf', to: 'Frankfurt (Main) Hbf', toExtId: '8000105',
		})
		return {
			departure: one.departure, arrival: one.arrival, durationMs: 4 * 3600_000,
			changes: 0, price: 47.99, legs: [one], stopovers: [], occupancy: null,
			departureRealtime: null, arrivalRealtime: null, disruption: null,
			notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
		}
	}

	const scored: ConnectionScore = {
		reliability: 78, uncovered: [], basis: 'train', observations: 200, parts: [],
		lateness: {
			minutes: 5, observations: 200, basis: 'train',
			window: 'season', from: '2026-01', to: '2026-07',
		},
		arrivalP90Minutes: 22, cancellations: [],
	}

	// The season row behind the strip: 60% punctual, p90 20, median 5, 0%
	// cancelled, 200 stops - the same encoding the score tests decode by hand.
	const raw: RawDelayTable = {
		von: '2026-01', bis: '2026-07',
		quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
		lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
			'ausfall', 'beobachtungen'],
		zuege: { '8000105': { ICE519: '1o.k.5.1o.0.5k' } },
		basis: {},
	}

	const renderDirect = (over: {
		expanded?: boolean
		score?: ConnectionScore | null
		delays?: RawDelayTable | null
		connection?: Partial<Connection>
		note?: string
	} = {}) => render(
		<ul>
			<ConnectionRow
				connection={{ ...direct(), ...over.connection }}
				expanded={over.expanded ?? false}
				firstClass={false}
				note={over.note}
				delays={over.delays === undefined ? null : over.delays && createDelayTable(over.delays)}
				score={over.score === undefined ? scored : over.score}
				onToggle={vi.fn()}
			/>
		</ul>,
	)

	it('keeps the row to clock, duration, price and one Kennzahl line', () => {
		renderDirect()
		expect(document.querySelector('.connection-clock')?.textContent).toBe('08:00–12:00')
		expect(screen.getByText('4 h 00')).toBeTruthy()
		expect(screen.getByText('47,99 €')).toBeTruthy()
		const facts = screen.getByRole('group', { name: 'Verbindungswerte' })
		expect(facts.textContent).toMatch(/78\s*% zuverlässig/)
		expect(facts.textContent).toContain('Auslastung unbekannt')
		// The arrival evidence lives one tap down, in the details.
		expect(screen.queryByText(/meist/)).toBeNull()
		expect(screen.queryByText(/Plane lieber mit/)).toBeNull()
		expect(screen.queryByText('Reisezeit')).toBeNull()
	})

	it('shows one plain past-arrival sentence before opening the details', () => {
		renderDirect({ delays: raw, note: '2,39 \u20ac mehr, daf\u00fcr 64 Punkte zuverl\u00e4ssiger.' })
		const pair = screen.getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' })
		expect(pair.classList.contains('arrival-compact-summary')).toBe(true)
		// 6 of 10 punctual with a 5 min median: neither punctual nor late enough for a clock.
		expect(pair.textContent).toBe('Kam oft zu sp\u00e4t an')
		expect(document.querySelector('.arrival-clocks')).toBeNull()
		expect(screen.queryByRole('group', { name: /Messwerte zur Ankunft/ })).toBeNull()
		// Comparison notes sit above the footer bar so Details and Wählen anchor the card bottom.
		const note = document.querySelector('.connection-note') as HTMLElement
		const footBar = document.querySelector('.connection-foot-bar') as HTMLElement
		expect(note).toBeTruthy()
		expect(footBar).toBeTruthy()
		expect(note.compareDocumentPosition(footBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		const detailsButton = within(footBar).getByRole('button', { name: 'Details anzeigen' })
		expect(detailsButton.textContent).toContain('Details')
	})

	it('reads the recent window on the compact line when recent performance disagrees', () => {
		renderDirect({
			delays: {
				...raw,
				aktuell: {
					tage: 30, bis: '2026-08-01', minBeobachtungen: 10,
					felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
					zuege: { '8000105': { ICE519: 'c.14.u' } },
					basis: {},
				},
			},
		})
		const pair = screen.getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' })
		expect(pair.textContent).toBe('Kam meist erst 12:12 an')
	})

	it('names the measured stop when the journey continues beyond its coverage', () => {
		const connection = direct()
		const tail = leg({ line: 'S 1', product: 'SBAHN', category: 'S', number: '1',
			from: 'Frankfurt (Main) Hbf', to: 'Unbekannter Zielhalt', toExtId: '9999999',
			departure: '2026-09-15T12:15:00+02:00', arrival: '2026-09-15T12:45:00+02:00' })
		renderDirect({ delays: raw, connection: { legs: [...connection.legs, tail], changes: 1, arrival: tail.arrival } })
		const pair = screen.getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' })
		expect(pair.textContent).toBe('ICE 519 kam in Frankfurt (Main) Hbf oft zu sp\u00e4t an')
		expect(screen.queryByRole('group', { name: 'Historische Ankunft in Unbekannter Zielhalt' })).toBeNull()
	})

	it('turns the measured median into the clock time the train usually arrives', () => {
		renderDirect({ expanded: true, delays: raw })
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		expect(within(evidence).getByText('12:20')).toBeTruthy()
		expect(within(evidence).getByText('12:05')).toBeTruthy()
	})

	it('gives two clocks, with three plain figures one disclosure down', () => {
		renderDirect({ expanded: true, delays: raw })
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		// 2026-12 design: when it usually arrived and the time to plan for,
		// nothing else on the surface - no late share, no percentage.
		const guidance = evidence.querySelector('.arrival-guidance') as HTMLElement
		expect(guidance.textContent).toContain('Kam meist an12:05')
		expect(guidance.textContent).toContain('Plane lieber mit12:20')
		expect(guidance.textContent).not.toMatch(/%|von 10/)
		expect(evidence.textContent).not.toContain('Score')
		expect(evidence.textContent).not.toContain('Typisch')
		// The figures behind it: three rows in the same "X von N" words, and a
		// three-line footer without sample sizes or method prose.
		const method = evidence.querySelector('.arrival-method') as HTMLElement
		expect(method.textContent).toContain('Zuverl\u00e4ssigkeit im Detail')
		const rows = [...method.querySelectorAll('.arrival-facts > div')].map(row => row.textContent)
		expect(rows).toEqual(['P\u00fcnktlich am Ziel6 von 10', 'Zug ausgefallen0 von 100', 'Alles wie geplant78 von 100'])
		const notes = [...method.querySelectorAll('.arrival-method-notes > p')].map(note => note.textContent)
		expect(notes).toEqual([
			'P\u00fcnktlich hei\u00dft: unter 6 min zu sp\u00e4t.',
			'Aus Fahrten von Jan\u2013Jul 2026.',
			'Dein Reisetag kann anders laufen.',
		])
		expect(method.textContent).not.toMatch(/Stichprobe|Ank\u00fcnfte|%/)
		expect(method.textContent).not.toContain('Anschluss')
		// One chevron closes from the head; no second "Schliessen" at the end.
		expect(screen.getByRole('button', { name: 'Details schließen' }).closest('.best-marks')).not.toBeNull()
		expect(screen.queryByRole('button', { name: 'Schließen' })).toBeNull()
	})

	it('marks a notably high cancellation rate once inside its arrival profile', () => {
		renderDirect({
			expanded: true,
			score: { ...scored, cancellations: [{ line: 'ICE 519', percent: 19 }] },
			delays: {
				...raw,
				zuege: { '8000105': { ICE519: '1o.k.5.1o.j.5k' } },
			},
		})
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		expect(evidence.querySelector('.arrival-guidance')?.textContent).toContain('Fällt auffällig oft aus: 19 % der Fahrten.')
		expect(evidence.textContent).toContain('Zug ausgefallen19 von 100')
		expect(screen.queryByText(/fiel im Messzeitraum/)).toBeNull()
	})

	it('keeps the breakdown free of the sentence when no train is notable', () => {
		renderDirect({ expanded: true })
		expect(screen.queryByText(/der Fahrten aus/)).toBeNull()
	})

	it('names whose arrivals they are and the season once, without counts', () => {
		renderDirect({ expanded: true, delays: raw })
		expect(screen.getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' })).toBeTruthy()
		expect(screen.queryByText(/Das lokale Modell verbindet/)).toBeNull()
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		expect(evidence.querySelector('.arrival-clock-summary > .caption')?.textContent).toBe('ICE 519 \u00b7 Frankfurt (Main) Hbf')
		expect(evidence.textContent).toContain('Aus Fahrten von Jan\u2013Jul 2026.')
		expect(evidence.textContent).not.toContain('Aus den letzten')
		expect(within(evidence).getByText('12:20')).toBeTruthy()
		expect(evidence.textContent).not.toMatch(/Ank\u00fcnfte|Historische Werte/)
		expect(evidence.textContent).not.toContain('Weitere Werte')
		expect(evidence.textContent).not.toContain('Datengrundlage')
		expect(evidence.parentElement?.textContent).not.toMatch(/\bHalte\b/)
	})

	it('flags a recent window that disagrees, with its own dates', () => {
		renderDirect({
			expanded: true,
			delays: {
				...raw,
				aktuell: {
					tage: 30, bis: '2026-08-01', minBeobachtungen: 10,
					felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
					zuege: { '8000105': { ICE519: 'c.14.u' } },
					basis: {},
				},
			},
		})
		const evidence = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		// The recent window supplies the usual arrival and the punctual share;
		// the time to plan for stays a season figure. The footer names both.
		const pair = within(evidence).getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' })
		expect(pair.textContent).toContain('Kam meist an12:12')
		expect(pair.textContent).toContain('Plane lieber mit12:20')
		expect(evidence.textContent).toContain('P\u00fcnktlich am Ziel4 von 10')
		expect(evidence.textContent).toContain('Aus den letzten 30 Tagen und Jan\u2013Jul 2026.')
		expect(evidence.textContent).not.toMatch(/12:05/)
	})

	it('omits a recent period that adds no new measurements', () => {
		renderDirect({
			expanded: true,
			delays: {
				...raw,
				aktuell: {
					tage: 30, bis: '2026-08-01', minBeobachtungen: 10,
					felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
					zuege: {},
					basis: {},
				},
			},
		})
		expect(screen.queryByText('Letzte 30 Tage')).toBeNull()
		expect(screen.queryByText(/Keine deutliche Veränderung/)).toBeNull()
	})

	it('omits repeated method notes and traffic dates from each connection', () => {
		renderDirect({
			expanded: true,
			delays: raw,
			connection: { runsOn: '23. Aug. bis 11. Okt. 2026' },
		})
		expect(screen.queryByText(/Verkehrstage:/)).toBeNull()
		expect(screen.queryByText(/Als pünktlich zählt/)).toBeNull()
	})

	it('shows no arrival measurements for a regional feeder, only for the train that matters', () => {
		const finalLeg = direct().legs[0]
		renderDirect({
			expanded: true,
			delays: {
				...raw,
				// The feeder has its own regional record at Fulda, so the gap is
				// a decision, not a missing row.
				nahverkehr: { '8000115': '1o.k.5.1o.0.5k' },
			},
			connection: {
				changes: 1,
				legs: [
					{
						...finalLeg,
						line: 'RE 50', product: 'REGIONAL', category: 'RE', number: '50',
						to: 'Fulda', toExtId: '8000115',
						arrival: '2026-09-15T10:00:00+02:00',
					},
					{
						...finalLeg,
						from: 'Fulda', fromExtId: '8000115',
						departure: '2026-09-15T10:15:00+02:00',
					},
				],
			},
		})
		expect(screen.queryByRole('group', {
			name: 'Messwerte zur Ankunft in Fulda',
		})).toBeNull()
		expect(screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})).toBeTruthy()
	})

	it('measures only the last train with a record; the change carries the first one', () => {
		// Two ICEs, Mindelheim-to-Hamburg style. Until Entwurf 2a (2026-09-17)
		// the first ICE carried its own block too; now its lateness is said
		// where it matters, in the transfer box, and the destination block
		// stands once.
		const finalLeg = direct().legs[0]
		renderDirect({
			expanded: true,
			delays: {
				...raw,
				zuege: {
					'8000105': { ICE91: '1o.k.5.1o.0.5k' },
					'8000115': { ICE519: '1o.k.5.1o.0.5k' },
				},
			},
			connection: {
				changes: 1,
				legs: [
					{
						...finalLeg,
						to: 'Fulda', toExtId: '8000115',
						arrival: '2026-09-15T10:00:00+02:00',
					},
					{
						...finalLeg,
						line: 'ICE 91', number: '91',
						from: 'Fulda', fromExtId: '8000115',
						departure: '2026-09-15T10:15:00+02:00',
					},
				],
			},
		})
		expect(screen.queryByRole('group', { name: 'Messwerte zur Ankunft in Fulda' })).toBeNull()
		const last = screen.getByRole('group', { name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf' })
		expect(last.textContent).toContain('ICE 91')
		expect(last.textContent).toContain('Alles wie geplant78 von 100')
		expect(last.textContent).toContain('Bei erreichtem Anschluss')
	})

	it('puts the journey score on the last train that has a record when the tail is unlisted', () => {
		const finalLeg = direct().legs[0]
		renderDirect({
			expanded: true,
			delays: raw,
			connection: {
				changes: 1,
				legs: [
					finalLeg,
					{
						...finalLeg,
						line: 'S 5', product: 'SBAHN', category: 'S', number: '5',
						from: 'Frankfurt (Main) Hbf', fromExtId: '8000105',
						to: 'Frankfurt Süd', toExtId: '8000999',
						departure: '2026-09-15T12:15:00+02:00',
						arrival: '2026-09-15T12:30:00+02:00',
					},
				],
			},
		})
		expect(screen.queryByRole('group', { name: 'Messwerte zur Ankunft in Frankfurt Süd' })).toBeNull()
		const anchor = screen.getByRole('group', { name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf' })
		expect(anchor.textContent).toContain('Alles wie geplant78 von 100')
	})

	it('puts each transfer chance into its own box in the timeline', () => {
		const finalLeg = direct().legs[0]
		renderDirect({
			expanded: true,
			delays: raw,
			connection: {
				changes: 1,
				legs: [
					{ ...finalLeg, to: 'Fulda', arrival: '2026-09-15T10:00:00+02:00' },
					{ ...finalLeg, from: 'Fulda', fromPlatform: '7', departure: '2026-09-15T10:15:00+02:00' },
				],
			},
			score: {
				...scored,
				parts: [
					{ label: 'Ankunft in Frankfurt (Main) Hbf', probability: 0.6, observations: 200, basis: 'train', minutes: null },
					{ label: 'Umstieg in Fulda, 15 min', probability: 0.72, observations: 80, basis: 'category', minutes: 15 },
				],
			},
		})
		const transfer = screen.getByText(/15 min Umstieg/).closest('.itinerary-transfer') as HTMLElement
		// Entwurf 2a: a tier word, the miss share in tenths, the onward train.
		// 72 % holds is "knapp" (from 55) and 3 of 10 miss it.
		expect(transfer.textContent).toBe('Anschluss knapp15 min Umstieg · 3 von 10 Fahrten verpassen ihnweiter 10:15 ab Gleis 7')
		expect(transfer.textContent).not.toContain('Anschlusschance')
		// Without a list to read the fallback from, the box makes no promise.
		expect(transfer.textContent).not.toContain('Verpasst:')
		const arrival = screen.getByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})
		expect(arrival.textContent).not.toMatch(/Anschlusschance|Wert aus/)
		expect(screen.queryByRole('region', { name: 'Anschlusschancen' })).toBeNull()
		// Collapsed, the row carries the journey figure and nothing per change.
		cleanup()
		renderDirect({ score: { ...scored, parts: [
			{ label: 'Umstieg in Fulda, 11 min', probability: 0.72, observations: 80, basis: 'train', minutes: 11 },
		] } })
		expect(screen.getByRole('group', { name: 'Verbindungswerte' }).textContent).toMatch(/78\s*% zuverlässig/)
		expect(screen.queryByText(/Anschlusschance/)).toBeNull()
	})

	it('names the next train the list offers when the change is missed', () => {
		const finalLeg = direct().legs[0]
		render(
			<ul>
				<ConnectionRow
					connection={{
						...direct(),
						changes: 1,
						legs: [
							{ ...finalLeg, to: 'Fulda', arrival: '2026-09-15T10:00:00+02:00' },
							{ ...finalLeg, from: 'Fulda', departure: '2026-09-15T10:15:00+02:00' },
						],
					}}
					expanded
					firstClass={false}
					delays={null}
					score={null}
					onwardAfterMiss={(station, afterDeparture) => station === 'Fulda' && afterDeparture === '2026-09-15T10:15:00+02:00'
						? { departure: '2026-09-15T10:45:00+02:00', arrival: '2026-09-15T12:40:00+02:00' }
						: null}
					onToggle={vi.fn()}
				/>
			</ul>,
		)
		const transfer = screen.getByText(/15 min Umstieg/).closest('.itinerary-transfer') as HTMLElement
		// The cost of missing it, against the journey's planned 12:00 arrival.
		expect(transfer.textContent).toContain('Verpasst: 10:45 weiter, 40 min später da')
	})

	it('names partial and missing measurements without symbols or duplicate wording', () => {
		renderDirect({
			score: {
				...scored,
				uncovered: ['Umstieg in Fulda'],
			},
		})
		const metrics = screen.getByRole('group', { name: 'Verbindungswerte' })
		expect(metrics.textContent).toContain('teilweise bewertet')
		expect(metrics.textContent).not.toContain('*')

		renderDirect({ score: null })
		const groups = screen.getAllByRole('group', { name: 'Verbindungswerte' })
		expect(groups[1].textContent).toMatch(/Zuverlässigkeit nicht bewertbar/)
		expect(groups[1].textContent).not.toMatch(/\d+\s*%/)
	})

	it('draws no arrival measurements for a leg without a record', () => {
		renderDirect({ expanded: true })
		// A string role name already matches the whole accessible name.
		expect(screen.queryByRole('group', {
			name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf',
		})).toBeNull()
	})

	it('lets DB\u2019s live arrival replace every historical clock on a delayed day', () => {
		const late = { actual: '2026-09-15T12:25:00+02:00', delayMinutes: 25 }
		const delayed = (): Partial<Connection> => ({
			arrivalRealtime: late,
			legs: [{ ...direct().legs[0], arrivalRealtime: late }],
		})
		renderDirect({ delays: raw, connection: delayed() })
		const today = screen.getByRole('group', { name: 'Heutige Ankunft in Frankfurt (Main) Hbf' })
		expect(today.textContent).toBe('Heute laut DB erst 12:25')
		expect(screen.queryByRole('group', { name: /^Historische Ankunft/ })).toBeNull()
		cleanup()

		renderDirect({ expanded: true, delays: raw, connection: delayed() })
		const evidence = screen.getByRole('group', { name: 'Messwerte zur Ankunft in Frankfurt (Main) Hbf' })
		expect(within(evidence).getByRole('group', { name: 'Heutige Ankunft in Frankfurt (Main) Hbf' }).textContent).toBe('Heute laut DB12:25')
		// The usual 12:05 would lie before DB's time today; the figures stay closed below.
		expect(evidence.textContent).not.toMatch(/12:05|12:20|Kam meist/)
		expect(evidence.querySelector('details.arrival-method')?.hasAttribute('open')).toBe(false)
		cleanup()

		// Under five minutes late, the past arrivals still speak.
		renderDirect({ delays: raw, connection: { arrivalRealtime: { ...late, delayMinutes: 4 } } })
		expect(screen.getByRole('group', { name: 'Historische Ankunft in Frankfurt (Main) Hbf' }).textContent).toBe('Kam oft zu sp\u00e4t an')
	})

	it('never calls a change safe that DB\u2019s live times have already shrunk', () => {
		const finalLeg = direct().legs[0]
		renderDirect({
			expanded: true,
			connection: {
				changes: 1,
				legs: [
					{ ...finalLeg, to: 'Fulda', arrival: '2026-09-15T10:00:00+02:00',
						arrivalRealtime: { actual: '2026-09-15T10:25:00+02:00', delayMinutes: 25 } },
					{ ...finalLeg, from: 'Fulda', departure: '2026-09-15T10:11:00+02:00' },
				],
			},
			score: {
				...scored,
				parts: [{ label: 'Umstieg in Fulda, 11 min', probability: 0.95, observations: 80, basis: 'train', minutes: 11 }],
			},
		})
		const transfer = document.querySelector('.itinerary-transfer') as HTMLElement
		expect(transfer.textContent).toContain('Anschluss laut DB nicht erreichbar')
		expect(transfer.textContent).toContain('Geplant 11 min Umstieg')
		expect(transfer.textContent).not.toMatch(/Anschluss sicher|verpass/)
		cleanup()

		renderDirect({
			expanded: true,
			connection: {
				changes: 1,
				legs: [
					{ ...finalLeg, to: 'Fulda', arrival: '2026-09-15T10:00:00+02:00',
						arrivalRealtime: { actual: '2026-09-15T10:07:00+02:00', delayMinutes: 7 } },
					{ ...finalLeg, from: 'Fulda', departure: '2026-09-15T10:11:00+02:00' },
				],
			},
		})
		expect(document.querySelector('.itinerary-transfer strong')?.textContent).toBe('Heute laut DB nur 4 min Umstieg \u2013 knapp')
	})
})

describe('arrival windows past the hour', () => {
	// The details do the time arithmetic for the traveller: neither +68 nor
	// +95 minutes has to be converted into a likely destination clock in their
	// head. Encoded as the season row behind the cards: median 68, p90 95.
	const raw: RawDelayTable = {
		von: '2026-01', bis: '2026-07',
		quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
		lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
			'ausfall', 'beobachtungen'],
		zuege: { '8000261': { ICE519: '1o.2n.1w.1o.0.5k' } },
		basis: {},
	}

	it('turns median and p90 into a usual and a rounded planning clock', () => {
		const late = transferViaWalk()
		late.legs[late.legs.length - 1].toExtId = '8000261'
		render(
			<ul>
				<ConnectionRow
					connection={late}
					expanded
					firstClass={false}
					delays={createDelayTable(raw)}
					score={null}
					onToggle={vi.fn()}
				/>
			</ul>,
		)
		const evidence = screen.getByRole('group', { name: 'Messwerte zur Ankunft in München Hbf' })
		// p90 20:04 reads as the planning time 20:05.
		expect(within(evidence).getByText('20:05')).toBeTruthy()
		expect(within(evidence).getByText('19:37')).toBeTruthy()
	})
})

describe('the occupancy fact on a rescue row', () => {
	it('states an unknown occupancy in the search list, where the gap is the answer', () => {
		renderRow(transferViaWalk())
		expect(screen.getByText('unbekannt')).toBeTruthy()
	})

	it('drops the seat fact when the caller has no occupancy to show', () => {
		render(
			<ul>
				<ConnectionRow
					connection={transferViaWalk()}
					expanded={false}
					firstClass={false}
					delays={null}
					score={null}
					reliabilityPercent={91}
					hideUnknownLoad
					onToggle={vi.fn()}
				/>
			</ul>,
		)
		expect(screen.queryByText('unbekannt')).toBeNull()
		expect(screen.getByText(/91\s*%\s*zuverl/)).toBeTruthy()
	})
})

// mydealz request, 2026-09-08: personal DB vouchers lower what the traveller
// pays, so the anchor says that price and the note keeps DB's list price.
describe('a personal DB voucher on the row', () => {
	const renderWithVouchers = (connection: Connection): void => {
		render(
			<VouchersContext.Provider value={[{ amount: 10, minimum: 29.99 }]}>
				<ul>
					<ConnectionRow
						connection={connection}
						expanded={false}
						firstClass={false}
						delays={null}
						score={null}
						onToggle={vi.fn()}
					/>
				</ul>
			</VouchersContext.Provider>,
		)
	}

	it('shows the post-voucher price and names the list price', () => {
		renderWithVouchers({ ...transferViaWalk(), price: 47.99 })
		expect(screen.getByText('37,99 €')).toBeTruthy()
		expect(screen.getByText('mit Gutschein statt 47,99 €')).toBeTruthy()
		cleanup()
	})

	it('leaves a fare below the minimum and a partial fare alone', () => {
		renderWithVouchers({ ...transferViaWalk(), price: 21.74 })
		expect(screen.getByText('21,74 €')).toBeTruthy()
		expect(screen.queryByText(/mit Gutschein/)).toBeNull()
		cleanup()
		renderWithVouchers({ ...transferViaWalk(), price: 47.99, hasPartialPrice: true })
		expect(screen.getByText('47,99 €')).toBeTruthy()
		expect(screen.queryByText(/mit Gutschein/)).toBeNull()
		cleanup()
	})
})

describe('onboard, reservation and stop-restriction badges', () => {
	it('renders mandatory reservation, Wi-Fi, Komfort Check-in, boarding-only stop and presale notice', () => {
		const connection: Connection = {
			...transferViaWalk(),
			changes: 0,
			reservationOutsidePresale: true,
			legs: [leg({
				line: 'ICE 1005',
				from: 'Berlin S\u00fcdkreuz',
				to: 'M\u00fcnchen Hbf',
				departure: '2027-01-14T08:42:00+01:00',
				arrival: '2027-01-14T12:40:00+01:00',
				amenities: ['Bordrestaurant', 'Komfort Check-in', 'WLAN'],
				reservationRequired: true,
				fromStopNote: 'H\u00e4lt nur zum Einsteigen',
			})],
		}
		renderRow(connection)
		expect(screen.getAllByText('Reservierungspflicht').length).toBeGreaterThanOrEqual(2)
		expect(screen.getByText('Komfort Check-in')).toBeTruthy()
		expect(screen.getByText('WLAN')).toBeTruthy()
		expect(screen.getByText('H\u00e4lt nur zum Einsteigen')).toBeTruthy()
		expect(screen.getByText(/au\u00dferhalb des Vorverkaufszeitraums/)).toBeTruthy()
		cleanup()
	})
})
