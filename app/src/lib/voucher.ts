/**
 * Personal DB vouchers - "10 EUR ab 29,99 EUR", "20 EUR ab 49,99 EUR" - the
 * codes DB mails to individual customers (mydealz request, 2026-09-08).
 *
 * Pure and runner-safe: no DOM, no Intl. A voucher lowers what the traveller
 * pays at bahn.de, so the list, the summary and the shop comparison read the
 * post-voucher price; the booking link cannot carry the code, which is why
 * the summary says to enter it at checkout. Never a saving claim: the app
 * cannot know whether the code is still valid or was used already.
 */
export interface DbVoucher {
	/** Discount in EUR. */
	amount: number
	/** The order value the voucher requires, in EUR. */
	minimum: number
}

export interface VoucherPrice {
	/** What the traveller pays after the voucher. */
	price: number
	/** DB's price before the voucher. */
	listPrice: number
	voucher: DbVoucher
}

const round = (value: number): number => Number(value.toFixed(2))

/** A stored list, sanitized: positive amounts and minimums only, largest first. */
export const migrateVouchers = (raw: unknown): DbVoucher[] => {
	if (!Array.isArray(raw)) {
		return []
	}
	const vouchers: DbVoucher[] = []
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			continue
		}
		const { amount, minimum } = entry as { amount?: unknown, minimum?: unknown }
		if (typeof amount !== 'number' || typeof minimum !== 'number') {
			continue
		}
		if (!Number.isFinite(amount) || !Number.isFinite(minimum) || amount <= 0 || minimum < 0) {
			continue
		}
		vouchers.push({ amount: round(amount), minimum: round(minimum) })
	}
	return sortVouchers(vouchers)
}

/** Largest discount first, then the lower minimum - the order the list shows. */
export const sortVouchers = (vouchers: readonly DbVoucher[]): DbVoucher[] =>
	[...vouchers].sort((a, b) => b.amount - a.amount || a.minimum - b.minimum)

/**
 * The best voucher for one DB booking, or null when none applies.
 *
 * One code per booking: the largest discount whose minimum the price reaches.
 * A zero price (covered by a Deutschlandticket) and a missing price never
 * apply, and the result never drops below zero.
 */
export const applyVoucher = (
	price: number | null | undefined,
	vouchers: readonly DbVoucher[] | undefined,
): VoucherPrice | null => {
	if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
		return null
	}
	if (!vouchers || vouchers.length === 0) {
		return null
	}
	let best: DbVoucher | null = null
	for (const voucher of vouchers) {
		if (voucher.amount <= 0 || price + 0.005 < voucher.minimum) {
			continue
		}
		if (!best || voucher.amount > best.amount ||
			(voucher.amount === best.amount && voucher.minimum < best.minimum)) {
				best = voucher
			}
	}
	if (!best) {
		return null
	}
	return { price: round(Math.max(0, price - best.amount)), listPrice: round(price), voucher: best }
}

/** "10 EUR ab 29,99 EUR" - one voucher as the Profil names it. */
export const voucherLabel = (voucher: DbVoucher): string =>
	`${formatVoucherEuro(voucher.amount)} \u20ac ab ${formatVoucherEuro(voucher.minimum)} \u20ac`

/** Whole euros without decimals, cents with two - without Intl (runner-safe). */
export const formatVoucherEuro = (value: number): string =>
	Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',')
