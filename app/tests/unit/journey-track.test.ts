import { describe, it, expect } from 'vitest'
import type { Leg } from '../../src/lib/types.js'
import {
	sharedCorridorAhead,
	trainLegs,
	transferTier,
	transferAtRisk,
	journeyTransfers,
	journeyProgress,
	activeRiskTransferIndex,
	MIN_TRANSFER_MIN,
} from '../../src/lib/journey-track.js'

const leg = (over: Partial<Leg> & { from: string, to: string, departure: string, arrival: string }): Leg => ({
	line: over.line ?? 'ICE 1',
	product: over.product ?? 'ICE',
	category: null,
	number: null,
	from: over.from,
	to: over.to,
	fromExtId: null,
	toExtId: null,
	fromUic: null,
	toUic: null,
	departure: over.departure,
	arrival: over.arrival,
	fromPlatform: over.fromPlatform ?? null,
	toPlatform: over.toPlatform ?? null,
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: over.samePlatformAfter ?? false,
	direction: null,
	amenities: [],
	occupancy: null,
	cancelled: over.cancelled ?? false,
})

// A -> (change at B) -> C: leg1 arrives B 10:30, leg2 leaves B 10:42 (12 min).
const LEG1 = leg({ from: 'A', to: 'B', departure: '2026-08-12T10:00:00+02:00', arrival: '2026-08-12T10:30:00+02:00' })
const LEG2 = leg({ from: 'B', to: 'C', departure: '2026-08-12T10:42:00+02:00', arrival: '2026-08-12T11:30:00+02:00' })
const at = (iso: string): number => Date.parse(iso)

describe('transferTier', () => {
	it('reads the window alone when no measured probability exists', () => {
		expect(transferTier(-2, null)).toBe('missed')
		expect(transferTier(MIN_TRANSFER_MIN - 1, null)).toBe('risky')
		expect(transferTier(8, null)).toBe('tight')
		expect(transferTier(12, null)).toBe('fine')
		expect(transferTier(20, null)).toBe('good')
		expect(transferTier(45, null)).toBe('comfortable')
	})

	it('is missed below zero however good the record is', () => {
		// The change is already gone; a 99 % historical record cannot undo that.
		expect(transferTier(-1, 0.99)).toBe('missed')
	})

	it('lets a poor record pull down a roomy window', () => {
		// 45 min would be "comfortable" on minutes alone, but these two trains
		// only hold the change 35 % of the time.
		expect(transferTier(45, 0.95)).toBe('comfortable')
		expect(transferTier(45, 0.35)).toBe('risky')
	})

	it('does not let a strong record talk up a window that has collapsed', () => {
		// The worse of the two readings wins, so a live 2-minute window stays
		// risky even though these trains historically hold the change.
		expect(transferTier(2, 0.95)).toBe('risky')
	})

	it('takes the worse of the two readings, not the better', () => {
		expect(transferTier(20, 0.62)).toBe('fine')
		expect(transferTier(12, 0.95)).toBe('fine')
	})
})

describe('transferAtRisk', () => {
	it('is true from "tight" downwards and false above it', () => {
		expect(transferAtRisk('comfortable')).toBe(false)
		expect(transferAtRisk('good')).toBe(false)
		expect(transferAtRisk('fine')).toBe(false)
		expect(transferAtRisk('tight')).toBe(true)
		expect(transferAtRisk('risky')).toBe(true)
		expect(transferAtRisk('missed')).toBe(true)
	})
})

describe('trainLegs', () => {
	it('drops walking legs', () => {
		const walk = leg({ from: 'B', to: 'B', departure: '2026-08-12T10:30:00+02:00', arrival: '2026-08-12T10:35:00+02:00', product: 'WALK' })
		const legs = trainLegs({ legs: [LEG1, walk, LEG2] } as never)
		expect(legs).toHaveLength(2)
		expect(legs.map(l => l.product)).toEqual(['ICE', 'ICE'])
	})
})

