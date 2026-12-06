import { cleanup, render, screen } from '@testing-library/react'
import { page } from 'vitest/browser'
import { afterEach, expect, it, vi } from 'vitest'
import { ConnectionRow } from '../../src/components/ConnectionRow.js'
import type { Connection, Leg } from '../../src/lib/types.js'
import '../../src/styles.css'

const leg = (over: Partial<Leg>): Leg => ({
	line: 'RJ 175', product: 'EC_IC', category: 'RJ', number: '175',
	from: 'Berlin Hbf', to: 'B\u0159eclav', fromExtId: '8011160', toExtId: '5400202',
	fromUic: null, toUic: null,
	departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
	direction: null, amenities: [], occupancy: null, cancelled: false,
	...over,
})

afterEach(() => {
	cleanup()
	document.documentElement.style.fontSize = ''
	document.documentElement.removeAttribute('data-theme')
})

it.each([
	{ width: 390, theme: 'light', fontSize: '16px' },
	{ width: 390, theme: 'dark', fontSize: '16px' },
	{ width: 320, theme: 'light', fontSize: '32px' },
	{ width: 834, theme: 'light', fontSize: '16px' },
])('renders the eight-minute B\u0159eclav transfer at $width/$theme/$fontSize', async ({ width, theme, fontSize }) => {
	await page.viewport(width, 1100)
	document.documentElement.dataset.theme = theme
	document.documentElement.style.fontSize = fontSize
	const connection: Connection = {
		departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T19:49:00+02:00',
		durationMs: 501 * 60_000, price: 119.99, changes: 1,
		stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
		disruption: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
		legs: [
			leg({}),
			leg({
				line: 'Fu\u00dfweg', product: 'WALK', category: null, number: null,
				from: 'B\u0159eclav', fromExtId: '5400202',
				departure: '2026-09-17T18:47:00+02:00', arrival: '2026-09-17T18:55:00+02:00',
			}),
			leg({
				line: 'EC 207', category: 'EC', number: '207',
				from: 'B\u0159eclav', to: 'Wien Hbf', fromExtId: '5400202', toExtId: '8103000',
				departure: '2026-09-17T18:55:00+02:00', arrival: '2026-09-17T19:49:00+02:00',
			}),
		],
	}
	render(<ul className="connection-list">
		<ConnectionRow connection={connection} expanded firstClass={false} delays={null} score={null} onToggle={vi.fn()} />
	</ul>)
	const transfers = document.querySelectorAll<HTMLElement>('.itinerary-transfer')
	expect(transfers).toHaveLength(1)
	expect(transfers[0].textContent).toContain('8 min Umstieg')
	expect(transfers[0].textContent).toContain('weiter 18:55')
	expect(screen.queryByText(/0 min Umstieg/)).toBeNull()
	expect(screen.getByText('Fu\u00dfweg')).toBeTruthy()
	const bounds = transfers[0].getBoundingClientRect()
	expect(bounds.width).toBeGreaterThan(0)
	expect(bounds.left).toBeGreaterThanOrEqual(0)
	expect(bounds.right).toBeLessThanOrEqual(width)
})
