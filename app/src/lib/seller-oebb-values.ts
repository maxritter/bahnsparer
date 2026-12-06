import type { SellerFareTerms, SellerProviderFailure } from './seller-quotes.js'
import type { OebbExactFareContext, OebbExactLegEvidence, OebbStationRecord } from './seller-oebb.js'

export const OEBB_SELLER_ID = 'oebb'
export const OEBB_NAME = '\u00d6BB'

const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export const SAFE_TEXT = /^[^<>\u0000-\u001f]{1,180}$/
export const CONNECTION_ID = /^[a-f0-9]{64}$/i
export const FARE_ID = /^[a-f0-9]{32}$/i
export const INVALID_RESPONSE = 'invalid-response'
export const INCOMPLETE_RESPONSE = 'incomplete-response'

export type Flexibility = 'NON-FLEX' | 'FLEX'

type LegSchedule = Pick<OebbExactLegEvidence, 'departure' | 'arrival' | 'trainCategory' | 'trainNumber'>
type TrainName = Pick<OebbExactLegEvidence, 'trainCategory' | 'trainNumber'>

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const positive = (value: number | null): value is number => value !== null && value > 0

/** The array itself, or an empty list for anything that is not an array. */
export const arrayValue = (value: unknown): unknown[] => Array.isArray(value) ? value : []

/** Every array item as an object (null where it is none), or an empty list. */
export const objectArray = (value: unknown): (Record<string, unknown> | null)[] =>
	arrayValue(value).map(objectValue)

export const emptyArray = (value: unknown): boolean => Array.isArray(value) && value.length === 0

export const isPresent = <T>(value: T | null): value is T => value !== null

export const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

export const validInstant = (value: string): boolean =>
	ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

/** Two valid instants, the arrival strictly after the departure. */
export const orderedInstants = (departure: string, arrival: string): boolean =>
	validInstant(departure) && validInstant(arrival) && Date.parse(arrival) > Date.parse(departure)

export const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

/** The normalized ride name the shop prints for one train, e.g. "rj63". */
export const rideName = (train: TrainName): string => normalizedTrain(`${train.trainCategory}${train.trainNumber}`)

export const localApiInstant = (instant: string): string | null => {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(instant)
	return match ? `${match[1]}.000` : null
}

export const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

export const failureValue = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerProviderFailure => ({ code, retryable, message: null })

export const english = (value: unknown): string | null => stringValue(objectValue(value)?.en)

/** The English text of a localized value, or an empty string. */
export const englishText = (value: unknown): string => english(value) ?? ''

const positiveInteger = (value: number): boolean => Number.isSafeInteger(value) && value > 0

const coordinate = (value: number, limit: number): boolean =>
	Number.isSafeInteger(value) && Math.abs(value) <= limit

const optionalSafeText = (value: string): boolean => value === '' || SAFE_TEXT.test(value)

export const validStation = (value: OebbStationRecord | null): value is OebbStationRecord => {
	if (!value || !positiveInteger(value.searchNumber) || !positiveInteger(value.eva)) {
		return false
	}
	if (!coordinate(value.latitude, 90_000_000) || !coordinate(value.longitude, 180_000_000)) {
		return false
	}
	const named = value.name !== '' || value.meta !== ''
	return [value.name, value.meta].every(optionalSafeText) && named
}

export const sameTrain = (left: TrainName, right: TrainName): boolean =>
	normalizedTrain(left.trainCategory) === normalizedTrain(right.trainCategory) &&
	left.trainNumber === right.trainNumber

/** Whether a returned leg runs the requested train at the requested local times. */
export const sameScheduledTrain = (leg: LegSchedule, contextLeg: OebbExactFareContext['leg']): boolean =>
	leg.departure === localApiInstant(contextLeg.departure) &&
	leg.arrival === localApiInstant(contextLeg.arrival) &&
	sameTrain(leg, contextLeg)

export const sameEndpoints = (
	leg: OebbExactLegEvidence,
	originEva: number,
	destinationEva: number,
): boolean => leg.originEva === originEva && leg.destinationEva === destinationEva

export const property = (
	value: unknown,
	type: 'CANCELABILITY' | 'VALIDITY' | 'RIDES' | 'NOTE',
): Record<string, unknown> | null => {
	const matches = objectArray(value).filter((item): item is Record<string, unknown> => item?.type === type)
	return matches.length === 1 ? matches[0] ?? null : null
}

const mentionsClock = (value: string, clock: string): boolean => {
	const [hours, minutes] = clock.split(':')
	return Boolean(hours && minutes && (value.includes(clock) || value.includes(`${Number(hours)}:${minutes}`)))
}

/** Whether a VALIDITY property names the leg's departure and arrival clock times. */
export const validityNamesTimes = (validity: Record<string, unknown>, leg: OebbExactLegEvidence): boolean => {
	const text = englishText(validity.text)
	return mentionsClock(text, leg.departure.slice(11, 16)) && mentionsClock(text, leg.arrival.slice(11, 16))
}

/** Neither OEBB fare includes a seat or local transit. */
const EXCLUDED_EXTRAS = { seatReservation: 'not-included', localTransit: 'not-included' } as const

export const nonFlexTerms = (): SellerFareTerms => ({
	trainBinding: 'bound', validity: { kind: 'itinerary' },
	refund: 'not-permitted', exchange: 'not-permitted',
	...EXCLUDED_EXTRAS,
})

export const flexTerms = (): SellerFareTerms => ({
	trainBinding: 'unbound', validity: { kind: 'period', days: 2 },
	refund: 'permitted-free', exchange: 'permitted-free',
	...EXCLUDED_EXTRAS,
})

export const titleKey = (value: Record<string, unknown>): string => normalizedTrain(englishText(value.title))

export const textKey = (value: Record<string, unknown>): string => normalizedTrain(englishText(value.text))

export const singlePassenger = (value: unknown, passengerId: number): boolean =>
	Array.isArray(value) && value.length === 1 && value[0] === passengerId