describe('journeyTransfers', () => {
	it('computes the planned window with no live data', () => {
		const [t] = journeyTransfers([LEG1, LEG2])
		expect(t.station).toBe('B')
		expect(t.plannedMinutes).toBe(12)
		expect(t.realMinutes).toBe(12)
		expect(t.tier).toBe('fine')
	})

	it('eats into the window when the arriving train is late', () => {
		// Leg1 arrives 10 late -> 12 - 10 = 2 min real, below the 5 a change needs.
		const [t] = journeyTransfers([LEG1, LEG2], [{ arrivalDelayMin: 10 }, {}])
		expect(t.realMinutes).toBe(2)
		expect(t.tier).toBe('risky')
	})

	it('is missed when the arriving delay exceeds the window', () => {
		const [t] = journeyTransfers([LEG1, LEG2], [{ arrivalDelayMin: 20 }, {}])
		expect(t.realMinutes).toBe(-8)
		expect(t.tier).toBe('missed')
	})

	it('gives the window back when the onward train is also late', () => {
		// Arriving +20, but onward also +20 -> window unchanged at 12.
		const [t] = journeyTransfers([LEG1, LEG2], [{ arrivalDelayMin: 20 }, { departureDelayMin: 20 }])
		expect(t.realMinutes).toBe(12)
		expect(t.tier).toBe('fine')
	})

	it('carries the measured probability through and lets it worsen the tier', () => {
		// Same roomy planned window, two different pairs of trains behind it.
		const [good] = journeyTransfers([LEG1, LEG2], [], [0.93])
		const [poor] = journeyTransfers([LEG1, LEG2], [], [0.30])
		expect(good.probability).toBe(0.93)
		expect(good.tier).toBe('fine')
		expect(poor.tier).toBe('risky')
	})

	it('drops a walking leg and stays aligned with legTransferProbabilities', () => {
		// A Fussweg is part of the change, not a leg of it. Both this and
		// legTransferProbabilities must count the SAME changes, or a probability
		// gets rendered beside the window of a different one.
		const walk = leg({
			from: 'B', to: 'B', product: 'WALK',
			departure: '2026-08-12T10:30:00+02:00', arrival: '2026-08-12T10:35:00+02:00',
		})
		const transfers = journeyTransfers([LEG1, walk, LEG2], [], [0.30])

		expect(transfers).toHaveLength(1)
		expect(transfers[0].station).toBe('B')
		expect(transfers[0].plannedMinutes).toBe(12)
		expect(transfers[0].probability).toBe(0.30)
	})

	it('reads delays by the caller own leg index, walking legs included', () => {
		// `delays` is resolved against the array the caller passed, so dropping the
		// walk must not shift which leg a delay belongs to.
		const walk = leg({
			from: 'B', to: 'B', product: 'WALK',
			departure: '2026-08-12T10:30:00+02:00', arrival: '2026-08-12T10:35:00+02:00',
		})
		// Index 0 = LEG1 (+10 late), index 1 = the walk, index 2 = LEG2.
		const [t] = journeyTransfers([LEG1, walk, LEG2], [{ arrivalDelayMin: 10 }, {}, {}])

		expect(t.realMinutes).toBe(2)
	})

	it('leaves probability null when the change has no record', () => {
		const [t] = journeyTransfers([LEG1, LEG2], [], [null])
		expect(t.probability).toBeNull()
		expect(t.tier).toBe('fine')
	})

	it('reads same-platform from the arriving leg', () => {
		const arriving = { ...LEG1, samePlatformAfter: true }
		const onward = { ...LEG2, samePlatformAfter: false }

		expect(journeyTransfers([arriving, onward])[0].samePlatform).toBe(true)
	})
})

