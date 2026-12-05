import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RouteChips } from '../../src/components/RouteChips.js'
import type { RouteEntry } from '../../src/lib/history.js'

const route = (id: string, over: Partial<RouteEntry> = {}): RouteEntry => ({
	id,
	origin: { id: `o-${id}`, extId: '', name: `Start ${id}` },
	destination: { id: `d-${id}`, extId: '', name: `Ziel ${id}` },
	lastUsedAt: Date.now(),
	pinned: false,
	...over,
})

const show = (routes: RouteEntry[]) => {
	render(<RouteChips routes={routes} onPick={vi.fn()} onTogglePin={vi.fn()} />)
}

describe('the route groups', () => {
	it('puts pinned routes under Angeheftet and the rest under Zuletzt', () => {
		show([route('a', { pinned: true }), route('b')])
		expect(within(screen.getByRole('group', { name: 'Angeheftete Strecken' }))
			.getByText(/Start a/)).toBeTruthy()
		expect(within(screen.getByRole('group', { name: 'Zuletzt gesuchte Strecken' }))
			.getByText(/Start b/)).toBeTruthy()
	})

	it('collapses recents to three and expands them on request', async () => {
		const user = userEvent.setup()
		show(['a', 'b', 'c', 'd', 'e'].map(id => route(id)))

		expect(screen.queryByText(/Start d/)).toBeNull()
		const more = screen.getByRole('button', { name: '+2 weitere' })
		await user.click(more)
		expect(screen.getByText(/Start e/)).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'weniger anzeigen' }))
		expect(screen.queryByText(/Start e/)).toBeNull()
	})

	it('never truncates pinned routes', () => {
		show(['a', 'b', 'c', 'd', 'e'].map(id => route(id, { pinned: true })))
		expect(screen.getByText(/Start e/)).toBeTruthy()
		expect(screen.queryByRole('button', { name: /weitere/ })).toBeNull()
	})
})
