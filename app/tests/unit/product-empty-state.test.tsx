import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ProductEmptyState } from '../../src/components/ProductEmptyState.js'

describe('first-use product empty states', () => {
	it('explains price alerts, shows an honest example, and opens search', async () => {
		const user = userEvent.setup()
		const onSearch = vi.fn()
		render(<ProductEmptyState kind="prices" onSearch={onSearch} />)

		expect(screen.getByRole('heading', {
			name: 'Preise automatisch im Blick.',
		})).toBeTruthy()
		const intro = screen.getByText(/neue Tiefstpreise kommen als Mitteilung/)
		expect(intro.textContent?.length).toBeLessThanOrEqual(80)
		expect(screen.getByText(/Preis beobachten/)).toBeTruthy()
		expect(screen.getAllByRole('listitem')).toHaveLength(2)
		const example = screen.getByRole('region', { name: 'Beispiel f\u00fcr einen Preisalarm' })
		expect(example.textContent).toContain('So sieht ein Alarm aus')
		expect(example.textContent).toContain('Beispiel')
		expect(example.textContent).toContain('44,99\u00a0\u20ac')
		expect(example.textContent).toContain('12,00\u00a0\u20ac seit letzter Woche')

		await user.click(screen.getByRole('button', { name: 'Verbindung suchen' }))
		expect(onSearch).toHaveBeenCalledOnce()
	})

	// Notifications exist on Android and iOS only; the desktop must not
	// promise that the app reports a price by itself.
	it('promises no background report where there is none', () => {
		render(<ProductEmptyState kind="prices" native={false} onSearch={vi.fn()} />)

		expect(screen.getByText(/hier aktualisierst du mit .Jetzt pr\u00fcfen/)).toBeTruthy()
		expect(screen.queryByText(/kommt als Mitteilung/)).toBeNull()
	})

	it('previews the real journey statistics and the 60-minute compensation boundary', async () => {
		const user = userEvent.setup()
		const onSearch = vi.fn()
		render(<ProductEmptyState kind="journeys" onSearch={onSearch} />)

		expect(screen.getByRole('heading', {
			name: 'Begleitet bis zur Ankunft.',
		})).toBeTruthy()
		expect(screen.getByText(/m\u00f6gliche Entsch\u00e4digung ab 60 Minuten/)).toBeTruthy()
		// The summary's button is called "Fahrt verfolgen"; the step names it.
		expect(document.body.textContent).toContain('auf \u201eFahrt verfolgen\u201c tippen')
		expect(screen.getAllByRole('listitem')).toHaveLength(2)
		// Before the first journey the ledger has nothing to say: the heading and
		// one sentence, not four dashes and a zero.
		expect(screen.getByRole('heading', { name: 'Deine sp\u00e4tere Bilanz' })).toBeTruthy()
		expect(screen.getByText('F\u00fcllt sich mit deiner ersten Fahrt.')).toBeTruthy()
		expect(screen.queryByRole('region', { name: 'Noch leere Statistik deiner Fahrten' })).toBeNull()
		expect(document.body.textContent).not.toContain('Gespart')

		await user.click(screen.getByRole('button', { name: 'Verbindung suchen' }))
		expect(onSearch).toHaveBeenCalledOnce()
	})
})
