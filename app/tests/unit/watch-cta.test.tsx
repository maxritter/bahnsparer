import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
	defaultWatchThreshold, NamedDayWatch, NamedDayWatchSwitch, ThresholdWatch,
	type ThresholdRoute, type WatchDay,
} from '../../src/components/WatchCta.js'
import { parsedThreshold } from '../../src/components/WatchCta-model.js'

const stats = (cheapest: number, cheapestDay: string) => ({
	cheapest,
	dearest: cheapest + 40,
	median: cheapest + 15,
	priced: 14,
	cheapestDay,
	cheapestWeekday: 2,
})

const ROUND_TRIP: ThresholdRoute[] = [
	{
		leg: 'outbound',
		from: 'M\u00fcnchen Hbf',
		to: 'Hamburg Hbf',
		stats: stats(39.99, '2026-08-26'),
		window: { from: '2026-08-24', to: '2026-08-30' },
		dated: true,
	},
	{
		leg: 'inbound',
		from: 'Hamburg Hbf',
		to: 'M\u00fcnchen Hbf',
		stats: stats(63.99, '2026-09-01'),
		window: { from: '2026-08-31', to: '2026-09-06' },
		dated: true,
	},
]

const openSheet = async (): Promise<void> => {
	await userEvent.click(screen.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ }))
}

