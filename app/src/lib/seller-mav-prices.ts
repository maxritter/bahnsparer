import { finiteNumber, integer, objectValue, pricesEqual, stringValue } from './seller-mav-values.js'

export interface TicketPrice {
	nativeEur: number
	checkoutHuf: number
}

const currencyIs = (value: unknown, expected: 'EUR' | 'HUF'): boolean => {
	const currency = objectValue(value)
	if (!currency) {
		return false
	}
	const codes = [currency.key, currency.name, currency.uicCode]
		.filter((code): code is string => typeof code === 'string' && code.trim().length > 0)
		.map(code => code.trim())
	return codes.length > 0 && codes.every(code => code === expected)
}

const positive = (value: number | null): value is number => value !== null && value > 0

export const ticketPrice = (value: unknown): TicketPrice | null => {
	const price = objectValue(value)
	const nativeEur = finiteNumber(price?.amount)
	const checkoutHuf = integer(price?.amountInDefaultCurrency)
	if (!positive(nativeEur) || !positive(checkoutHuf)) {
		return null
	}
	return currencyIs(price?.currency, 'EUR') ? { nativeEur, checkoutHuf } : null
}

const exchangedPrice = (value: unknown): number | null => {
	const price = objectValue(value)
	const amount = integer(price?.amount)
	if (!positive(amount) || amount !== integer(price?.amountInDefaultCurrency)) {
		return null
	}
	return currencyIs(price?.currency, 'HUF') ? amount : null
}

const samePrice = (base: TicketPrice, other: TicketPrice | null): boolean =>
	other !== null && pricesEqual(base.nativeEur, other.nativeEur) && base.checkoutHuf === other.checkoutHuf

/** The gross, discounted, unit and exchanged prices must all name the same fare. */
export const consistentTicketPrice = (raw: Readonly<Record<string, unknown>>): TicketPrice | null => {
	const gross = ticketPrice(raw.grossPrice)
	const others = [ticketPrice(raw.discountedGrossPrice), ticketPrice(raw.grossUnitPrice)]
	const checkouts = [exchangedPrice(raw.grossPriceExchanged), exchangedPrice(raw.grossUnitPriceExchanged)]
	if (!gross || !others.every(price => samePrice(gross, price))) {
		return null
	}
	return checkouts.every(checkout => checkout === gross.checkoutHuf) ? gross : null
}

export const finalRoutePrice = (raw: Readonly<Record<string, unknown>>): TicketPrice | null => {
	if (!Array.isArray(raw.travelClasses)) {
		return null
	}
	const second = raw.travelClasses.filter(value => stringValue(objectValue(value)?.name) === '2')
	if (second.length !== 1) {
		return null
	}
	return ticketPrice(objectValue(second[0])?.price)
}
