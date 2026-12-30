import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { JourneyList } from '../../src/components/JourneyList.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { defaultFareOptions, emptyWatchState, noFilters, type Watch } from '../../src/lib/types.js'

const { openShareSheet, shareClaimFacts } = vi.hoisted(() => ({
	openShareSheet: vi.fn(async () => 'shared'),
	shareClaimFacts: vi.fn(() => ({
		title: 'Fahrgastrechte', text: 'Reisedaten', url: 'https://www.bahn.de/buchung/reiseuebersicht/vergangene',
	})),
}))

vi.mock('../../src/lib/share.js', () => ({
	DB_CLAIM_HELP_URL: 'https://www.bahn.de/service/informationen-buchung/fahrgastrechte',
	DB_PAST_JOURNEYS_URL: 'https://www.bahn.de/buchung/reiseuebersicht/vergangene',
	openShareSheet,
	shareClaimFacts,
	shareButtonLabel: (outcome: string | null, idle: string, copied: string) =>
		outcome === 'copied' ? copied : outcome === 'unavailable' ? 'Teilen nicht m\u00f6glich' : idle,
}))

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 691',
	category: 'ICE',
	number: '691',
	from: 'Berlin Hbf',
	to: 'München Hbf',
	fromExtId: '8098160',
	toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'j1', createdAt: 0, legs: [leg()], farePaidEur: null, lastCheckedAt: null, ...over,
})

const at = (iso: string): number => Date.parse(iso)

const show = (journeys: TrackedJourney[], now: number) => {
	render(
		<JourneyList journeys={journeys} now={now} onFare={vi.fn()} onRemove={vi.fn()} />,
	)
	return document.body.textContent ?? ''
}

describe('a live journey opened from a notification', () => {
	it.each([
		['upcoming', '2026-08-12T07:00:00+02:00', null],
		['running', '2026-08-12T10:00:00+02:00', null],
		['unrecorded arrival', '2026-08-13T10:00:00+02:00', null],
		['captured arrival', '2026-08-13T10:00:00+02:00', '2026-08-12T12:00:00+02:00'],
		['archived', '2026-09-20T10:00:00+02:00', '2026-08-12T12:00:00+02:00'],
	])('renders at its own row when %s', (_status, now, actualArrival) => {
		const target = journey({ legs: [leg({ actualArrival })] })
		const other = journey({ id: 'other', legs: [leg({ actualArrival })] })
		render(<JourneyList
			journeys={[other, target]} now={at(now!)} onFare={vi.fn()} onRemove={vi.fn()}
			liveJourneyId={target.id} liveView={<div role="region" aria-label="Target live journey" />}
		/>)
		expect(screen.getAllByRole('region', { name: 'Target live journey' })).toHaveLength(1)
		expect(document.querySelector('.journey-live')?.closest('details')?.open ?? true).toBe(true)
		expect(document.querySelectorAll('.journey-list > li:not(.journey-live)')).toHaveLength(1)
	})
})

const matchingWatch = (): Watch => ({
	...emptyWatchState(),
	id: 'w1',
	origin: { id: 'berlin', extId: '8098160', name: 'Berlin Hbf' },
	destination: { id: 'munich', extId: '8000261', name: 'München Hbf' },
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: null,
	days: 1,
	dates: ['2026-08-12'],
	createdAt: 0,
	observations: {
		'2026-08-12': [{ at: 1_000, price: 79.99, connection: null }],
	},
})

/** Anything that would read as "your train was on time" or as money owed. */
const claimish = /Entschädigung|zustehen|Dir stehen|Fahrgastrechte bei der DB/

describe('a journey the app never observed', () => {
	// The defect this whole feature is built around. DB serves realtime for the
	// current day only, so an arrival missed on the day can never be recovered -
	// and rendering that as "0 min" would tell a traveller their train was
	// punctual when nobody looked.
	const unobserved = () => journey({
		legs: [leg({ departure: '2026-08-10T08:00:00+02:00', arrival: '2026-08-10T12:00:00+02:00' })],
	})
	const later = at('2026-08-13T09:00:00+02:00')

	it('says it was not recorded', () => {
		expect(show([unobserved()], later)).toMatch(/nicht erfasst/)
	})

	it('never shows a delay figure for it', () => {
		expect(show([unobserved()], later)).not.toMatch(/\d+\s*min zu spät/)
	})

	it('never claims it arrived punctually', () => {
		expect(show([unobserved()], later)).not.toMatch(/Pünktlich angekommen/)
	})

	it('offers no compensation for it, even with a fare typed in', () => {
		// A fare present but no observed arrival must still buy nothing: the delay
		// is unknown, not zero.
		const withFare = { ...unobserved(), farePaidEur: 89.9 }
		expect(show([withFare], later)).not.toMatch(claimish)
	})

	it('names the unknown arrival of a historical DB-account import honestly', () => {
		const imported = {
			...unobserved(),
			source: { kind: 'db-account' as const, externalRef: 'trip-1', fingerprint: 'trip-1' },
		}
		const shown = show([imported], later)
		expect(shown).toMatch(/Aus DB-Konto übernommen/)
		expect(shown.match(/Aus DB-Konto übernommen/g)).toHaveLength(1)
		expect(shown).toMatch(/Für diese Fahrt liegt keine tatsächliche Ankunft vor/)
		expect(shown).not.toMatch(/Bahnsparer konnte die tatsächliche Ankunft nicht erfassen/)
	})
})

