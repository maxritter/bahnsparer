import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WatchList, type WatchFocus } from '../../src/components/WatchList.js'
import { filterChips } from '../../src/components/WatchCardLabels.js'
import type { OperatorProvider } from '../../src/lib/operators.js'
import { todayInBerlin } from '../../src/lib/calendar.js'
import {
	defaultFareOptions, emptyWatchState, noFilters, type DayObservation, type Watch, type WatchConfig,
} from '../../src/lib/types.js'

const station = (name: string) => ({ id: `A=1@O=${name}@`, extId: '1', name })

const watch = (over: Partial<WatchConfig> = {}): WatchConfig => ({
	id: 'w1',
	origin: station('München Hbf'),
	destination: station('Berlin Hbf'),
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: 30,
	days: 28,
	createdAt: 0,
	...over,
})

const NOW = Date.parse('2026-08-18T10:00:00+02:00')
const point = (at: number, price: number, connection = true): DayObservation => ({
	at,
	price,
	connection: connection
		? {
			departure: '2026-08-20T08:29:00+02:00',
			arrival: '2026-08-20T12:03:00+02:00',
			durationMs: 12_840_000,
			changes: 0,
			lines: ['ICE 1005'],
			occupancy: 2,
			disruption: null,
		}
		: null,
})

/**
 * Mirrors how App.tsx owns the watches: the list is controlled, so a committed
 * threshold comes back down as a prop. A static harness would let the field
 * "revert" on blur and hide the very regression these tests guard.
 */
const Harness = ({ initial, onThresholdChange, focus, today, native = false, onClone = vi.fn() }: {
	initial: Watch
	onThresholdChange: (id: string, threshold: number | null) => void
	focus?: WatchFocus | null
	/**
	 * The day the card counts from, for a test whose expectation depends on it.
	 *
	 * A recurring rule covers a different NUMBER of days depending on which
	 * weekday it is read on - a Mon/Thu rule two weeks out is four days from a
	 * Tuesday and five from a Monday, because the window includes both ends. Left
	 * on the real clock, those tests passed six days a week and failed on the
	 * seventh.
	 */
	today?: string
	native?: boolean
	onClone?: (id: string) => void
}) => {
	const [watches, setWatches] = useState<Watch[]>([initial])
	return (
		<WatchList
			watches={watches}
			busy={false}
			native={native}
			today={today ?? todayInBerlin()}
			now={NOW}
			ownsDeutschlandTicket={false}
			focus={focus ?? null}
			runReport={null}
			onRemove={vi.fn()}
			onClone={onClone}
			onPatch={(id, part) => {
				if (part.threshold !== undefined) onThresholdChange(id, part.threshold)
				setWatches(current => current.map(w => (w.id === id ? { ...w, ...part } : w)))
			}}
			onCheckNow={vi.fn()}
			onBackgroundTest={vi.fn()}
			onSearch={vi.fn()}
		/>
	)
}

const renderList = (
	over: Partial<WatchConfig> = {},
	focus: WatchFocus | null = null,
	today?: string,
	extra: { native?: boolean, state?: Partial<Watch>, onClone?: (id: string) => void } = {},
) => {
	const onThresholdChange = vi.fn()
	render(
		<Harness
			initial={{ ...watch(over), ...emptyWatchState(), ...extra.state }}
			onThresholdChange={onThresholdChange}
			focus={focus}
			native={extra.native}
			onClone={extra.onClone}
			{...(today ? { today } : {})}
		/>,
	)
	return { onThresholdChange }
}

const openLimitEditor = async (name: 'Limit setzen' | 'Limit ändern'): Promise<HTMLInputElement> => {
	const user = userEvent.setup()
	await user.click(screen.getByRole('button', { name }))
	return screen.getByLabelText(/Preislimit/) as HTMLInputElement
}

const limitLine = (): string => document.querySelector('.watch-limit-line')?.textContent ?? ''