describe('journeyProgress', () => {
	const legs = [LEG1, LEG2]
	it('is "before" ahead of the first departure', () => {
		expect(journeyProgress(legs, at('2026-08-12T09:50:00+02:00')).phase).toBe('before')
	})
	it('is "riding" leg 0 mid-first-train', () => {
		const p = journeyProgress(legs, at('2026-08-12T10:15:00+02:00'))
		expect(p.phase).toBe('riding')
		expect(p.activeLegIndex).toBe(0)
	})
	it('is "transfer" between the trains, heading to leg 1', () => {
		const p = journeyProgress(legs, at('2026-08-12T10:36:00+02:00'))
		expect(p.phase).toBe('transfer')
		expect(p.activeLegIndex).toBe(1)
	})
	it('is "riding" leg 1 on the second train', () => {
		expect(journeyProgress(legs, at('2026-08-12T11:00:00+02:00')).activeLegIndex).toBe(1)
	})
	it('is "arrived" past the final arrival', () => {
		expect(journeyProgress(legs, at('2026-08-12T11:35:00+02:00')).phase).toBe('arrived')
	})
	it('follows the live delay: still transferring when the onward train is late', () => {
		// Onward train +30 -> leaves 11:12; at 11:00 you are still waiting.
		const p = journeyProgress(legs, at('2026-08-12T11:00:00+02:00'), [{}, { departureDelayMin: 30 }])
		expect(p.phase).toBe('transfer')
		expect(p.activeLegIndex).toBe(1)
	})
})

describe('activeRiskTransferIndex', () => {
	const risky = journeyTransfers([LEG1, LEG2], [{ arrivalDelayMin: 10 }, {}])
	const calm = journeyTransfers([LEG1, LEG2])

	it('elevates the risky transfer after the train currently being ridden', () => {
		expect(activeRiskTransferIndex(risky, { phase: 'riding', activeLegIndex: 0 })).toBe(0)
	})

	it('keeps the same risky transfer elevated while walking to the onward train', () => {
		expect(activeRiskTransferIndex(risky, { phase: 'transfer', activeLegIndex: 1 })).toBe(0)
	})

	it('warns before departure when live data already puts the first change at risk', () => {
		expect(activeRiskTransferIndex(risky, { phase: 'before', activeLegIndex: 0 })).toBe(0)
	})

	it('does not create a stress view after arrival or for a calm change', () => {
		expect(activeRiskTransferIndex(risky, { phase: 'arrived', activeLegIndex: 1 })).toBeNull()
		expect(activeRiskTransferIndex(calm, { phase: 'riding', activeLegIndex: 0 })).toBeNull()
	})
})

// User report 2026-09-08: the RE 70 Mannheim-Frankfurt runs behind the ICE
// from Basel on the same line and is often held for it. The app names the
// shared corridor; whether the train waits stays DB's call.
describe('sharedCorridorAhead', () => {
	const stops = (...names: string[]) => names.map(name => ({ name }))

	it('lists the stops both trains still share beyond the transfer', () => {
		const ice = stops('Basel SBB', 'Karlsruhe Hbf', 'Mannheim Hbf', 'Frankfurt(Main)Hbf', 'Kassel-Wilhelmshöhe')
		const re = stops('Mannheim Hbf', 'Weinheim(Bergstr)Hbf', 'Frankfurt(Main)Hbf')
		expect(sharedCorridorAhead(ice, re, 'Mannheim Hbf')).toEqual(['Frankfurt(Main)Hbf'])
	})

	it('is empty when the onward train leaves the line at the transfer', () => {
		const ice = stops('Basel SBB', 'Mannheim Hbf', 'Frankfurt(Main)Hbf')
		const s = stops('Mannheim Hbf', 'Heidelberg Hbf')
		expect(sharedCorridorAhead(ice, s, 'Mannheim Hbf')).toEqual([])
	})

	it('is empty when either run does not carry the transfer station', () => {
		expect(sharedCorridorAhead(stops('A', 'B'), stops('X', 'B'), 'X')).toEqual([])
		expect(sharedCorridorAhead([], stops('X', 'B'), 'X')).toEqual([])
	})
})