describe('a journey that was measured', () => {
	const measured = (actual: string) => journey({ legs: [leg({ actualArrival: actual })] })
	const after = at('2026-08-12T14:00:00+02:00')

	it('reports the delay it actually had, in hours once it passes one', () => {
		// "73 min" made the reader convert; a tester asked for hours and minutes
		// (2026-08-20). Sub-hour delays keep their plain minutes below.
		expect(show([measured('2026-08-12T13:13:00+02:00')], after)).toMatch(/\+1 h 13 min/)
	})

	it('says punctual when the train really was', () => {
		show([measured('2026-08-12T12:00:00+02:00')], after)
		expect(document.querySelector('.journey-outcome')?.textContent).toBe('pünktlich')
	})

	it('offers no claim under the statutory hour', () => {
		// 49 minutes is late but earns nothing - the threshold is the law's, not
		// ours, and showing a claim here would promise money that never arrives.
		const shown = show([{ ...measured('2026-08-12T12:49:00+02:00'), farePaidEur: 89.9 }], after)
		expect(shown).toMatch(/\+49 min/)
		expect(shown).not.toMatch(claimish)
	})

	it('reports a cancelled train as an outcome, not as a gap', () => {
		expect(show([journey({ legs: [leg({ cancelled: true })] })], after)).toMatch(/Ausgefallen/)
	})

	it('accepts the paid fare even when no compensation claim exists', async () => {
		const onFare = vi.fn()
		const user = userEvent.setup()
		render(
			<JourneyList journeys={[measured('2026-08-12T12:00:00+02:00')]} now={after}
				onFare={onFare} onRemove={vi.fn()} />,
		)

		await user.click(screen.getByRole('button', { name: /Fahrpreis erg.nzen/ }))
		const input = screen.getByLabelText(/Fahrpreis f.r diese Fahrt/)
		await user.type(input, '49.99')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))

		expect(onFare).toHaveBeenLastCalledWith('j1', 49.99)
		expect(screen.queryByRole('heading', { name: /Entsch.digung/ })).toBeNull()
	})

	it('keeps an invalid manual fare local to the editor and explains the correction', async () => {
		const onFare = vi.fn()
		const user = userEvent.setup()
		render(
			<JourneyList journeys={[journey()]} now={at('2026-08-12T07:00:00+02:00')}
				onFare={onFare} onRemove={vi.fn()} />,
		)

		await user.click(screen.getByRole('button', { name: /Fahrpreis erg.nzen/ }))
		await user.type(screen.getByLabelText(/Fahrpreis f.r diese Fahrt/), '12abc')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))

		expect(screen.getByRole('alert').textContent).toMatch(/gr..er als 0 Euro/)
		expect(onFare).not.toHaveBeenCalled()
	})
})

describe('the personal journey balance', () => {
	it('shows a measured saving only against a matching price observed before tracking', () => {
		const booked = journey({
			createdAt: 2_000,
			farePaidEur: 39.99,
			options: defaultFareOptions(),
			legs: [leg({ actualArrival: '2026-08-12T12:00:00+02:00' })],
		})
		render(
			<JourneyList journeys={[booked]} watches={[matchingWatch()]}
				now={at('2026-08-12T13:00:00+02:00')} onFare={vi.fn()} onRemove={vi.fn()} />,
		)

		expect(screen.getByText(/40,00.*gemessene Ersparnis/)).toBeTruthy()
		expect(screen.getByText(/79,99.*Preisbeobachtung/)).toBeTruthy()
	})

	it('claims no saving at all when a paid fare has no comparable observation', () => {
		render(
			<JourneyList journeys={[journey({ farePaidEur: 39.99 })]} watches={[]}
				now={at('2026-08-12T10:00:00+02:00')} onFare={vi.fn()} onRemove={vi.fn()} />,
		)

		// The saving line appears only when one was measured (23a, 2026-09-18):
		// no zero, and no sentence about the absence either.
		expect(screen.queryByText(/Ersparnis/)).toBeNull()
		expect(screen.queryByText(/Keine passende Preisbeobachtung/)).toBeNull()
	})
})