describe('the empty price-watch list', () => {
	it('offers a direct route back to search', async () => {
		const user = userEvent.setup()
		const onSearch = vi.fn()
		render(
			<WatchList
				watches={[]}
				busy={false}
				native={false}
				today={todayInBerlin()}
				ownsDeutschlandTicket={false}
				focus={null}
				runReport={null}
				onRemove={vi.fn()}
				onPatch={vi.fn()}
				onClone={vi.fn()}
				onCheckNow={vi.fn()}
				onBackgroundTest={vi.fn()}
				onSearch={onSearch}
			/>,
		)

		expect(screen.getByText('Preise automatisch im Blick.')).toBeTruthy()
		expect(screen.getByRole('region', { name: 'Beispiel für einen Preisalarm' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Verbindung suchen' }))
		expect(onSearch).toHaveBeenCalledOnce()
	})
})

describe('deleting a price alert', () => {
	it('keeps deletion among the tools of the open card and asks for confirmation', async () => {
		const user = userEvent.setup()
		const onRemove = vi.fn()
		render(
			<WatchList
				watches={[{ ...watch(), ...emptyWatchState() }]}
				busy={false}
				native={false}
				today={todayInBerlin()}
				ownsDeutschlandTicket={false}
				focus={null}
				runReport={null}
				onRemove={onRemove}
				onPatch={vi.fn()}
				onClone={vi.fn()}
				onCheckNow={vi.fn()}
				onBackgroundTest={vi.fn()}
				onSearch={vi.fn()}
			/>,
		)

		const active = document.querySelector('details.watch-row.is-active') as HTMLDetailsElement
		expect(active.open).toBe(false)
		await user.click(within(active).getByText('München Hbf → Berlin Hbf'))

		const trigger = within(active).getByRole('button', { name: 'München Hbf → Berlin Hbf löschen' })
		expect(trigger.closest('.watch-head-tools')).toBeTruthy()
		expect(trigger.textContent).toContain('Löschen')
		expect(screen.getAllByRole('button', { name: /löschen$/ })).toHaveLength(1)
		await user.click(trigger)
		expect(onRemove).not.toHaveBeenCalled()
		expect(screen.getByRole('heading', { name: 'Preisalarm löschen?' })).toBeTruthy()
		expect(screen.getByText(/München Hbf.*Berlin Hbf.*Preisverlauf.*dauerhaft/)).toBeTruthy()

		await user.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
		expect(onRemove).toHaveBeenCalledOnce()
		expect(onRemove).toHaveBeenCalledWith('w1')
	})
})

describe('WatchList price limit', () => {
	it('shows the saved limit as a quiet line instead of a permanent form', () => {
		renderList()
		expect(limitLine()).toContain('Dein Limit')
		expect(limitLine()).toMatch(/30,00\s€/)
		expect(screen.queryByLabelText(/Preislimit/)).toBeNull()
		expect(screen.queryByText(/Meldet, sobald/)).toBeNull()
	})

	it('reports an edited limit', async () => {
		const user = userEvent.setup()
		const { onThresholdChange } = renderList()
		const field = await openLimitEditor('Limit ändern')
		expect(field.parentElement?.textContent).toContain('€')
		expect(field.parentElement?.textContent).not.toContain('\\u20ac')
		await user.clear(field)
		await user.type(field, '45')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))
		expect(onThresholdChange).toHaveBeenLastCalledWith('w1', 45)
	})

	it('shows the new limit after saving', async () => {
		const user = userEvent.setup()
		renderList()
		const field = await openLimitEditor('Limit ändern')
		await user.clear(field)
		await user.type(field, '45')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))
		expect(screen.queryByLabelText(/Preislimit/)).toBeNull()
		expect(limitLine()).toMatch(/45,00\s€/)
	})

	it('removes the limit when the field is emptied', async () => {
		const user = userEvent.setup()
		const { onThresholdChange } = renderList()
		const field = await openLimitEditor('Limit ändern')
		await user.clear(field)
		await user.click(screen.getByRole('button', { name: 'Speichern' }))
		expect(onThresholdChange).toHaveBeenLastCalledWith('w1', null)
		expect(screen.getByText('Jeder neue Tiefstpreis')).toBeTruthy()
	})

	it('shows no limit for a watch that never had one', () => {
		renderList({ threshold: null })
		expect(screen.getByText('Jeder neue Tiefstpreis')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Limit setzen' })).toBeTruthy()
	})

	/**
	 * The limit IS the answer to "when should I hear from you", so typing one
	 * changes what the card promises. Two checkboxes used to ask the same
	 * question a second time, in terms of the detection algorithm.
	 */
	it('changes what it promises when a limit is typed', async () => {
		const user = userEvent.setup()
		renderList({ threshold: null })
		expect(screen.getByText('Jeder neue Tiefstpreis')).toBeTruthy()
		expect(screen.getByText(/Meldung bei neuem Tiefstpreis/)).toBeTruthy()
		const field = await openLimitEditor('Limit setzen')
		await user.type(field, '40')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))
		expect(limitLine()).toMatch(/40,00\s€/)
		expect(screen.queryByText('Jeder neue Tiefstpreis')).toBeNull()
		expect(screen.getByText(/Meldung unter deinem Limit/)).toBeTruthy()
	})
})

