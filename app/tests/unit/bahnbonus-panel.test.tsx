import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BahnBonusPanel } from '../../src/components/BahnBonusPanel.js'
import { AppLanguageProvider } from '../../src/lib/i18n.js'
import type { BahnBonus } from '../../src/lib/bahnbonus.js'

const measured: BahnBonus = {
	subscribed: true, locked: false, bonusPoints: 0, statusPoints: 0, hasNoStatusLevel: true,
}

describe('BahnBonus account read', () => {
	it('shows zero only after the observed account response succeeds', async () => {
		let finish: ((value: BahnBonus) => void) | undefined
		const load = vi.fn(() => new Promise<BahnBonus>(resolve => { finish = resolve }))
		render(<BahnBonusPanel load={load} />)
		expect(screen.getByRole('status').textContent).toContain('wird geladen')
		expect(screen.queryByText('0')).toBeNull()
		expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
		finish?.(measured)
		const region = await screen.findByRole('region', { name: 'BahnBonus' })
		await screen.findByText('Noch kein Statuslevel')
		expect(within(region).getAllByText('0')).toHaveLength(2)
		expect(load).toHaveBeenCalledOnce()
		expect(screen.queryByText(/Verfall|Vorgemerkt|Freifahrt/)).toBeNull()
	})

	it('keeps an initial failure separate from zero and can retry', async () => {
		const user = userEvent.setup()
		const load = vi.fn().mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue(measured)
		render(<BahnBonusPanel load={load} />)
		await screen.findByRole('alert')
		expect(screen.queryByText('0')).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
		await screen.findByText('Noch kein Statuslevel')
		expect(screen.getAllByText('0')).toHaveLength(2)
	})

	it('retains a dated successful response after a failed refresh', async () => {
		const user = userEvent.setup()
		const load = vi.fn().mockResolvedValueOnce(measured).mockRejectedValue(new Error('HTTP 503'))
		render(<BahnBonusPanel load={load} />)
		await screen.findByText('Noch kein Statuslevel')
		const checked = screen.getByText(/^Kontodaten geprüft:/).textContent
		await user.click(screen.getByRole('button', { name: 'Kontodaten aktualisieren' }))
		await screen.findByRole('alert')
		expect(screen.getAllByText('0')).toHaveLength(2)
		expect(screen.getByText(/^Kontodaten geprüft:/).textContent).toBe(checked)
	})

	it('keeps missing balances unknown and unknown status names unclaimed', async () => {
		render(<BahnBonusPanel load={vi.fn(async () => ({ ...measured, bonusPoints: null, statusPoints: null, hasNoStatusLevel: false }))} />)
		await screen.findByText('Statuslevel nicht verfügbar')
		expect(screen.getAllByText('nicht verfügbar')).toHaveLength(2)
		expect(screen.queryByText('0')).toBeNull()
	})

	it('localizes the measured screen in English', async () => {
		render(<AppLanguageProvider locale="en"><BahnBonusPanel load={vi.fn(async () => measured)} /></AppLanguageProvider>)
		await screen.findByText('No status level yet')
		expect(screen.getByText('Reward points')).toBeTruthy()
		expect(screen.getByText('Status points')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Refresh account data' })).toBeTruthy()
	})
})
