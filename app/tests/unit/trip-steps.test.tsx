import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TripSteps } from '../../src/components/TripSteps.js'

describe('trip step rail', () => {
	it('omits the answered Tag step for a fixed-date search and renumbers the flow', () => {
		render(<TripSteps stage={2} reachable={2} showDay={false} onStage={vi.fn()} />)

		expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull()
		expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
			'1Suche',
			'2Zug',
			'3Buchen',
		])
		expect(screen.getByRole('button', { name: 'Zug' }).getAttribute('aria-pressed')).toBe('true')
	})

	it('keeps Tag as its own question for a flexible search', () => {
		render(<TripSteps stage={1} reachable={1} showDay onStage={vi.fn()} />)

		expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
			'1Suche',
			'2Tag',
			'3Zug',
			'4Buchen',
		])
	})
})