describe('WatchList hierarchy', () => {
	it('keeps the repeated card promise short instead of restating the schedule', () => {
		renderList({ dates: ['2026-08-20'] }, null, '2026-08-18', { native: true })
		expect(screen.getByText(/Meldung unter deinem Limit/)).toBeTruthy()
		expect(screen.queryByText(/15 Minuten/)).toBeNull()
	})

	it('promises no background checks where there are none', () => {
		renderList({ dates: ['2026-08-20'] }, null, '2026-08-18', { native: false })
		expect(screen.queryByText(/15 Minuten/)).toBeNull()
		expect(screen.getAllByText(/Hintergrund-Checks.*gibt es auf Android und iOS/).length).toBeGreaterThan(0)
	})

	it('keeps active alerts as rows and groups paused or ended alerts into a compact disclosure', async () => {
		const user = userEvent.setup()
		const onClone = vi.fn()
		const onPatch = vi.fn()
		render(
			<WatchList
				watches={[
					{ ...watch({ id: 'active', dates: ['2026-08-20'] }), ...emptyWatchState() },
					{ ...watch({ id: 'paused', dates: ['2026-08-21'], paused: true }), ...emptyWatchState() },
					{ ...watch({ id: 'ended', dates: ['2026-08-01'] }), ...emptyWatchState() },
				]}
				busy={false}
				native={false}
				today="2026-08-18"
				ownsDeutschlandTicket={false}
				focus={null}
				runReport={null}
				onRemove={vi.fn()}
				onPatch={onPatch}
				onClone={onClone}
				onCheckNow={vi.fn()}
				onBackgroundTest={vi.fn()}
				onSearch={vi.fn()}
			/>,
		)

		// The strip counts, the archive collapses.
		expect(screen.getByText('Aktive Alarme')).toBeTruthy()
		expect(screen.getByText('1', { selector: '.stat-value' })).toBeTruthy()
		const inactive = screen.getByText('Pausiert und beendet').closest('details') as HTMLDetailsElement
		expect(inactive.open).toBe(false)
		expect(within(inactive).getByText('2 Preisalarme')).toBeTruthy()
		expect(document.querySelectorAll('.watch-row.is-active')).toHaveLength(1)
		expect(document.querySelectorAll('.watch-row')).toHaveLength(3)

		// Each inactive row is one line with exactly one action (P7).
		await user.click(within(inactive).getByText('Pausiert und beendet'))
		const rows = inactive.querySelectorAll<HTMLDetailsElement>('.watch-row')
		expect(within(rows[0]).getByText(/Fr, 21\. Aug\. · pausiert/)).toBeTruthy()
		expect(within(rows[1]).getByText(/abgelaufen · letzter Termin Sa, 1\. Aug\./)).toBeTruthy()
		expect(within(inactive).getByText(/Duplizieren übernimmt sie für neue Termine/)).toBeTruthy()

		const summaryOf = (row: HTMLElement) => row.querySelector(':scope > summary') as HTMLElement
		await user.click(within(summaryOf(rows[1])).getByRole('button', { name: 'Duplizieren' }))
		expect(onClone).toHaveBeenCalledWith('ended')
		expect(rows[1].open).toBe(false)

		await user.click(within(summaryOf(rows[0])).getByRole('button', { name: 'Weiter' }))
		expect(onPatch).toHaveBeenCalledWith('paused', { paused: false })

		// Delete stays reachable: the row opens to the full card.
		await user.click(rows[0].querySelector(':scope > summary') as HTMLElement)
		const deleteTrigger = within(rows[0]).getByRole('button', { name: /löschen$/ })
		expect(deleteTrigger.closest('.watch-head-tools')).toBeTruthy()
		expect(within(rows[0]).getByText('Pausiert')).toBeTruthy()
		expect(within(rows[0]).getByText(/Wird erst nach dem Fortsetzen/)).toBeTruthy()
	})

	it('says when the list was last checked, once for all alerts', () => {
		renderList({ dates: ['2026-08-20'] }, null, '2026-08-18', {
			state: { lastCheckedAt: NOW - 12 * 60_000 },
		})
		expect(screen.getByText(/Vor 12 min geprüft/)).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Jetzt prüfen' })).toBeTruthy()
	})
})

