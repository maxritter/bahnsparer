import { describe, it, expect } from 'vitest'
import { singleTicketCompensation, MIN_PAYOUT_EUR } from '../../src/lib/fahrgastrechte.js'

describe('singleTicketCompensation', () => {
	it('pays nothing below 60 minutes', () => {
		const c = singleTicketCompensation(100, 59)
		expect(c.rate).toBe(0)
		expect(c.payout).toBe(0)
		expect(c.belowMinimum).toBe(false)
	})

	it('is 25% from exactly 60 minutes', () => {
		const c = singleTicketCompensation(100, 60)
		expect(c.rate).toBe(0.25)
		expect(c.gross).toBe(25)
		expect(c.payout).toBe(25)
	})

	it('is still 25% at 119 minutes', () => {
		expect(singleTicketCompensation(100, 119).rate).toBe(0.25)
	})

	it('is 50% from exactly 120 minutes', () => {
		const c = singleTicketCompensation(100, 120)
		expect(c.rate).toBe(0.5)
		expect(c.gross).toBe(50)
		expect(c.payout).toBe(50)
	})

	it('does not pay out an amount under the 4 EUR floor', () => {
		// 15 EUR * 25% = 3.75, under the Bagatellgrenze.
		const c = singleTicketCompensation(15, 60)
		expect(c.gross).toBe(3.75)
		expect(c.payout).toBe(0)
		expect(c.belowMinimum).toBe(true)
	})

	it('pays out exactly at the 4 EUR floor', () => {
		// 16 EUR * 25% = 4.00 EUR, the first payable single fare at 25%.
		const c = singleTicketCompensation(16, 60)
		expect(c.gross).toBe(MIN_PAYOUT_EUR)
		expect(c.payout).toBe(MIN_PAYOUT_EUR)
		expect(c.belowMinimum).toBe(false)
	})

	it('rounds the amount to the cent', () => {
		// 39.99 * 50% = 19.995 -> 20.00 to the cent.
		expect(singleTicketCompensation(39.99, 120).gross).toBe(20)
		// 47.98 * 25% = 11.995 -> 12.00.
		expect(singleTicketCompensation(47.98, 60).gross).toBe(12)
	})

	it('treats an invalid or negative fare as zero', () => {
		expect(singleTicketCompensation(Number.NaN, 120).payout).toBe(0)
		expect(singleTicketCompensation(-10, 120).payout).toBe(0)
	})
})
