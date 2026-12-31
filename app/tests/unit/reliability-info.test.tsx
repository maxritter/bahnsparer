import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { ReliabilityInfo } from '../../src/components/ReliabilityInfo.js'

describe('reliability explanation at the percentage', () => {
	it('explains the threshold, transfers and actual partial coverage without choosing a connection', () => {
		render(<ReliabilityInfo reliability={82} partial good period={'Januar\u2013August 2026'} uncovered={['RE 7']} />)
		fireEvent.click(screen.getByRole('button', { name: /82.*zuverl\u00e4ssig/ }))
		const dialog = screen.getByRole('dialog', { name: 'Zuverl\u00e4ssigkeit' })
		expect(within(dialog).getByText(/alle Anschl\u00fcsse erreichst und p\u00fcnktlich ankommst/)).toBeTruthy()
		expect(within(dialog).getByText('Ausf\u00e4lle z\u00e4hlen mit. Unter 6 min Versp\u00e4tung gilt als p\u00fcnktlich.')).toBeTruthy()
		expect(within(dialog).getByText(/Teilweise bewertet:/)).toBeTruthy()
		fireEvent.click(within(dialog).getByText('Berechnung und Datenbasis'))
		expect(within(dialog).getByText(/mindestens 5 Minuten/)).toBeTruthy()
		expect(within(dialog).getByText('Ohne Daten: RE 7.')).toBeTruthy()
		expect(within(dialog).getByText('Datenzeitraum: Januar\u2013August 2026.')).toBeTruthy()
		fireEvent.click(within(dialog).getByRole('button', { name: 'Verstanden' }))
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('keeps missing reliability unknown', () => {
		render(<ReliabilityInfo reliability={null} partial={false} good={false} period={null} uncovered={[]} />)
		expect(screen.getByText('Zuverl\u00e4ssigkeit nicht bewertbar')).toBeTruthy()
		expect(screen.queryByRole('button')).toBeNull()
		expect(screen.queryByRole('dialog')).toBeNull()
	})
})