describe('what the open card says about the limit', () => {
	it('names the distance between the cheapest fare and the limit', () => {
		renderList({ dates: ['2026-08-20'], threshold: 16.99 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [point(NOW - 86400_000, 17.99)] } },
		})
		expect(screen.getByText(/Noch 1,00\s€ \u00fcber deinem Limit/)).toBeTruthy()
	})

	it('says when the cheapest fare already sits under the limit', () => {
		renderList({ dates: ['2026-08-20'], threshold: 30 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [point(NOW - 86400_000, 17.99)] } },
		})
		expect(screen.getByText(/12,01\s€ unter deinem Limit/)).toBeTruthy()
	})
})

describe('what a collapsed row says', () => {
	it('carries the price, the days, the limit and what the price did', () => {
		renderList({ dates: ['2026-08-20', '2026-08-21', '2026-08-22'] }, null, '2026-08-18', {
			state: {
				observations: {
					'2026-08-20': [point(NOW - 3 * 86400_000, 21.99), point(NOW - 86400_000, 17.99)],
				},
			},
		})
		const summary = document.querySelector('details.watch-row > summary') as HTMLElement
		expect(within(summary).getByText(/^17,99\s€$/)).toBeTruthy()
		expect(within(summary).getByText(/20\.–22\. Aug\. ·/)).toBeTruthy()
		// The fare is under the limit: a calm green cue, separate from the delta.
		const cue = within(summary).getByText(/^Limit 30,00\s€ erreicht$/)
		expect(cue.classList.contains('is-reached')).toBe(true)
		expect(within(summary).getByText('▼ 4,00 €')).toBeTruthy()
		expect(within(summary).queryByText('Aktiv')).toBeNull()
	})

	it('names the provider, its currency and the rate behind a foreign fare', () => {
		renderList({ dates: ['2026-10-02'] }, null, '2026-08-18', {
			state: {
				observations: {
					'2026-10-02': [{
						...point(NOW - 3600_000, 20.9),
						provider: {
							id: 'pkp', name: 'PKP',
							originalPrice: { amount: 89, currency: 'PLN' },
							approximation: { source: 'ECB', observedOn: '2026-08-17', unitsPerEuro: 4.26 },
						},
					}],
				},
			},
		})
		const summary = document.querySelector('details.watch-row > summary') as HTMLElement
		expect(within(summary).getByText(/^≈ 20,90\s€$/)).toBeTruthy()
		expect(within(summary).getByText(/Fr, 2\. Okt\. · PKP · 89 PLN/)).toBeTruthy()
		// The converted fare is compared with the limit like any other, and the limit stays beside the provider.
		expect(within(summary).getByText(/^Limit 30,00\s€ erreicht$/)).toBeTruthy()
		expect(within(summary).getByText('EZB-Kurs von gestern')).toBeTruthy()
	})
})