describe('the claim', () => {
	const late = (fare: number | null) => journey({
		farePaidEur: fare,
		legs: [leg({ actualArrival: '2026-08-12T14:43:00+02:00' })],
	})
	const after = at('2026-08-12T15:00:00+02:00')

	it('states the possible rate without promising that DB will approve it', () => {
		// 163 minutes is past the 120-minute threshold, so 50 %.
		const shown = show([late(null)], after)
		expect(screen.getByRole('heading', { name: 'Mögliche Entschädigung' })).toBeTruthy()
		expect(shown).toMatch(/50\s*% des Fahrpreises/)
		// The delay stands beside the actual arrival (F7): "14:43 · +2 h 43 min".
		expect(shown).toMatch(/14:43 · \+2 h 43 min/)
	})

	it('names the fare the rate applies to once it is known', () => {
		expect(show([late(89.9)], after)).toMatch(/50\s*% von 89,90\s*€ bei 163 min Verspätung/)
	})

	it('folds the actual delay and the single-ticket caveat into one line, without a what-if', () => {
		// 75 minutes late: between the 60- and 120-minute thresholds.
		const midway = journey({
			farePaidEur: 89.9,
			legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })],
		})
		const shown = show([midway], after)
		expect(shown).toMatch(/25\s*% von 89,90\s*€ bei 75 min Verspätung · unverbindliche Schätzung für eine Einzelfahrkarte, die DB entscheidet\./)
		expect(shown).not.toMatch(/wären es 50\s*%/)
		expect(shown).not.toMatch(/Gilt für Einzelfahrkarten/)
	})

	it('keeps the 4 euro minimum note and the unknown-fare wording', () => {
		const tiny = journey({ farePaidEur: 10, legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })] })
		expect(show([tiny], after)).toMatch(/Beträge unter 4\s*€ werden nicht ausgezahlt\./)
	})

	it('offers a compact fare editor when no trustworthy price is available', () => {
		show([late(null)], after)
		expect(screen.getByRole('button', { name: /Fahrpreis ergänzen/ })).toBeTruthy()
		expect(screen.queryByLabelText(/Fahrpreis für diese Fahrt/)).toBeNull()
	})

	it('computes the payout once the fare is known', () => {
		expect(show([late(89.9)], after)).toMatch(/44,95\s*€/)
	})

	/** The value beside a fact label in the "Reisedaten für den Antrag" list. */
	const fact = (label: string): string | null | undefined => {
		const rows = document.querySelectorAll('.claim-facts dt')
		return [...rows].find(one => one.textContent === label)?.nextElementSibling?.textContent
	}

	it('lays out every other fact DB asks for, as a list rather than prose', () => {
		const shown = show([late(89.9)], after)
		expect(shown).toMatch(/Berlin Hbf/)
		expect(screen.getByText(/Erfasste Fakten für den Antrag/)).toBeTruthy()
		expect(fact('Gebuchte Züge')).toBe('ICE 691')
		expect(fact('Planmäßige Ankunft')).toBe('12:00 Uhr')
		expect(fact('Tatsächliche Ankunft')).toBe('14:43 Uhr')
		// Hours and minutes past the hour, matching the claim head and the shared
	// text - the fact list is exactly what shareClaimFacts sends.
	expect(fact('Verspätung')).toBe('2 h 43 min')
		expect(fact('Fahrpreis')).toBe('89,90 €')
	})

	it('says so in the facts when no fare is entered yet', () => {
		show([late(null)], after)
		expect(fact('Fahrpreis')).toBe('nicht eingetragen')
	})

	it('keeps the share action on the card beside the facts it shares', () => {
		show([late(89.9)], after)
		const claim = document.querySelector('.claim')
		expect(claim).not.toBeNull()
		expect(claim?.textContent).toContain('Fakten teilen')
		expect(claim?.querySelector('.claim-details')).not.toBeNull()
	})

	it('names every train of a chain in the claim facts, not only the last', () => {
		const chained = journey({
			farePaidEur: 89.9,
			legs: [
				leg({ line: 'ICE 923', to: 'Hannover Hbf', arrival: '2026-08-12T10:00:00+02:00' }),
				leg({ line: 'ICE 645', from: 'Hannover Hbf',
					departure: '2026-08-12T10:15:00+02:00',
					actualArrival: '2026-08-12T14:43:00+02:00' }),
			],
		})
		show([chained], after)
		expect(fact('Gebuchte Züge')).toBe('ICE 923 → ICE 645')
		// Both legs are the booked ones, so no "Tatsächlich gefahren" row appears.
		expect(screen.queryByText('Tatsächlich gefahren')).toBeNull()
	})

	it('separates the booked chain from the one actually ridden after a rescue', () => {
		const rescued = journey({
			farePaidEur: 89.9,
			bookedLegs: [leg({ line: 'ICE 691', actualArrival: null })],
			legs: [leg({ line: 'ICE 787', actualArrival: '2026-08-12T14:43:00+02:00' })],
		})
		show([rescued], after)
		expect(fact('Gebuchte Züge')).toBe('ICE 691')
		expect(fact('Tatsächlich gefahren')).toBe('ICE 787')
	})

	it('opens the past-journeys page in one tap from the card', () => {
		// The DelayBahn comparison (docs/ideas/2026-08-20-fahrgastrechte-handoff.md):
		// from a standing claim to DB's own flow without an interstitial dialog.
		show([late(89.9)], after)
		const direct = screen.getByRole('link', { name: 'Zum DB-Antrag' })
		expect(direct.getAttribute('href')).toBe('https://www.bahn.de/buchung/reiseuebersicht/vergangene')
		expect(direct.getAttribute('target')).toBe('_blank')
	})

	it('guides the official handoff instead of filing anything itself', async () => {
		const user = userEvent.setup()
		show([late(89.9)], after)
		await user.click(screen.getByRole('button', { name: 'Antragsschritte anzeigen' }))

		expect(screen.getByRole('heading', { name: 'Entsch\u00e4digung bei der DB beantragen' })).toBeTruthy()
		expect(screen.getAllByText(/Vergangene Reisen/)).toHaveLength(2)
		expect(screen.getByText(/Entsch\u00e4digung beantragen/)).toBeTruthy()
		const link = screen.getByRole('link', { name: 'Vergangene Reisen \u00f6ffnen' })
		expect(link.getAttribute('href')).toBe('https://www.bahn.de/buchung/reiseuebersicht/vergangene')
		expect(document.body.textContent).toMatch(/Die DB pr\u00fcft den Anspruch/)
	})

	it('keeps the official handoff available when the fare is unknown or under the payout floor', () => {
		show([late(null), { ...late(5), id: 'j2' }], after)
		expect(screen.getAllByRole('link', { name: 'Zum DB-Antrag' })).toHaveLength(2)
	})

	it('shares the prepared claim facts through the platform sheet', async () => {
		const user = userEvent.setup()
		const found = late(89.9)
		show([found], after)
		await user.click(screen.getByRole('button', { name: 'Fakten teilen' }))

		expect(shareClaimFacts).toHaveBeenCalledWith(found)
		expect(openShareSheet).toHaveBeenCalledOnce()
	})

	it('says so when the amount falls under the payout floor', () => {
		// Statutory Bagatellgrenze: under 4 EUR nothing is paid, and saying "0,00"
		// without the reason would read as "you are owed nothing".
		expect(show([late(5)], after)).toMatch(/Beträge unter 4\s*€ werden nicht ausgezahlt/)
	})

	it('keeps a possible compensation separate until the traveller records what was received', async () => {
		const onCompensation = vi.fn()
		const user = userEvent.setup()
		render(
			<JourneyList journeys={[late(89.9)]} now={after}
				onFare={vi.fn()} onCompensation={onCompensation} onRemove={vi.fn()} />,
		)

		expect(screen.queryByRole('region', { name: 'Deine Reisebilanz' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Erstattung eintragen' }))
		await user.type(screen.getByLabelText('Tatsächlich erhaltene Erstattung'), '44,95')
		await user.click(screen.getByRole('button', { name: 'Erstattung speichern' }))

		expect(onCompensation).toHaveBeenCalledWith('j1', 44.95)
	})

	it('allows a DB-confirmed claim to record payment even when no arrival was captured', () => {
		const imported = journey({
			legs: [leg({ cancelled: true })],
			booking: { claim: { possible: true, filedCount: 0 } },
		})
		render(
			<JourneyList journeys={[imported]} now={after}
				onFare={vi.fn()} onCompensation={vi.fn()} onRemove={vi.fn()} />,
		)

		expect(screen.getByRole('button', { name: 'Erstattung eintragen' })).toBeTruthy()
	})

	it('shows the effective journey price only after a received reimbursement was recorded', () => {
		const paid = late(89.9)
		render(
			<JourneyList journeys={[{
				...paid, compensationReceivedEur: 44.95, compensationUpdatedAt: 100,
			}]} now={after} onFare={vi.fn()} onCompensation={vi.fn()} onRemove={vi.fn()} />,
		)

		const balance = screen.getByRole('region', { name: 'Deine Reisebilanz' })
		expect(balance.textContent).toMatch(/Ticket.*89,90\s*€/)
		expect(balance.textContent).toMatch(/Erhaltene Erstattung.*−44,95\s*€/)
		expect(balance.textContent).toMatch(/Effektiver Reisepreis.*44,95\s*€/)
	})

	it('lets the traveller remove an incorrectly recorded reimbursement', async () => {
		const onCompensation = vi.fn()
		const user = userEvent.setup()
		render(
			<JourneyList journeys={[{
				...late(89.9), compensationReceivedEur: 44.95, compensationUpdatedAt: 100,
			}]} now={after} onFare={vi.fn()} onCompensation={onCompensation} onRemove={vi.fn()} />,
		)

		await user.click(screen.getByRole('button', { name: 'Erstattung ändern' }))
		await user.click(screen.getByRole('button', { name: 'Erstattung entfernen' }))
		expect(onCompensation).toHaveBeenCalledWith('j1', null)
	})
})

describe('an existing Flex ticket', () => {
	it('offers a new train choice only before the journey starts', async () => {
		const onChooseTicketConnection = vi.fn()
		const flex = journey({
			existingTicket: { kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true },
			booking: { offerName: 'Flexpreis', travelClass: 'second' },
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		const user = userEvent.setup()
		render(
			<JourneyList journeys={[flex]} now={at('2026-08-10T09:00:00+02:00')}
				onFare={vi.fn()} onRemove={vi.fn()} onChooseTicketConnection={onChooseTicketConnection} />,
		)

		expect(screen.getByText('Flex-Ticket')).toBeTruthy()
		expect(screen.getByText(/BahnBonus.*nicht verrechnet/)).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Passenden Zug wählen' }))
		expect(onChooseTicketConnection).toHaveBeenCalledWith(flex)
	})
})

describe('the list itself', () => {
	it('explains the first journey and offers a direct route to search', async () => {
		const user = userEvent.setup()
		const onSearch = vi.fn()
		render(
			<JourneyList journeys={[]} now={0} onFare={vi.fn()} onRemove={vi.fn()} onSearch={onSearch} />,
		)
		expect(screen.getByText('Begleitet bis zur Ankunft.')).toBeTruthy()
		expect(screen.getByRole('heading', { name: 'Deine sp\u00e4tere Bilanz' })).toBeTruthy()
		expect(screen.getByText('F\u00fcllt sich mit deiner ersten Fahrt.')).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Verbindung suchen' }))
		expect(onSearch).toHaveBeenCalledOnce()
	})

	it('puts the most recent journey first, because that is the one with a claim', () => {
		const older = journey({ id: 'old', legs: [leg({ from: 'Hamburg Hbf',
			departure: '2026-08-01T08:00:00+02:00', arrival: '2026-08-01T12:00:00+02:00' })] })
		const newer = journey({ id: 'new', legs: [leg({ from: 'Frankfurt Hbf' })] })
		const shown = show([older, newer], at('2026-08-13T09:00:00+02:00'))
		expect(shown.indexOf('Frankfurt Hbf')).toBeLessThan(shown.indexOf('Hamburg Hbf'))
	})

	it('keeps ended journeys collapsed until their details are requested', () => {
		const finished = journey({ legs: [leg({ actualArrival: '2026-08-12T12:10:00+02:00' })] })
		render(<JourneyList journeys={[finished]} now={at('2026-08-13T09:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		const row = document.querySelector('.journey-row')
		expect(row).toBeTruthy()
		expect((row as HTMLDetailsElement).open).toBe(false)
	})

	it('moves journeys older than 30 days into a collapsed archive', () => {
		const old = journey({
			legs: [leg({
				departure: '2026-06-01T08:00:00+02:00',
				arrival: '2026-06-01T12:00:00+02:00',
				actualArrival: '2026-06-01T12:10:00+02:00',
			})],
		})
		render(<JourneyList journeys={[old]} now={at('2026-08-13T09:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		const archive = screen.getByText('Archiv').closest('details')
		expect(archive).toBeTruthy()
		expect((archive as HTMLDetailsElement).open).toBe(false)
		expect(screen.getByText(/1 Fahrt/)).toBeTruthy()
	})

	it('shows an automatic search fare as a fact and keeps editing one tap away', () => {
		render(<JourneyList journeys={[journey({ farePaidEur: 49.99, fareSource: 'search' })]}
			now={at('2026-08-12T07:00:00+02:00')} onFare={vi.fn()} onRemove={vi.fn()} />)

		expect(screen.getAllByText(/49,99/)).not.toHaveLength(0)
		expect(screen.getByText(/aus der Suche übernommen/)).toBeTruthy()
		expect(screen.getByRole('button', { name: 'ändern' })).toBeTruthy()
		expect(screen.queryByLabelText(/Fahrpreis für diese Fahrt/)).toBeNull()
	})

	it('shows useful DB booking facts without exposing account identifiers', () => {
		const imported = journey({
			bookedAt: at('2026-07-01T09:30:00+02:00'),
			booking: {
				offerName: 'Sparpreis',
				travelClass: 'second',
				travellerCount: 2,
				seatReservation: true,
			},
			source: { kind: 'db-account', externalRef: 'secret-order', fingerprint: 'fp' },
		})
		const shown = show([imported], at('2026-08-13T09:00:00+02:00'))

		expect(shown).toMatch(/Sparpreis/)
		expect(shown).toMatch(/2\. Klasse/)
		expect(shown).toMatch(/2 Reisende/)
		expect(shown).toMatch(/Sitzplatzreservierung in der DB-Buchung vorhanden/)
		expect(shown).not.toContain('secret-order')
	})

	it('summarizes expected occupancy per train and the known reservation state', async () => {
		const user = userEvent.setup()
		const imported = journey({
			legs: [leg({ occupancy: { first: 1, second: 3 } })],
			booking: { travelClass: 'second', seatReservation: true },
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		render(<JourneyList journeys={[imported]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		const overview = screen.getByRole('region', { name: 'Auslastung und Reservierung' })
		expect(within(overview).getByText('ICE 691')).toBeTruthy()
		expect(overview.textContent).toMatch(/2\. Klasse.*hohe Auslastung erwartet/)
		expect(overview.textContent).toMatch(/Sitzplatzreservierung in der DB-Buchung vorhanden/)
	})

	it('keeps missing occupancy and reservation information explicitly unknown', async () => {
		const user = userEvent.setup()
		render(<JourneyList journeys={[journey()]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		const overview = screen.getByRole('region', { name: 'Auslastung und Reservierung' })
		expect(overview.textContent).toMatch(/Auslastung nicht bekannt/)
		expect(overview.textContent).toMatch(/Reservierung nicht bekannt/)
	})

	it('lists the remaining DB booking facts as rows under Details', async () => {
		const user = userEvent.setup()
		const imported = journey({
			legs: [leg({ reservation: { coach: '26', seats: '51' } })],
			booking: {
				offerName: 'Sparpreis',
				orderNumber: 'XW7Q2M',
				validFrom: '2026-08-12T00:00:00+02:00',
				validUntil: '2026-08-13T03:00:00+02:00',
				direction: 'outbound',
				wheelchairSpaces: 1,
			},
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		render(<JourneyList journeys={[imported]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		const booking = screen.getByRole('group', { name: 'Buchungsdetails' })
		expect(booking.textContent).toMatch(/Ticket gültig.*Mi, 12\. Aug\. 00:00 bis Do, 13\. Aug\. 03:00/)
		expect(booking.textContent).toMatch(/Richtung.*Hinfahrt/)
		expect(booking.textContent).toMatch(/Dein Platz.*Wagen 26 · 51/)
		expect(booking.textContent).toMatch(/Rollstuhlplätze.*1/)
		expect(booking.textContent).toMatch(/Auftragsnummer.*XW7Q2M/)
	})

	it('drops the vague reservation line once the exact seat is known', async () => {
		const user = userEvent.setup()
		const imported = journey({
			legs: [leg({ reservation: { coach: '26', seats: '51' } })],
			booking: { seatReservation: true },
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		render(<JourneyList journeys={[imported]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		expect(screen.getByRole('group', { name: 'Buchungsdetails' }).textContent)
			.toMatch(/Wagen 26 · 51/)
		expect(document.body.textContent).not.toMatch(/Sitzplatzreservierung in der DB-Buchung vorhanden/)
	})

	it('drops every booking row the DB did not answer', async () => {
		const user = userEvent.setup()
		const imported = journey({
			booking: { offerName: 'Sparpreis' },
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		render(<JourneyList journeys={[imported]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		expect(screen.queryByRole('group', { name: 'Buchungsdetails' })).toBeNull()
		expect(document.body.textContent).not.toMatch(/Ticket gültig|Rollstuhlplätze|Auftragsnummer/)
	})

	it('re-reads an active connection and shows concrete stop, time, and platform changes', async () => {
		const user = userEvent.setup()
		const onRefresh = vi.fn(async () => undefined)
		const changed = journey({
			connectionCheck: {
				checkedAt: at('2026-08-11T18:00:00+02:00'),
				resolvedLegs: 1,
				totalLegs: 1,
				changes: [
					{ kind: 'stop-cancelled', legIndex: 0, station: 'M\u00fcnchen Hbf' },
					{ kind: 'departure-time', legIndex: 0, station: 'Berlin Hbf',
						previous: '2026-08-12T08:00:00+02:00', current: '2026-08-12T08:15:00+02:00' },
					{ kind: 'departure-platform', legIndex: 0, station: 'Berlin Hbf', previous: '7', current: '8' },
				],
			},
		})
		render(<JourneyList journeys={[changed]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} onRefresh={onRefresh} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		expect(screen.getByText('3 \u00c4nderungen gefunden')).toBeTruthy()
		expect(screen.getByText('Halt M\u00fcnchen Hbf entf\u00e4llt')).toBeTruthy()
		expect(screen.getByText(/Abfahrt in Berlin Hbf: 08:15 statt 08:00/)).toBeTruthy()
		expect(screen.getByText(/Gleis in Berlin Hbf: 8 statt 7/)).toBeTruthy()

		await user.click(screen.getByRole('button', { name: 'Verbindung neu einlesen' }))
		expect(onRefresh).toHaveBeenCalledWith(changed)
	})

	it('keeps the stored journey usable when re-reading fails', async () => {
		const user = userEvent.setup()
		render(<JourneyList journeys={[journey()]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()}
			onRefresh={async () => { throw new Error('offline') }} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		await user.click(screen.getByRole('button', { name: 'Verbindung neu einlesen' }))
		expect((await screen.findByRole('alert')).textContent).toBe(
			'Die Verbindung konnte nicht neu eingelesen werden. Versuche es sp\u00e4ter erneut.',
		)
		expect(screen.getByText('Berlin Hbf \u2192 M\u00fcnchen Hbf')).toBeTruthy()
	})

	it('does not call a partial re-read an all-clear', async () => {
		const user = userEvent.setup()
		const partial = journey({
			legs: [leg(), leg({ line: 'ICE 1001', number: '1001' })],
			connectionCheck: { checkedAt: 100, resolvedLegs: 1, totalLegs: 2, changes: [] },
		})
		render(<JourneyList journeys={[partial]} now={at('2026-08-12T07:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} />)

		await user.click(screen.getByRole('button', { name: 'Details' }))
		expect(screen.getByText('Teilweise neu eingelesen')).toBeTruthy()
		expect(screen.queryByText('Keine \u00c4nderungen gefunden')).toBeNull()
		expect(screen.getByText(/1 von 2 Z\u00fcgen.*In den gelesenen Z\u00fcgen/)).toBeTruthy()
	})

	it('asks for confirmation before removing the journey', async () => {
		const onRemove = vi.fn()
		const user = userEvent.setup()
		render(<JourneyList journeys={[journey()]} now={at('2026-08-12T14:00:00+02:00')}
			onFare={vi.fn()} onRemove={onRemove} />)
		await user.click(screen.getByRole('button', { name: 'Details' }))
		await user.click(screen.getByRole('button', { name: 'Fahrt löschen' }))
		expect(onRemove).not.toHaveBeenCalled()
		expect(screen.getByRole('heading', { name: 'Fahrt löschen?' })).toBeTruthy()
		expect(screen.getByText(/Berlin Hbf.*München Hbf.*aufgezeichnete Ankunft.*dauerhaft/)).toBeTruthy()

		await user.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
		expect(onRemove).toHaveBeenCalledOnce()
		expect(onRemove).toHaveBeenCalledWith('j1')
	})

	it('reopens the live companion for a running journey through "Live ansehen"', async () => {
		const onOpenLive = vi.fn()
		const running = journey()
		const user = userEvent.setup()
		render(<JourneyList journeys={[running]} now={at('2026-08-12T10:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={onOpenLive} />)
		expect(screen.getByText('Heute unterwegs')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Begleiten' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Live ansehen' }))
		expect(onOpenLive).toHaveBeenCalledWith(running)
	})

	it('marks the travel day before departure and keeps "Live ansehen" available', () => {
		render(<JourneyList journeys={[journey()]} now={at('2026-08-12T06:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.getByText('Heute')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Live ansehen' })).toBeTruthy()
		expect(screen.queryByText(/Automatisch am Reisetag/)).toBeNull()
	})

	it('shows the last live arrival on a collapsed travel-day card', () => {
		render(<JourneyList journeys={[journey()]} now={at('2026-08-12T10:00:00+02:00')}
			liveArrivals={{ j1: { arrival: '2026-08-12T12:18:00+02:00', delayMin: 15 } }}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.getByText(/Aktuelle DB-Ankunft/).textContent).toMatch(/12:18.*\+15 min/)
	})

	it('promises the automatic companion on a future journey instead of a button', () => {
		render(<JourneyList journeys={[journey()]} now={at('2026-08-10T09:00:00+02:00')} native
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.getByText('Automatisch am Reisetag · Mitteilung ab 5 min Verspätung oder bei Ausfall')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Begleiten' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Live ansehen' })).toBeNull()
		expect(screen.getByText('Vorgemerkt')).toBeTruthy()
	})

	it('stays honest about mobile-only notifications on desktop', () => {
		render(<JourneyList journeys={[journey()]} now={at('2026-08-10T09:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.getByText('Am Reisetag zeigt Bahnsparer hier Live-Zeiten.')).toBeTruthy()
		expect(screen.queryByText(/Mitteilung/)).toBeNull()
	})

	it('replaces the promise with the real state while notifications are off', async () => {
		const onEnableNotifications = vi.fn(async () => false)
		const user = userEvent.setup()
		render(<JourneyList journeys={[journey()]} now={at('2026-08-10T09:00:00+02:00')} native
			notificationsBlocked onEnableNotifications={onEnableNotifications}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.getByText(/Mitteilungen sind ausgeschaltet.*kann sich bei Verspätung nicht melden/)).toBeTruthy()
		expect(screen.queryByText(/Automatisch am Reisetag/)).toBeNull()

		await user.click(screen.getByRole('button', { name: 'Mitteilungen erlauben' }))
		expect(onEnableNotifications).toHaveBeenCalledOnce()
		expect((await screen.findByText(/Systemeinstellungen/)).textContent)
			.toMatch(/Benachrichtigungen sind in den Systemeinstellungen ausgeschaltet\./)
	})

	it('keeps an upcoming journey compact until its details are requested', async () => {
		const user = userEvent.setup()
		const upcoming = journey()
		const { container } = render(
			<JourneyList journeys={[upcoming]} now={at('2026-08-12T07:00:00+02:00')}
				onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />,
		)
		const details = screen.getByRole('button', { name: 'Details' })

		expect(details.getAttribute('aria-expanded')).toBe('false')
		expect(container.querySelector('.journey-active-details')).toBeNull()
		await user.click(details)
		expect(details.getAttribute('aria-expanded')).toBe('true')
		const body = container.querySelector('.journey-active-details') as HTMLElement
		expect(within(body).getByText(/tatsächliche Ankunft aufzuzeichnen/)).toBeTruthy()
		expect(within(body).getByText('Verbindung und Gleise')).toBeTruthy()
	})

	it('reads the next journey as one line of facts with the fare and its source', () => {
		const shown = show([journey({ farePaidEur: 37.99, fareSource: 'search' })], at('2026-08-12T07:00:00+02:00'))
		expect(shown).toMatch(/Mi, 12\. Aug\. · 08:00–12:00 · ICE 691 · Direkt/)
		expect(shown).toMatch(/37,99\s*€ · aus der Suche übernommen · ändern/)
	})

	it('reads an earlier journey as one row with its outcome at the right edge', () => {
		const imported = journey({
			legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })],
			source: { kind: 'db-account', externalRef: 'order', fingerprint: 'fp' },
		})
		show([imported], at('2026-08-13T09:00:00+02:00'))
		const summary = document.querySelector('.journey-row > summary')
		expect(summary?.textContent).toContain('Mi, 12. Aug. · ICE 691 · aus DB-Konto')
		// The delay says what it measures; without a fare there is no amount to name.
		expect(summary?.querySelector('.journey-outcome')?.textContent).toBe('+1 h 15 minAnkunftEntschädigung möglich')
	})

	it('names the estimated compensation on the row once the fare is known (F2/F7)', () => {
		// 75 minutes late on a 100 EUR ticket: the statutory 25 % the claim card
		// leads with, as an estimate - never a promise, DB decides.
		const paid = journey({ farePaidEur: 100, legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })] })
		// 2,50 EUR is under the 4 EUR payout floor: the chip stays bare.
		const tiny = journey({ id: 'j2', farePaidEur: 10, legs: [leg({ actualArrival: '2026-08-12T13:15:00+02:00' })] })
		show([paid, tiny], at('2026-08-13T09:00:00+02:00'))
		const outcomes = [...document.querySelectorAll('.journey-outcome')].map(node => node.textContent)
		expect(outcomes[0]).toMatch(/^\+1 h 15 minAnkunftEntschädigung möglichca\. 25,00\s€$/)
		expect(outcomes[1]).toBe('+1 h 15 minAnkunftEntschädigung möglich')
	})

	it('places the balance ahead of the next journey (F2)', () => {
		const running = journey()
		const { container } = render(
			<JourneyList
				journeys={[running]}
				now={at('2026-08-12T10:00:00+02:00')}
				overview={<section aria-label="Fahrtenübersicht">Übersicht</section>}
				onFare={vi.fn()}
				onRemove={vi.fn()}
			/>,
		)
		const active = container.querySelector('.journey-section')!
		const overview = screen.getByRole('region', { name: 'Fahrtenübersicht' })

		expect(overview.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(screen.getByText('Heute unterwegs')).toBeTruthy()
	})

	it('lets the inline companion own the active card without duplicate headers or controls', () => {
		const running = journey()
		const { container } = render(
			<JourneyList
				journeys={[running]}
				now={at('2026-08-12T10:00:00+02:00')}
				liveJourneyId={running.id}
				liveView={<section aria-label="Inline Live-Begleitung">Live-Inhalt</section>}
				onFare={vi.fn()}
				onRemove={vi.fn()}
			/>,
		)

		expect(container.querySelector('.journey-live > .journey-summary')).toBeNull()
		expect(container.querySelector('.journey-live > .journey-live-label')).toBeNull()
		expect(screen.queryByRole('button', { name: 'Einklappen' })).toBeNull()
		expect(screen.getByRole('region', { name: 'Inline Live-Begleitung' })).toBeTruthy()
	})

	it('does not offer stale live data after a journey is finished', () => {
		const finished = journey({ legs: [leg({ actualArrival: '2026-08-12T12:10:00+02:00' })] })
		render(<JourneyList journeys={[finished]} now={at('2026-08-12T13:00:00+02:00')}
			onFare={vi.fn()} onRemove={vi.fn()} onOpenLive={vi.fn()} />)
		expect(screen.queryByRole('button', { name: /begleiten/ })).toBeNull()
	})
})

describe('earlier journeys on one route (13a, 2026-09-18)', () => {
	const ride = (id: string, day: string, actualArrival: string | null): TrackedJourney => journey({
		id,
		legs: [leg({
			departure: `2026-08-${day}T08:00:00+02:00`,
			arrival: `2026-08-${day}T12:00:00+02:00`,
			actualArrival,
		})],
	})
	const after = at('2026-08-13T09:00:00+02:00')

	it('folds consecutive punctual journeys into one entry and keeps a delayed one apart', () => {
		render(
			<JourneyList
				journeys={[
					ride('a', '12', '2026-08-12T12:00:00+02:00'),
					ride('b', '11', '2026-08-11T11:58:00+02:00'),
					ride('late', '10', '2026-08-10T12:21:00+02:00'),
				]}
				now={after} onFare={vi.fn()} onRemove={vi.fn()}
			/>,
		)

		expect(document.querySelectorAll('.journey-run')).toHaveLength(1)
		expect(screen.getByText(/2 Fahrten pünktlich/)).toBeTruthy()
		// Both journeys stay reachable inside the bundle; nothing is dropped.
		expect(document.querySelectorAll('.journey-run-rows > li')).toHaveLength(2)
		// The delay is the row that matters, so it never joins a bundle.
		expect(screen.getByText('+21 min')).toBeTruthy()
	})

	it('never folds an unrecorded arrival into a punctual run', () => {
		render(
			<JourneyList
				journeys={[
					ride('a', '12', '2026-08-12T12:00:00+02:00'),
					ride('unknown', '11', null),
					ride('c', '10', '2026-08-10T12:00:00+02:00'),
				]}
				now={after} onFare={vi.fn()} onRemove={vi.fn()}
			/>,
		)

		// A missed capture is missing data, not a punctual journey: it breaks the
		// run, and one punctual journey on either side is not a run.
		expect(document.querySelector('.journey-run')).toBeNull()
		expect(screen.getAllByText('Ankunft nicht erfasst').length).toBeGreaterThan(0)
	})
})
