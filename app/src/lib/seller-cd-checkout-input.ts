export const CD_ORIGIN = 'https://www.cd.cz'
export const CD_BASE_PATH = '/en/spojeni-a-jizdenka/'
export const CD_ENTRY_URL = `${CD_ORIGIN}${CD_BASE_PATH}`
export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const SAFE_TEXT = /^[^<>\u0000-\u001f]{1,180}$/
export const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export const CD_PROVIDER_ID = /^\d{7}$/
export const CD_EMPTY_CART_COUNTERS = [
	'0', '0items0czk', '00items0czk',
	'0,0items0czk', '0,00items0czk', '0.0items0czk', '0.00items0czk',
] as const

export interface CdWebLeg {
	originId: string
	destinationId: string
	originKey: number
	destinationKey: number
	originNames: readonly string[]
	destinationNames: readonly string[]
	departure: string
	arrival: string
	departureDate: string
	arrivalDate: string
	departureTime: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
}

export interface CdWebInput {
	originId: string
	destinationId: string
	originSearchListId: number
	destinationSearchListId: number
	originSearchName: string
	destinationSearchName: string
	isoDay: string
	departureDate: string
	departureTime: string
	priceHellers: number
	legs: readonly CdWebLeg[]
}

export interface CdFareProof {
	fareId: string
	fareName: string
	priceHellers: number
	validityDays: number
	trainBinding: 'bound' | 'unbound'
	refund: 'permitted-free' | 'permitted-with-fee'
	exchange: 'permitted-free' | 'not-permitted'
	localTransit: 'not-included'
}

export type CdWebInputRejection =
	| 'station-id' | 'first-leg' | 'departure' | 'leg-count' | 'class' | 'day' | 'price'
	| 'leg-mode' | 'leg-station' | 'leg-station-id' | 'station-key' | 'leg-time'
	| 'train-category' | 'train-number' | 'endpoints'

export type CdWebInputCheck =
	| { input: CdWebInput, rejection: null }
	| { input: null, rejection: CdWebInputRejection }

/** A checked part of the web input, or the first reason it is rejected. */
export type CdChecked<T> = { value: T } | { rejection: CdWebInputRejection }

export interface LocalParts {
	date: string
	time: string
}

export const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

export const localParts = (instant: string | null | undefined): LocalParts | null => {
	if (!instant) {
		return null
	}
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(instant)
	if (!match || !ISO_INSTANT.test(instant)) {
		return null
	}
	return {
		date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`,
		time: `${match[4]}:${match[5]}`,
	}
}