describe('the limit line of a collapsed row', () => {
	it('stays plain while the fare is above the limit and cues once it is reached', () => {
		renderList({ dates: ['2026-08-20'], threshold: 16.99 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [point(NOW - 86400_000, 17.99)] } },
		})
		const summary = document.querySelector('details.watch-row > summary') as HTMLElement
		expect(within(summary).getByText(/Limit 16,99\s€$/)).toBeTruthy()
		expect(summary.querySelector('.watch-row-limit')).toBeNull()
	})

	it('counts a fare exactly at the limit as reached', () => {
		renderList({ dates: ['2026-08-20'], threshold: 17.99 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [point(NOW - 86400_000, 17.99)] } },
		})
		expect(document.querySelector('details.watch-row > summary .watch-row-limit')).not.toBeNull()
	})
})

describe('what a watch says it covers', () => {
	it('names the travel day of a dated watch', () => {
		renderList({ days: 1, dates: ['2026-09-04'] })
		expect(screen.getAllByText(/Fr, 4\. Sep\./).length).toBeGreaterThan(0)
	})

	it('names a contiguous range as one span', () => {
		renderList({ days: 7, dates: ['2026-09-11', '2026-09-12', '2026-09-13', '2026-09-14'] }, null, '2026-08-18')
		expect(screen.getAllByText(/11\.–14\. Sep\./).length).toBeGreaterThan(0)
	})

	it('falls back to the window length without dates', () => {
		renderList({ days: 28 })
		expect(screen.getAllByText(/Nächste 28 Tage/).length).toBeGreaterThan(0)
	})

	// A dated watch outlives its own trip. Left unsaid, the card just stops
	// updating and reads as a broken background check.
	it('says so once the travel day has passed', async () => {
		const user = userEvent.setup()
		renderList({ days: 1, dates: ['2020-01-01'] })
		expect(screen.getByText(/abgelaufen · letzter Termin Mi, 1\. Jan\./)).toBeTruthy()
		await user.click(document.querySelector('details.watch-row > summary') as HTMLElement)
		expect(screen.getByText('Wird nicht mehr geprüft.')).toBeTruthy()
		// The state chip answers a different question from the coverage line -
		// which days are watched, against whether anything still runs.
		expect(screen.getByText('Abgelaufen')).toBeTruthy()
	})
})

describe('a recurring watch', () => {
	// Read from a Tuesday, the same pinned day the tests above use. The count is
	// not weekday-independent - the window runs from today to the same weekday
	// `weeks` later and includes both ends - so it is pinned rather than asserted
	// "whatever today is".
	it('says which weekdays it covers, and how many days that is', () => {
		renderList({ repeat: { weekdays: [0, 3], weeks: 2 } }, null, '2026-08-18')
		expect(screen.getAllByText(/Jeden Mo, Do · 4 Termine/).length).toBeGreaterThan(0)
	})

	// The rule outranks the dates in the background check, so the card has to
	// report the rule too or it claims to cover a day nobody checks.
	it('reports the rule rather than the dates it was created from', () => {
		renderList({ dates: ['2026-09-04'], repeat: { weekdays: [0], weeks: 1 } }, null, '2026-08-18')
		expect(screen.getAllByText(/Jeden Mo · 1 Termin/).length).toBeGreaterThan(0)
	})

	it('turns a weekday on and off again', async () => {
		const user = userEvent.setup()
		renderList()
		// A watch without a rule shows the weekday chips once the head tool asks;
		// they stay on the card when the last weekday is switched off again.
		await user.click(screen.getByRole('button', { name: 'Wiederholung' }))
		const monday = screen.getByRole('button', { name: 'Mo', hidden: true })
		expect(monday.getAttribute('aria-pressed')).toBe('false')
		await user.click(monday)
		expect(screen.getByRole('button', { name: 'Mo', hidden: true }).getAttribute('aria-pressed')).toBe('true')
		await user.click(screen.getByRole('button', { name: 'Mo', hidden: true }))
		expect(screen.getByRole('button', { name: 'Mo', hidden: true }).getAttribute('aria-pressed')).toBe('false')
		expect(screen.getAllByText(/Nächste 28 Tage/).length).toBeGreaterThan(0)
	})

	// A commuter's weekdays sit on the card itself (P5), with the rule spelled
	// out under them; the promise names the recurring shape.
	it('shows the weekdays on the card and can replace the number of weeks', async () => {
		const user = userEvent.setup()
		renderList({ repeat: { weekdays: [0], weeks: 8 } }, null, '2026-08-18')
		const chips = screen.getByRole('group', { name: 'Wochentage' })
		expect(chips.closest('details.disclosure')).toBeNull()
		expect(screen.getByText(/8 Wochen im Voraus · 8 Termine · verlängert sich automatisch/)).toBeTruthy()
		const field = screen.getByLabelText(/Wochen im Voraus/) as HTMLInputElement

		await user.clear(field)
		await user.type(field, '4')

		expect(field.value).toBe('4')
		expect(screen.getByText(/4 Wochen im Voraus/)).toBeTruthy()
	})
})