describe('price-watch handoff from the calendar', () => {
	it('starts each direction one euro below its own current low', async () => {
		render(<ThresholdWatch routes={ROUND_TRIP} native onWatch={vi.fn()} />)
		await openSheet()

		expect((screen.getByLabelText('Preislimit f\u00fcr Hinfahrt in Euro') as HTMLInputElement).value)
			.toBe('38.99')
		expect((screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro') as HTMLInputElement).value)
			.toBe('62.99')
		expect(screen.getByText('1,00 \u20ac unter dem aktuellen Tiefstpreis (39,99 \u20ac)')).toBeTruthy()
		expect(screen.queryByRole('button', { name: /beide Richtungen/i })).toBeNull()
	})

	it('adds only the direction whose row was used, with its edited limit', async () => {
		const onWatch = vi.fn(async () => undefined)
		render(<ThresholdWatch routes={ROUND_TRIP} native onWatch={onWatch} />)
		await openSheet()

		const inbound = screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro')
		await userEvent.clear(inbound)
		await userEvent.type(inbound, '60.50')
		await userEvent.click(screen.getByRole('button', { name: 'R\u00fcckfahrt beobachten' }))

		expect(onWatch).toHaveBeenCalledOnce()
		expect(onWatch).toHaveBeenCalledWith('inbound', 60.5)
		expect((screen.getByRole('button', { name: 'R\u00fcckfahrt wird beobachtet' }) as HTMLButtonElement).disabled)
			.toBe(true)
		expect((screen.getByRole('button', { name: 'Hinfahrt beobachten' }) as HTMLButtonElement).disabled)
			.toBe(false)
	})

	it('offers one Beobachten for a one-way search and closes on success', async () => {
		const onWatch = vi.fn(async () => undefined)
		render(<ThresholdWatch routes={[ROUND_TRIP[0]]} native onWatch={onWatch} />)
		await openSheet()
		expect(screen.getByText(/M\u00fcnchen Hbf \u2192 Hamburg Hbf \u00b7 24\.\u201330\. Aug\. \u00b7 mit deinen Optionen/))
			.toBeTruthy()

		await userEvent.click(screen.getByRole('button', { name: 'Beobachten' }))
		expect(onWatch).toHaveBeenCalledWith('outbound', 38.99)
		expect(screen.queryByRole('button', { name: 'Beobachten' })).toBeNull()
		expect(screen.getByRole('button', { name: 'Preis wird beobachtet' })).toBeTruthy()
	})

	it('uses the limit label once per route and keeps the platform note short', async () => {
		const { unmount } = render(<ThresholdWatch routes={ROUND_TRIP} native onWatch={vi.fn()} />)
		await openSheet()
		expect(screen.getAllByText('Melden, wenn der Preis unter')).toHaveLength(2)
		expect(screen.queryByText(/Preisanstieg/)).toBeNull()
		expect(screen.getByText(/Automatische Pr\u00fcfungen im Hintergrund/)).toBeTruthy()
		expect(screen.queryByRole('checkbox')).toBeNull()
		unmount()

		render(
			<ThresholdWatch
				filterNote="Aktive Filter gelten auch im Hintergrund."
				routes={[{ ...ROUND_TRIP[0], dated: false }]}
				native={false}
				onWatch={vi.fn()}
			/>,
		)
		await openSheet()
		expect(screen.getByText('Aktive Filter gelten auch im Hintergrund.')).toBeTruthy()
		expect(screen.queryByText(/20 % Preisanstieg/)).toBeNull()
		expect(screen.getByText(/Automatische Pr\u00fcfungen nur auf Android und iOS/)).toBeTruthy()
		expect(screen.queryByText(/alle 15 Minuten/)).toBeNull()
	})

	it('preserves cents when deriving the default limit', () => {
		expect(defaultWatchThreshold(39.99)).toBe('38.99')
		expect(defaultWatchThreshold(1)).toBe('0.01')
	})

	it('rejects sub-cent and more than two decimal places in parsedThreshold', () => {
		expect(parsedThreshold('0')).toBeNull()
		expect(parsedThreshold('0.00')).toBeNull()
		expect(parsedThreshold('0.001')).toBeNull()
		expect(parsedThreshold('0.009')).toBeNull()
		expect(parsedThreshold('12.345')).toBeNull()
		expect(parsedThreshold('-5')).toBeNull()
		expect(parsedThreshold('0.01')).toBe(0.01)
		expect(parsedThreshold('29,99')).toBe(29.99)
		expect(parsedThreshold('30')).toBe(30)
	})
})

describe('named-day watch switch limit editing', () => {
	const oneWay: WatchDay[] = [{
		leg: 'outbound', isoDay: '2026-08-26', price: 39.99,
		from: 'M\u00fcnchen Hbf', to: 'Hamburg Hbf', watched: false,
	}]
	const roundTrip: WatchDay[] = [
		oneWay[0],
		{
			leg: 'inbound', isoDay: '2026-09-01', price: 63.99,
			from: 'Hamburg Hbf', to: 'M\u00fcnchen Hbf', watched: false,
		},
	]

	it('preserves active alerts on Aendern -> Abbrechen, updates in place on Speichern, and restores keyboard focus', async () => {
		const user = userEvent.setup()
		const onWatch = vi.fn(async () => undefined)
		const onUnwatch = vi.fn(async () => undefined)
		render(
			<NamedDayWatchSwitch.Provider value>
				<NamedDayWatch days={oneWay} title={null} onWatch={onWatch} onUnwatch={onUnwatch} />
			</NamedDayWatchSwitch.Provider>,
		)

		const toggle = screen.getByRole('checkbox', { name: 'Preis beobachten' }) as HTMLInputElement
		await user.click(toggle)
		await waitFor(() => expect(toggle.checked).toBe(true))
		expect(onWatch).toHaveBeenCalledExactlyOnceWith(oneWay[0], 38.99)

		// Opening Aendern must NOT delete the active alert; focus moves to the first input.
		await user.click(screen.getByRole('button', { name: '\u00c4ndern' }))
		expect(onUnwatch).not.toHaveBeenCalled()
		const input = screen.getByLabelText('Preislimit f\u00fcr Diese Fahrt in Euro') as HTMLInputElement
		expect(document.activeElement).toBe(input)

		// Sub-cent input is rejected and disables confirmation.
		await user.clear(input)
		await user.type(input, '0.001')
		expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(true)

		// Abbrechen discards only the draft, keeps the watch active, and returns focus to Aendern.
		await user.clear(input)
		await user.type(input, '25.00')
		await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
		expect(onUnwatch).not.toHaveBeenCalled()
		expect(onWatch).toHaveBeenCalledTimes(1)
		expect((screen.getByRole('checkbox', { name: 'Preis beobachten' }) as HTMLInputElement).checked).toBe(true)
		expect(screen.getByText('Beobachtet ab 38,99 \u20ac')).toBeTruthy()
		expect(document.activeElement).toBe(screen.getByRole('button', { name: '\u00c4ndern' }))

		// Confirming updates the active alert threshold without unwatching and returns focus to the switch.
		await user.click(screen.getByRole('button', { name: '\u00c4ndern' }))
		const reopenedInput = screen.getByLabelText('Preislimit f\u00fcr Diese Fahrt in Euro') as HTMLInputElement
		await user.clear(reopenedInput)
		await user.type(reopenedInput, '25.00')
		await user.click(screen.getByRole('button', { name: 'Speichern' }))
		await waitFor(() => expect(screen.getByText('Beobachtet ab 25,00 \u20ac')).toBeTruthy())
		expect(onUnwatch).not.toHaveBeenCalled()
		expect(onWatch).toHaveBeenNthCalledWith(2, oneWay[0], 25)
		expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Preis beobachten' }))
	})

	it('disables every limit editor input while any leg is saving', async () => {
		const user = userEvent.setup()
		let finishFirst!: () => void
		const onWatch = vi.fn(() => new Promise<void>(resolve => { finishFirst = resolve }))
		render(
			<NamedDayWatchSwitch.Provider value>
				<NamedDayWatch days={roundTrip} title={null} onWatch={onWatch} onUnwatch={vi.fn()} />
			</NamedDayWatchSwitch.Provider>,
		)

		await user.click(screen.getByRole('button', { name: '\u00c4ndern' }))
		await user.click(screen.getByRole('button', { name: 'Mit diesen Limits beobachten' }))

		const outboundInput = screen.getByLabelText('Preislimit f\u00fcr Hinfahrt in Euro') as HTMLInputElement
		const inboundInput = screen.getByLabelText('Preislimit f\u00fcr R\u00fcckfahrt in Euro') as HTMLInputElement
		expect(outboundInput.disabled).toBe(true)
		expect(inboundInput.disabled).toBe(true)

		finishFirst()
		await waitFor(() => expect(onWatch).toHaveBeenCalledTimes(2))
		finishFirst()
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Abbrechen' })).toBeNull())
	})
})
