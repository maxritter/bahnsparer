import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WagonCard } from '../../src/components/JourneyCompanionWagons.js'
import type { CoachSequence, Wagon } from '../../src/lib/wagenreihung.js'

// A locomotive and a control car without number or platform position: DB
// omits both often, and wagenreihung.ts then sets start and end to 0.
const unpositioned = (kind: Wagon['kind']): Wagon => ({
	number: null,
	sector: null,
	start: 0,
	end: 0,
	firstClass: false,
	economyClass: false,
	kind,
	amenities: [],
	closed: false,
})

describe('the carriage-order card', () => {
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it('keys carriages without number or position uniquely', () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const sequence: CoachSequence = {
			platform: '4',
			plannedPlatform: null,
			platformChanged: false,
			wagons: [unpositioned('locomotive'), unpositioned('controlcar')],
		}

		const { container } = render(<WagonCard sequence={sequence} line="ICE 1" firstClass={false} />)

		expect(container.querySelectorAll('.jc-wagon-row > li')).toHaveLength(2)
		expect(container.querySelectorAll('.jc-wagon-sectors > li')).toHaveLength(2)
		const keyWarnings = errors.mock.calls.filter(call => String(call[0]).includes('same key'))
		expect(keyWarnings).toEqual([])
	})
})