/**
 * The card describes what the background run will actually do, and it reads
 * that description off the same function the run does - so it cannot promise a
 * message that never arrives. There are no switches left to get wrong.
 */
describe('what the card promises', () => {
	it('offers no alert switches at all', () => {
		renderList({ days: 1, dates: ['2026-09-04'] })
		expect(screen.queryByLabelText(/Preisrückgang/)).toBeNull()
		expect(screen.queryByLabelText(/wegfällt/)).toBeNull()
	})

	// A named travel day cannot be swapped, so the cheap fare selling out is the
	// most actionable thing that can happen to it.
	it('promises the contingent warning for a fixed travel day', () => {
		renderList({ days: 1, dates: ['2026-09-04'], threshold: null })
		expect(screen.getByText(/Auch ab 20 % Preisanstieg/)).toBeTruthy()
	})

	// A rolling window always has another day, so the same message is noise.
	it('does not promise it for a rolling window', () => {
		renderList({ days: 28, dates: undefined, threshold: null })
		expect(screen.queryByText(/20 % Preisanstieg/)).toBeNull()
		expect(screen.getByText('Jeder neue Tiefstpreis')).toBeTruthy()
	})

	it('states an empty result once instead of repeating zero-result labels', () => {
		renderList()
		expect(screen.getByText('Noch kein Preis erfasst')).toBeTruthy()
		expect(screen.getByText(/Noch nicht geprüft/)).toBeTruthy()
		expect(screen.queryByText('Noch keine Ergebnisse')).toBeNull()
		expect(screen.queryByText(/0 von 28/)).toBeNull()
		expect(screen.queryByText(/beginnt der Preisverlauf/)).toBeNull()
	})
})

describe('the filters a watch carries', () => {
	// The background check honours the filters the watch was created with, so a
	// morning-only watch really does stay quiet all afternoon. Unsaid, that
	// silence reads as a broken background check.
	it('names the window rather than letting the watch look unconstrained', () => {
		renderList({ filters: { ...noFilters(), departureAfterMinutes: 6 * 60, arrivalBeforeMinutes: 9 * 60 } })
		expect(screen.getByText('ab 06:00 Uhr')).toBeTruthy()
		expect(screen.getByText('an bis 09:00 Uhr')).toBeTruthy()
	})

	/**
	 * Every filter, not the five that happened to be listed. A watch narrowed to
	 * "hoechstens 30 min Wartezeit" or "nur Nachtzug" was silently stricter than
	 * its own card claimed, which is the same failure one level quieter.
	 */
	it('names the filters that used to be missing from the card', () => {
		renderList({ filters: {
			...noFilters(),
			maxTransferWaitMinutes: 30,
			maxExtraDurationMinutes: 60,
			minPunctualPercent: 70,
			maxOccupancy: 2,
			overnight: 'only',
		} })
		expect(screen.getByText('max. 30 min Wartezeit')).toBeTruthy()
		expect(screen.getByText('Umweg bis 1 h')).toBeTruthy()
		expect(screen.getByText('ab 70 % pünktlich')).toBeTruthy()
		// The word, not the raw level out of a scale the card never shows.
		expect(screen.getByText('höchstens mittel Auslastung')).toBeTruthy()
		expect(screen.getByText('nur Nachtzug')).toBeTruthy()
	})

	/**
	 * Punctuality is stripped by `watchableFilters` when a watch is saved,
	 * because the runner does not carry the punctuality table - so an imported
	 * watch that still holds one alerts on trains the day view hides. Listing it
	 * among the others would be a claim the background run does not honour.
	 */
	it('keeps the punctuality filter out of the group it says the run applies', () => {
		renderList({ filters: { ...noFilters(), minPunctualPercent: 70, excludeBus: true } })
		const applied = screen.getByLabelText('Filter dieses Preisalarms')
		expect(applied.textContent).toContain('ohne Bus')
		expect(applied.textContent).not.toContain('pünktlich')
		expect(screen.getByLabelText('Filter, die im Hintergrund nicht gelten').textContent)
			.toContain('pünktlich')
	})

	it('names a switched-off provider by its registry name', () => {
		expect(filterChips({ ...noFilters(), hiddenOperators: ['flixtrain', 'gone'] }, [{ id: 'flixtrain', name: 'FlixTrain' }, { id: 'sncf', name: 'SNCF' }] as OperatorProvider[]))
			.toEqual(['ohne FlixTrain'])
	})

	it('says nothing when the watch covers the whole day', () => {
		renderList()
		expect(screen.queryByText(/Uhr/)).toBeNull()
	})
})

