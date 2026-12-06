import { CD_PROVIDER_ID, ISO_INSTANT, SAFE_TEXT, normalizedTrain, type CdWebLeg } from './seller-cd-checkout-input.js'
import { integer, objectValue } from './seller-cd-values.js'

const WEB_DATE = /^\d{1,2}\.\d{1,2}\.\d{4}$/
const WEB_TIME = /^\d{2}:\d{2}$/

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const matching = (pattern: RegExp, value: string | null): value is string => value !== null && pattern.test(value)

export const stringList = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** All values, or null when any is missing. */
export const presentAll = <T>(values: readonly (T | null)[]): T[] | null =>
	values.every((value): value is T => value !== null) ? [...values] : null

const safeNames = (value: unknown): string[] | null => {
	const names = stringList(value)
	return names.length > 0 && names.every(name => SAFE_TEXT.test(name)) ? names : null
}

type LegIds = Pick<CdWebLeg, 'originId' | 'destinationId' | 'originKey' | 'destinationKey'>

const rawLegIds = (leg: Record<string, unknown> | null): LegIds | null => {
	const originId = stringValue(leg?.originId)
	const destinationId = stringValue(leg?.destinationId)
	const originKey = integer(leg?.originKey)
	const destinationKey = integer(leg?.destinationKey)
	if (!matching(CD_PROVIDER_ID, originId) || !matching(CD_PROVIDER_ID, destinationId) || !originKey || !destinationKey) {
		return null
	}
	return { originId, destinationId, originKey, destinationKey }
}

type LegNames = Pick<CdWebLeg, 'originNames' | 'destinationNames'>

const rawLegNames = (leg: Record<string, unknown> | null): LegNames | null => {
	const originNames = safeNames(leg?.originNames)
	const destinationNames = safeNames(leg?.destinationNames)
	return originNames && destinationNames ? { originNames, destinationNames } : null
}

type LegSchedule = Pick<CdWebLeg,
	'departure' | 'arrival' | 'departureDate' | 'arrivalDate' | 'departureTime' | 'arrivalTime'>

const rawLegSchedule = (leg: Record<string, unknown> | null): LegSchedule | null => {
	const departure = stringValue(leg?.departure)
	const arrival = stringValue(leg?.arrival)
	const departureDate = stringValue(leg?.departureDate)
	const arrivalDate = stringValue(leg?.arrivalDate)
	const departureTime = stringValue(leg?.departureTime)
	const arrivalTime = stringValue(leg?.arrivalTime)
	if (!matching(ISO_INSTANT, departure) || !matching(ISO_INSTANT, arrival)) {
		return null
	}
	if (!matching(WEB_DATE, departureDate) || !matching(WEB_DATE, arrivalDate)) {
		return null
	}
	if (!matching(WEB_TIME, departureTime) || !matching(WEB_TIME, arrivalTime)) {
		return null
	}
	return { departure, arrival, departureDate, arrivalDate, departureTime, arrivalTime }
}

const rawLegTrain = (leg: Record<string, unknown> | null): Pick<CdWebLeg, 'trainCategory' | 'trainNumber'> | null => {
	const trainCategory = stringValue(leg?.trainCategory)
	const trainNumber = stringValue(leg?.trainNumber)
	return matching(SAFE_TEXT, trainCategory) && matching(SAFE_TEXT, trainNumber)
		? { trainCategory, trainNumber }
		: null
}

/** A leg a page script reported, or null unless every field is present and well-formed. */
export const rawProofLeg = (value: unknown): CdWebLeg | null => {
	const leg = objectValue(value)
	const ids = rawLegIds(leg)
	const names = rawLegNames(leg)
	const schedule = rawLegSchedule(leg)
	const train = rawLegTrain(leg)
	if (!ids || !names || !schedule || !train) {
		return null
	}
	return { ...ids, ...names, ...schedule, ...train }
}

/** Fields that must be identical between the proven and the expected leg. */
const EXACT_LEG_FIELDS = [
	'originId', 'destinationId', 'originKey', 'destinationKey', 'departure', 'arrival',
	'departureDate', 'arrivalDate', 'departureTime', 'arrivalTime', 'trainNumber',
] as const

export const sameLeg = (left: CdWebLeg, right: CdWebLeg): boolean =>
	EXACT_LEG_FIELDS.every(field => left[field] === right[field]) &&
	normalizedTrain(left.trainCategory) === normalizedTrain(right.trainCategory)
