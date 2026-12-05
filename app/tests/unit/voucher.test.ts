import { describe, expect, it } from 'vitest'
import { applyVoucher, migrateVouchers, sortVouchers, voucherLabel } from '../../src/lib/voucher.js'

const ten = { amount: 10, minimum: 29.99 }
const twenty = { amount: 20, minimum: 49.99 }

describe('applying a personal DB voucher', () => {
	it('takes the largest voucher whose minimum the fare reaches', () => {
		expect(applyVoucher(29.99, [ten, twenty])).toEqual({ price: 19.99, listPrice: 29.99, voucher: ten })
		expect(applyVoucher(49.99, [ten, twenty])).toEqual({ price: 29.99, listPrice: 49.99, voucher: twenty })
		expect(applyVoucher(62.4, [twenty, ten])?.price).toBe(42.4)
	})

	it('applies nothing below the minimum, to a covered fare or without vouchers', () => {
		expect(applyVoucher(29.98, [ten])).toBeNull()
		expect(applyVoucher(0, [ten])).toBeNull()
		expect(applyVoucher(null, [ten])).toBeNull()
		expect(applyVoucher(49.99, [])).toBeNull()
		expect(applyVoucher(49.99, undefined)).toBeNull()
	})

	it('never goes below zero and prefers the lower minimum among equal amounts', () => {
		expect(applyVoucher(8, [{ amount: 10, minimum: 5 }])?.price).toBe(0)
		expect(applyVoucher(60, [{ amount: 10, minimum: 50 }, { amount: 10, minimum: 20 }])?.voucher)
			.toEqual({ amount: 10, minimum: 20 })
	})
})

describe('stored vouchers', () => {
	it('keeps well-formed entries largest first and drops junk', () => {
		expect(migrateVouchers([ten, { amount: 'x' }, null, twenty, { amount: -5, minimum: 1 }, { amount: 5, minimum: -1 }]))
			.toEqual([twenty, ten])
		expect(migrateVouchers(undefined)).toEqual([])
		expect(migrateVouchers('nope')).toEqual([])
	})

	it('orders by amount, then by the lower minimum', () => {
		expect(sortVouchers([ten, { amount: 20, minimum: 60 }, twenty])).toEqual([twenty, { amount: 20, minimum: 60 }, ten])
	})

	it('names a voucher the way Profil shows it', () => {
		expect(voucherLabel(ten)).toBe('10 € ab 29,99 €')
		expect(voucherLabel({ amount: 7.5, minimum: 30 })).toBe('7,50 € ab 30 €')
	})
})