describe('watch card hierarchy', () => {
	it('keeps a compact decision row and opens to the full card on demand', async () => {
		const user = userEvent.setup()
		renderList()

		const active = document.querySelector('details.watch-row.is-active') as HTMLDetailsElement
		expect(active.open).toBe(false)
		const summary = active.querySelector(':scope > summary') as HTMLElement
		expect(within(summary).getByText(/München Hbf.*Berlin Hbf/)).toBeTruthy()
		expect(within(summary).getByText('Noch kein Preis')).toBeTruthy()
		expect(within(summary).queryByText('Aktiv')).toBeNull()

		await user.click(summary)
		expect(active.open).toBe(true)
		expect(within(active).getByText('Aktiv')).toBeTruthy()
		expect(limitLine()).toMatch(/30,00\s€/)
		expect(screen.getByRole('button', { name: 'Limit ändern' })).toBeTruthy()
		// The manage actions are one row of named icon tools under the head
		// (2026-09 audit); the card keeps a single disclosure, the price list.
		const tools = within(active).getByRole('group', { name: 'Preisalarm verwalten' })
		for (const name of ['Pausieren', 'Duplizieren', 'Name ändern', 'Filter bearbeiten', 'Wiederholung']) {
			expect(within(tools).getByRole('button', { name })).toBeTruthy()
		}
		expect(within(active).queryByText('Verwalten')).toBeNull()
		expect(within(active).queryByText('Messpunkte')).toBeNull()
		for (const summary of active.querySelectorAll('details.disclosure > summary')) {
			expect(summary.textContent).toMatch(/^Alle Preise/)
		}
	})

	it('opens the weekday rule and the name from the head tools', async () => {
		const user = userEvent.setup()
		renderList()
		const tools = screen.getByRole('group', { name: 'Preisalarm verwalten' })
		const repeat = within(tools).getByRole('button', { name: 'Wiederholung' })
		expect(repeat.getAttribute('aria-expanded')).toBe('false')
		expect(screen.queryByRole('group', { name: 'Wochentage' })).toBeNull()

		await user.click(repeat)
		expect(repeat.getAttribute('aria-expanded')).toBe('true')
		expect(screen.getByRole('group', { name: 'Wochentage' })).toBeTruthy()

		await user.click(within(tools).getByRole('button', { name: 'Name ändern' }))
		expect(screen.getByRole('textbox', { name: 'Name dieses Preisalarms' })).toBeTruthy()
	})

	it('opens a cloned watch directly on its filters', async () => {
		renderList({}, { watchId: 'w1', isoDay: '', nonce: 1 })

		const dialog = await screen.findByRole('dialog', { name: 'Filter' })
		expect(within(dialog).getByText('Du bearbeitest eine Kopie; das Original bleibt unverändert.')).toBeTruthy()
		expect(within(dialog).getByRole('button', { name: 'Übernehmen' })).toBeTruthy()
	})

	it('explains that editing filters in place starts a new price history and blocks reversed time windows', async () => {
		const user = userEvent.setup()
		renderList()
		await user.click(screen.getByRole('button', { name: 'Filter bearbeiten' }))

		const dialog = screen.getByRole('dialog', { name: 'Filter' })
		expect(within(dialog).getByText(
			'Eine Filteränderung startet den Preisverlauf neu.',
		)).toBeTruthy()
		expect(within(dialog).queryByText(/Das Original bleibt/)).toBeNull()

		// A price alarm cannot check these in the background, so the sheet does not offer them.
		expect(within(dialog).queryByText(/Zuverlässigkeit mind|Pünktlichkeit je Zug/)).toBeNull()

		fireEvent.change(within(dialog).getByLabelText('Abfahrt frühestens'), { target: { value: '18:00' } })
		fireEvent.change(within(dialog).getByLabelText('Abfahrt spätestens'), { target: { value: '10:00' } })
		expect((within(dialog).getByRole('button', { name: 'Übernehmen' }) as HTMLButtonElement).disabled).toBe(true)

		fireEvent.change(within(dialog).getByLabelText('Abfahrt frühestens'), { target: { value: '09:00' } })
		expect((within(dialog).getByRole('button', { name: 'Übernehmen' }) as HTMLButtonElement).disabled).toBe(false)
	})
})

