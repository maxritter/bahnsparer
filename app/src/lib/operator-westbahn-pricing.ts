import type { FareOptions } from './types.js'

export interface RawPrice {
	price?: number
	class?: string
	tariff?: string
	available?: boolean
}

export const party = (options: FareOptions): { adults: number, children: number } | null => {
	let adults = 0
	let children = 0
	for (const traveller of options.travellers) {
		if (traveller.type === 'ERWACHSENER') {
			adults++
		} else if (traveller.type === 'KIND') {
			children++
		} else {
			return null
		}
	}
	return adults > 0 ? { adults, children } : null
}

const cents = (prices: RawPrice[], tariff: string, travelClass: string): number | null => {
	const found = prices
		.filter(price => price.available === true && price.class === travelClass && price.tariff === tariff)
		.map(price => price.price)
		.filter((price): price is number => typeof price === 'number')
	return found.length > 0 ? Math.min(...found) : null
}

export const total = (prices: RawPrice[], options: FareOptions, travelClass: string): number | null => {
	const travellers = party(options)
	if (!travellers) {
		return null
	}
	const adult = [cents(prices, 'superpreis', travelClass), cents(prices, 'standard', travelClass)]
		.filter((price): price is number => price !== null)
	const base = adult.length > 0 ? Math.min(...adult) : null
	if (base === null) {
		return null
	}
	const child = travellers.children > 0 ? cents(prices, 'child', travelClass) : 0
	const bike = options.bikeCarriage ? cents(prices, 'bike', travelClass) : 0
	if (child === null || bike === null) {
		return null
	}
	return Number(((base * travellers.adults + child * travellers.children + bike) / 100).toFixed(2))
}
