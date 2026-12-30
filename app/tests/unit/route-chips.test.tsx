import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RouteChips } from '../../src/components/RouteChips.js'
import { useState } from 'react'
import { removeRecentRoutes, restoreRecentRoutes, togglePinned, toggleRouteFavorite } from '../../src/lib/history.js'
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
		expect(screen.getByRole('group', { name: 'Favorisierte Strecken' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'R\u00fcckg\u00e4ngig' }))
		expect(screen.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toBeTruthy()
	})
	it('puts pinned routes under Favoriten and the rest under Zuletzt gesucht', () => {
		show([route('a', { pinned: true }), route('b')])
		expect(screen.getByText('Favoriten')).toBeTruthy()
		expect(screen.getByText('Zuletzt gesucht')).toBeTruthy()
		expect(within(screen.getByRole('group', { name: 'Favorisierte Strecken' }))
			.getByText(/Start a/)).toBeTruthy()
		expect(within(screen.getByRole('group', { name: 'Zuletzt gesuchte Strecken' }))
			.getByText(/Start b/)).toBeTruthy()
		expect(screen.queryByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toBeNull()
	})

	it('shows a calm favourite hint while recent searches exist without any favourite yet', async () => {
		const user = userEvent.setup()
		const Example = () => {
			const [routes, setRoutes] = useState([route('a')])
			return (
				<RouteChips
					routes={routes}
					onPick={vi.fn()}
					onTogglePin={id => setRoutes(current => togglePinned(current, id))}
					onRemoveRecent={vi.fn()}
					onRestoreRecent={vi.fn()}
				/>
			)
		}
		render(<Example />)
		expect(screen.getByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toBeTruthy()
		const star = screen.getByRole('button', { name: 'Start a nach Ziel a als Favorit speichern' })
		expect(star.getAttribute('aria-pressed')).toBe('false')
		await user.click(star)
		expect(screen.queryByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toBeNull()
		const unstar = screen.getByRole('button', { name: 'Start a nach Ziel a aus Favoriten entfernen' })
		expect(unstar.getAttribute('aria-pressed')).toBe('true')
	})

	it('lets travellers save the currently entered route directly as a favourite', async () => {
		const user = userEvent.setup()
		const origin = { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' }
		const destination = { id: 'A=1@O=M\u00fcnchen Hbf@', extId: '8000261', name: 'M\u00fcnchen Hbf' }
		const Example = () => {
			const [routes, setRoutes] = useState<RouteEntry[]>([])
			return (
				<RouteChips
					routes={routes}
					currentRoute={{ origin, destination }}
					onPick={vi.fn()}
					onTogglePin={id => setRoutes(current => togglePinned(current, id))}
					onToggleFavoriteRoute={(from, to) => setRoutes(current => toggleRouteFavorite(current, from, to, Date.now()))}
					onRemoveRecent={vi.fn()}
					onRestoreRecent={vi.fn()}
				/>
			)
		}
		render(<Example />)
		const save = screen.getByRole('button', { name: 'Berlin Hbf nach M\u00fcnchen Hbf als Favorit speichern' })
		expect(save.textContent).toContain('Strecke als Favorit speichern')
		expect(save.getAttribute('aria-pressed')).toBe('false')
		await user.click(save)

		expect(within(screen.getByRole('group', { name: 'Favorisierte Strecken' }))
			.getByText(/Berlin Hbf.*M\u00fcnchen Hbf/)).toBeTruthy()
		expect(screen.queryByText('Strecke als Favorit speichern')).toBeNull()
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