/**
 * The tap on a notification lands on the card, on the day it named (P4): the
 * found line, the price it replaced, one hand-off to the shop.
 */
describe('a tapped alert', () => {
	it('lands on the day with the found line and one booking action', async () => {
		renderList({ dates: ['2026-08-20'], threshold: 16.99 }, { watchId: 'w1', isoDay: '2026-08-20', nonce: 1 }, '2026-08-18', {
			state: {
				observations: {
					'2026-08-20': [point(NOW - 3 * 86400_000, 17.99), point(NOW - 3600_000, 15.99)],
				},
			},
		})

		await waitFor(() => expect((document.querySelector('details.watch-row') as HTMLDetailsElement).open).toBe(true))
		expect(screen.getByText(/Neuer Tiefstpreis:/).textContent).toMatch(/1,00\s€ unter deinem Limit\./)
		expect(screen.getByText(/Do, 20\. Aug\. · günstigste Fahrt/)).toBeTruthy()
		expect(screen.getByText('vorher 17,99 €')).toBeTruthy()
		expect(screen.getAllByRole('link', { name: /Bei bahn\.de öffnen/ })).toHaveLength(1)
		expect(screen.getByText(/Der Preis ist unverbindlich/)).toBeTruthy()
	})

	it('compares rounded cents consistently for FX fares at cent boundaries', () => {
		const fxObservation = (price: number): DayObservation => ({
			...point(NOW - 3600_000, price),
			provider: {
				id: 'cd',
				name: '\u010cD',
				originalPrice: { amount: 520, currency: 'CZK' },
				approximation: { source: 'ECB', observedOn: '2026-08-18', unitsPerEuro: 24.878 },
			},
		})
		renderList({ dates: ['2026-08-20'], threshold: 20.9 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [fxObservation(20.9018)] } },
		})
		expect(screen.getByText(/Limit 20,90\s€ erreicht/)).toBeTruthy()
		expect(screen.getByText('Genau dein Limit')).toBeTruthy()
		expect(screen.queryByText(/0,00\s€/)).toBeNull()
		cleanup()

		renderList({ dates: ['2026-08-20'], threshold: 20.9 }, null, '2026-08-18', {
			state: { observations: { '2026-08-20': [fxObservation(20.906)] } },
		})
		expect(screen.queryByText(/Limit 20,90\s€ erreicht/)).toBeNull()
		expect(screen.getByText(/Noch 0,01\s€ \u00fcber deinem Limit/)).toBeTruthy()
	})
})
