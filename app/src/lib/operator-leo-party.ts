// Map a Bahnsparer party onto Leo Express's passenger tariffs.

import type { FareOptions, Traveller, TravellerType } from './types.js'

const FIXED_TYPES: Partial<Record<TravellerType, string>> = {
	ERWACHSENER: 'adult',
	SENIOR: 'senior',
	KIND: 'child6',
}

const validChildAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 6 && age <= 14)

const youthType = (age: number): string | null => {
	if (!Number.isInteger(age)) {
		return null
	}
	if (age >= 15 && age <= 17) {
		return 'child6'
	}
	if (age >= 18 && age <= 25) {
		return 'student'
	}
	return age === 26 ? 'adult' : null
}

const leoType = (traveller: Traveller): string | null => {
	if (traveller.type === 'KIND') {
		return validChildAge(traveller.age) ? 'child6' : null
	}
	const fixed = FIXED_TYPES[traveller.type]
	if (fixed) {
		return fixed
	}
	if (traveller.type !== 'JUGENDLICHER' || traveller.age === undefined) {
		return null
	}
	return youthType(traveller.age)
}

export const persons = (options: FareOptions): Array<{ name: string, cards: never[] }> | null => {
	const mapped: Array<{ name: string, cards: never[] }> = []
	for (const traveller of options.travellers) {
		const name = leoType(traveller)
		if (!name) {
			return null
		}
		mapped.push({ name, cards: [] })
	}
	return mapped.length > 0 ? mapped : null
}

export const encodedPersons = (options: FareOptions): string => {
	const counts: Record<string, number> = {}
	for (const traveller of options.travellers) {
		const name = leoType(traveller)
		if (name) {
			counts[name] = (counts[name] ?? 0) + 1
		}
	}
	return JSON.stringify(Object.entries(counts).map(([name, count]) => ({
		[name]: [], combine: 1, count, parentTariffs: null,
	})))
}
