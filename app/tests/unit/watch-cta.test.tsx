import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaultWatchThreshold, ThresholdWatch, type ThresholdRoute } from '../../src/components/WatchCta.js'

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
})
