import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RouteChips } from '../../src/components/RouteChips.js'
import { useState } from 'react'
import { removeRecentRoutes, restoreRecentRoutes } from '../../src/lib/history.js'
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
	render(<RouteChips routes={routes} onPick={vi.fn()} onTogglePin={vi.fn()} onRemoveRecent={vi.fn()} onRestoreRecent={vi.fn()} />)
}

describe('the route groups', () => {
	it('supports individual removal, bulk cancel, clear and undo while retaining pinned routes', async () => {
		const user = userEvent.setup()
		const Example = () => {
			const [routes, setRoutes] = useState([route('pinned', { pinned: true }), route('a'), route('b')])
			return <RouteChips routes={routes} onPick={vi.fn()} onTogglePin={vi.fn()}
				onRemoveRecent={ids => setRoutes(current => removeRecentRoutes(current, ids))}
				onRestoreRecent={removed => setRoutes(current => restoreRecentRoutes(current, removed))} />
		}
		render(<Example />)
		await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
		const sheet = screen.getByRole('dialog', { name: 'Letzte Suchen' })
		await user.click(within(sheet).getByRole('button', { name: 'Start a nach Ziel a entfernen' }))
		expect(within(sheet).queryByText(/Start a/)).toBeNull()
		await user.click(within(sheet).getByRole('button', { name: 'R\u00fcckg\u00e4ngig' }))
		expect(within(sheet).getByText(/Start a/)).toBeTruthy()
		await user.click(within(sheet).getByRole('button', { name: 'Alle letzten Suchen l\u00f6schen' }))
		await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
		expect(within(sheet).getByText(/Start b/)).toBeTruthy()
		await user.click(within(sheet).getByRole('button', { name: 'Alle letzten Suchen l\u00f6schen' }))
		const confirmation = screen.getByRole('dialog', { name: 'Letzte Suchen l\u00f6schen?' })
		await user.click(within(confirmation).getByRole('button', { name: 'Letzte Suchen l\u00f6schen' }))
		expect(within(sheet).getByText('Keine letzten Suchen.')).toBeTruthy()
		await user.click(within(sheet).getByRole('button', { name: 'Fertig' }))
		expect(screen.getByRole('group', { name: 'Angeheftete Strecken' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'R\u00fcckg\u00e4ngig' }))
		expect(screen.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toBeTruthy()
	})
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
