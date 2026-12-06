import { describe, expect, it } from 'vitest'
import { delayNotificationId } from '../../src/lib/journey-delay.js'

/*
 * A delivered notification carries this id, and a tap resolves it back to the
 * journey by recomputing it. The values below were derived by the original
 * hash (one term per code point, an astral character counted by its first
 * UTF-16 unit); a different derivation would orphan notifications that are
 * already on a device.
 */
describe('the delay notification id', () => {
	it('keeps its value for a plain id', () => {
		expect(delayNotificationId('j1')).toBe(-816126559)
		expect(delayNotificationId('abc-2026-08-12')).toBe(-1700384926)
	})

	it('keeps its value for an id with an astral character', () => {
		expect(delayNotificationId('journey-\u{1F686}-1')).toBe(-2114581604)
		expect(delayNotificationId('Zug \u{1F686}\u{1F44D} M\u00fcnchen')).toBe(-243023577)
	})
})
