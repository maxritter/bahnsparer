import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PriceHistoryChart } from '../../src/components/PriceHistoryChart.js'
import type { WindowLowPoint } from '../../src/lib/watch-history.js'

const NOW = Date.parse('2026-08-09T12:00:00Z')

const point = (price: number, hoursAgo: number): WindowLowPoint => ({
	at: NOW - hoursAgo * 3600_000,
	price,
	isoDay: '2026-08-18',
	connection: null,
})

/** The gutter carries both labels, so read them off the rendered chart. */
const gutter = (container: HTMLElement) => {
	const limit = container.querySelector('.ph-threshold-label') as SVGTextElement
	const line = container.querySelector('.ph-threshold') as SVGLineElement
	const pill = container.querySelector('.ph-now text') as SVGTextElement
	return {
		limitY: Number(limit.getAttribute('y')),
		lineY: Number(line.getAttribute('y1')),
		pillY: Number(pill.getAttribute('y')),
	}
}

describe('the price line gutter', () => {
	it('keeps the limit label off the current-fare pill when the two are close', () => {
		const { container } = render(
			<PriceHistoryChart
				series={[point(63.99, 48), point(41.99, 24), point(42.99, 2)]}
				threshold={40}
				now={NOW}
			/>,
		)

		// The pill is a label's height tall and centred on its own y, so anything
		// closer than a label plus air renders on top of it.
		const { limitY, pillY } = gutter(container)
		expect(Math.abs(limitY - pillY)).toBeGreaterThanOrEqual(14)
	})

	it('leaves the limit LINE on its real value while the label moves', () => {
		const { container } = render(
			<PriceHistoryChart
				series={[point(63.99, 48), point(41.99, 24), point(42.99, 2)]}
				threshold={40}
				now={NOW}
			/>,
		)

		const { limitY, lineY, pillY } = gutter(container)
		// The label was pushed well clear of its own line ...
		expect(Math.abs(limitY - lineY)).toBeGreaterThan(8)
		// ... which stays where 40 belongs: below 42,99, so lower than the pill.
		expect(lineY).toBeGreaterThan(pillY)
	})

	it('leaves the label alone when there is room for it', () => {
		const { container } = render(
			<PriceHistoryChart
				series={[point(63.99, 48), point(41.99, 24), point(42.99, 2)]}
				threshold={25}
				now={NOW}
			/>,
		)

		// Centred on its line: the baseline sits a fraction of a label below it.
		const { limitY, lineY } = gutter(container)
		expect(limitY).toBeGreaterThan(lineY)
		expect(limitY - lineY).toBeLessThan(8)
	})
})

/**
 * The measurements live on the line itself (P3, 2026-09 audit): a point
 * answers on a tap, a hover or a key, and there is no disclosure to open first.
 */
describe('the measurement points', () => {
	const series = [point(63.99, 48), point(41.99, 24), point(42.99, 2)]

	it('reads a chosen point back, and says nothing before one is chosen', async () => {
		const user = userEvent.setup()
		const { container } = render(<PriceHistoryChart series={series} threshold={null} now={NOW} />)

		expect(container.querySelector('details')).toBeNull()
		expect(container.querySelector('.ph-readout')).toBeNull()

		// Every point is a real button for keyboards and screen readers.
		const points = within(screen.getByRole('list', { name: 'Messpunkte' })).getAllByRole('button')
		expect(points).toHaveLength(3)
		expect(points[1].textContent).toMatch(/41,99\s€, Di, 18\. Aug\., gemessen \d+\.\d+\. \d\d:\d\d Uhr/)

		await user.click(points[1])
		const readout = container.querySelector('.ph-readout') as HTMLElement
		expect(readout.textContent).toContain('41,99')
		expect(readout.textContent).toMatch(/Gemessen \d+\.\d+\. \d\d:\d\d Uhr/)
		expect(points[1].getAttribute('aria-pressed')).toBe('true')
		expect(container.querySelectorAll('.ph-dot.is-active')).toHaveLength(1)
	})

	it('picks the nearest point under a hovering mouse', () => {
		const { container } = render(<PriceHistoryChart series={series} threshold={null} now={NOW} />)
		const svg = container.querySelector('svg') as SVGSVGElement
		vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
			x: 0, y: 0, left: 0, top: 0, width: 340, height: 132, right: 340, bottom: 132, toJSON: () => ({}),
		})

		fireEvent.pointerMove(container.querySelector('.ph-hit') as Element, { clientX: 2, pointerType: 'mouse', buttons: 0 })
		expect(container.querySelector('.ph-readout')?.textContent).toContain('63,99')
	})

	it('offers the range chips only past a week of history', () => {
		const flat = render(<PriceHistoryChart series={[point(20, 48), point(20, 2)]} threshold={null} now={NOW} />)
		expect(flat.queryByRole('group', { name: 'Zeitraum der Preislinie' })).toBeNull()
		flat.unmount()

		const long = render(<PriceHistoryChart series={[point(40, 10 * 24), point(30, 2)]} threshold={null} now={NOW} />)
		expect(long.getByRole('group', { name: 'Zeitraum der Preislinie' })).toBeTruthy()
	})
})
