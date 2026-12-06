import { describe, expect, it } from 'vitest'
import { pinnedSampleDay, upcomingSampleDay } from '../../scripts/operator-checkout-smoke-day.js'

const TUESDAY = 2
const FRIDAY = 5

describe('checkout smoke sample day', () => {
	it('picks the first wanted weekday at least three weeks ahead', () => {
		const saturday = new Date('2026-12-05T23:30:00Z')
		expect(upcomingSampleDay(TUESDAY, 21, saturday)).toBe('2026-12-29')
		expect(upcomingSampleDay(FRIDAY, 21, saturday)).toBe('2027-01-01')
	})

	it('keeps the day itself when it already is the wanted weekday', () => {
		const tuesday = new Date('2026-12-08T08:00:00Z')
		expect(upcomingSampleDay(TUESDAY, 21, tuesday)).toBe('2026-12-29')
		expect(upcomingSampleDay(TUESDAY, 0, tuesday)).toBe('2026-12-08')
	})

	it('accepts a real pinned day and refuses anything else', () => {
		expect(pinnedSampleDay('2026-12-15')).toBe('2026-12-15')
		for (const value of ['2026-12-10 2026-12-11', '2026-02-30', '15.12.2026', '', '2026-12-1']) {
			expect(() => pinnedSampleDay(value)).toThrow('Invalid --day')
		}
	})

	it('always returns a future day of the wanted weekday', () => {
		for (let offset = 0; offset < 14; offset++) {
			const today = new Date(Date.UTC(2026, 11, 1 + offset))
			const day = new Date(`${upcomingSampleDay(FRIDAY, 21, today)}T00:00:00Z`)
			expect(day.getUTCDay()).toBe(FRIDAY)
			const ahead = (day.getTime() - today.getTime()) / 86_400_000
			expect(ahead).toBeGreaterThanOrEqual(21)
			expect(ahead).toBeLessThan(28)
		}
	})
})
