import { describe, expect, it } from 'vitest'
import { parseBahnBonus } from '../../src/lib/bahnbonus.js'

const measured = {
	activeBonusPoints: 0,
	activeStatusPoints: 0,
	bbLock: false,
	bbSubscription: true,
	statusLevel: '0',
	loyaltyNumber: 'private-number',
}

describe('measured mobile BahnBonus response', () => {
	it('keeps confirmed zero values and excludes personal identifiers', () => {
		expect(parseBahnBonus(measured)).toEqual({
			subscribed: true, locked: false, bonusPoints: 0, statusPoints: 0, hasNoStatusLevel: true,
		})
	})

	it.each([undefined, null, '0', -1, NaN, Infinity, 0.5])('leaves an invalid count unknown: %s', value => {
		expect(parseBahnBonus({ ...measured, activeBonusPoints: value }).bonusPoints).toBeNull()
	})

	it('does not infer participation, locking or a known level from absent fields', () => {
		expect(() => parseBahnBonus({})).toThrow('participation')
		expect(parseBahnBonus({ bbSubscription: true })).toEqual({
			subscribed: true, locked: null, bonusPoints: null, statusPoints: null, hasNoStatusLevel: false,
		})
	})
})
