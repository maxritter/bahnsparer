import type { FareOptions } from './types.js'

export interface RawPrice {
	price?: number
	class?: string
	tariff?: string
	name?: string
	available?: boolean
	auth_only?: boolean
	quantity?: number
}

export interface WestbahnClassQuote {
	price: number
	tariff: 'superpreis' | 'standard'
	tariffName: string | null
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

const isPublicAvailable = (price: RawPrice, travelClass: string, tariff: string): boolean =>
	price.available === true &&
	price.auth_only !== true &&
	price.class === travelClass &&
	price.tariff === tariff &&
	typeof price.price === 'number' &&
	Number.isFinite(price.price) &&
	price.price > 0

const hasBikeCapacity = (price: RawPrice): boolean =>
	price.quantity === undefined || (typeof price.quantity === 'number' && Number.isFinite(price.quantity) && price.quantity >= 1)

const cheapestEntry = (
	prices: RawPrice[],
	tariff: string,
	travelClass: string,
	requireBikeCapacity = false,
): { cents: number, name: string | null } | null => {
	let best: { cents: number, name: string | null } | null = null
	for (const price of prices) {
		if (!isPublicAvailable(price, travelClass, tariff)) {
			continue
		}
		if (requireBikeCapacity && !hasBikeCapacity(price)) {
			continue
		}
		const amount = price.price as number
		const name = typeof price.name === 'string' && price.name.trim().length > 0 ? price.name.trim() : null
		if (best === null || amount < best.cents) {
			best = { cents: amount, name }
		}
	}
	return best
}

const cheapestAdultTariff = (
	prices: RawPrice[],
	travelClass: string,
): { cents: number, tariff: 'superpreis' | 'standard', name: string | null } | null => {
	const superpreis = cheapestEntry(prices, 'superpreis', travelClass)
	const standard = cheapestEntry(prices, 'standard', travelClass)
	if (superpreis && (!standard || superpreis.cents <= standard.cents)) {
		return { cents: superpreis.cents, tariff: 'superpreis', name: superpreis.name }
	}
	return standard ? { cents: standard.cents, tariff: 'standard', name: standard.name } : null
}

export const quoteClass = (
	prices: RawPrice[],
	options: FareOptions,
	travelClass: string,
): WestbahnClassQuote | null => {
	const travellers = party(options)
	if (!travellers) {
		return null
	}
	const adult = cheapestAdultTariff(prices, travelClass)
	if (!adult) {
		return null
	}
	const child = travellers.children > 0 ? cheapestEntry(prices, 'child', travelClass) : { cents: 0, name: null }
	const bike = options.bikeCarriage ? cheapestEntry(prices, 'bike', travelClass, true) : { cents: 0, name: null }
	if (!child || !bike) {
		return null
	}
	return {
		price: Number(((adult.cents * travellers.adults + child.cents * travellers.children + bike.cents) / 100).toFixed(2)),
		tariff: adult.tariff,
		tariffName: adult.name,
	}
}

export const total = (prices: RawPrice[], options: FareOptions, travelClass: string): number | null =>
	quoteClass(prices, options, travelClass)?.price ?? null
