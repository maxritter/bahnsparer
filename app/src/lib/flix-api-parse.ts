import type { FlixCapacity, FlixDay, FlixTrip } from './flix-api.js'
import { isFlixTrainBrand } from './flix-train-match.js'

interface RawStation {
	id?: string
	name?: string
	is_train?: boolean
}

interface RawEndpoint {
	date?: string
	station_id?: string
}

interface RawLeg {
	means_of_transport?: string
	brand_id?: string
	is_marketplace?: boolean
	departure?: RawEndpoint
	arrival?: RawEndpoint
	train_number?: string | number | null
	amenities?: unknown
}

interface RawBrand {
	name?: string
	type?: string
}

interface RawResult {
	uid?: string
	status?: string
	departure?: RawEndpoint
	arrival?: RawEndpoint
	price?: {
		total?: number
		total_with_platform_fee?: number
	}
	available?: {
		seats?: unknown
		bike_slots?: unknown
	}
	remaining?: {
		capacity?: unknown
	}
	restrictions?: {
		bikes_allowed?: unknown
	}
	legs?: RawLeg[]
}

export interface RawSearch {
	platform_fee_in_price_required?: boolean
	stations?: Record<string, RawStation>
	brands?: Record<string, RawBrand>
	trips?: Array<{ results?: Record<string, RawResult> }>
}

/**
 * True when every leg is a train and the itinerary can be booked.
 *
 * Measured on one Berlin->Koeln day: 26 bus-only, 10 train+bus, 9 train-only,
 * 10 train+train and 2 bus+train. Without this the cheapest "result" of the day
 * is a ten-hour coach, presented beside an ICE as if the two were alternatives.
 */
const isBookableTrain = (result: RawResult): boolean => {
	const legs = result.legs ?? []
	if (legs.length === 0) {
		return false
	}
	if (result.status !== 'available') {
		return false
	}
	// for...of, not Array.prototype.every: a malformed `legs` string is
	// iterated per character and rejected instead of throwing, so one bad
	// itinerary does not lose the other trains of the day.
	for (const leg of legs) {
		if (leg.means_of_transport !== 'train') {
			return false
		}
	}
	return true
}

const parseInstant = (value: string | undefined): number =>
	value ? new Date(value).getTime() : Number.NaN

type SearchContext = {
	feeIncluded: boolean
	stations: Record<string, RawStation>
	brands: Record<string, RawBrand>
}

const stationName = (stations: Record<string, RawStation>, id: string | undefined): string =>
	(id && stations[id]?.name) || ''

const operatorsOf = (brands: Record<string, RawBrand>, legs: RawLeg[]): string[] => {
	const names: string[] = []
	for (const leg of legs) {
		const name = leg.brand_id ? brands[leg.brand_id]?.name : undefined
		if (name && !names.includes(name)) {
			names.push(name)
		}
	}
	return names
}

type Priced = { price: number, fare: number }

const pricedResult = (result: RawResult, feeIncluded: boolean): Priced | null => {
	const fare = result.price?.total
	const withFee = result.price?.total_with_platform_fee
	const price = feeIncluded ? withFee : fare
	if (typeof price !== 'number' || typeof fare !== 'number' ||
		!Number.isFinite(price) || !Number.isFinite(fare) || price < 0 || fare < 0) {
		return null
	}
	return { price, fare }
}

type Timed = { departure: string, arrival: string, durationMs: number }

const timedResult = (result: RawResult): Timed | null => {
	const departure = result.departure?.date
	const arrival = result.arrival?.date
	if (!departure || !arrival) {
		return null
	}
	const durationMs = parseInstant(arrival) - parseInstant(departure)
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return null
	}
	return { departure, arrival, durationMs }
}

const nonNegativeInt = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined

const CAPACITY_VALUES = new Set<FlixCapacity>(['low', 'medium', 'high'])

const capacityOf = (value: unknown): FlixCapacity | undefined => {
	if (typeof value !== 'string') {
		return undefined
	}
	const normalized = value.trim().toLowerCase() as FlixCapacity
	return CAPACITY_VALUES.has(normalized) ? normalized : undefined
}

const amenitiesOf = (legs: RawLeg[]): string[] | undefined => {
	const seen = new Set<string>()
	const codes: string[] = []
	for (const leg of legs) {
		if (!Array.isArray(leg.amenities)) {
			continue
		}
		for (const item of leg.amenities) {
			if (typeof item !== 'string') {
				continue
			}
			const code = item.trim()
			if (code && !seen.has(code)) {
				seen.add(code)
				codes.push(code)
			}
		}
	}
	return codes.length > 0 ? codes : undefined
}

const isOwnFlixTrainLeg = (leg: RawLeg | undefined, context: SearchContext): boolean => {
	const brand = leg?.brand_id ? context.brands[leg.brand_id] : undefined
	return Boolean(brand?.name && brand.type === 'core' && isFlixTrainBrand(brand.name) && leg?.is_marketplace === false)
}

const matchesEndpoint = (outer?: RawEndpoint, leg?: RawEndpoint): boolean =>
	!!outer?.station_id && outer.station_id === leg?.station_id &&
	parseInstant(outer.date) === parseInstant(leg.date)

const directFlixIdentity = (result: RawResult, context: SearchContext): FlixTrip['flixTrain'] => {
	const leg = result.legs?.length === 1 ? result.legs[0] : undefined
	if (!isOwnFlixTrainLeg(leg, context) || !matchesEndpoint(result.departure, leg?.departure) ||
		!matchesEndpoint(result.arrival, leg?.arrival) ||
		context.stations[result.departure?.station_id ?? '']?.is_train !== true ||
		context.stations[result.arrival?.station_id ?? '']?.is_train !== true) {
		return undefined
	}
	const trainNumber = leg?.train_number == null ? null : String(leg.train_number)
	return trainNumber === null || /^\d+$/.test(trainNumber) ? { trainNumber } : undefined
}

const parseTrip = (result: RawResult, context: SearchContext): FlixTrip | null => {
	if (!isBookableTrain(result)) {
		return null
	}
	const priced = pricedResult(result, context.feeIncluded)
	const timed = priced && timedResult(result)
	if (!priced || !timed) {
		return null
	}
	const legs = result.legs ?? []
	const flixTrain = directFlixIdentity(result, context)
	const availableSeats = nonNegativeInt(result.available?.seats)
	const availableBikeSlots = nonNegativeInt(result.available?.bike_slots)
	const capacity = capacityOf(result.remaining?.capacity)
	const bikesAllowed = typeof result.restrictions?.bikes_allowed === 'boolean'
		? result.restrictions.bikes_allowed
		: undefined
	const amenities = amenitiesOf(legs)
	const seatIncluded = legs.length > 0 && legs.every(leg => isOwnFlixTrainLeg(leg, context)) ? true : undefined
	const includesRegionalPartner = legs.some(leg => !isOwnFlixTrainLeg(leg, context)) ? true : undefined
	return {
		id: result.uid ?? `${timed.departure}:${priced.price}`,
		...timed,
		...priced,
		changes: legs.length - 1,
		departureStation: stationName(context.stations, result.departure?.station_id),
		arrivalStation: stationName(context.stations, result.arrival?.station_id),
		departureStopId: result.departure?.station_id ?? '',
		arrivalStopId: result.arrival?.station_id ?? '',
		operators: operatorsOf(context.brands, legs),
		...(availableSeats !== undefined && { availableSeats }),
		...(availableBikeSlots !== undefined && { availableBikeSlots }),
		...(capacity !== undefined && { capacity }),
		...(bikesAllowed !== undefined && { bikesAllowed }),
		...(amenities !== undefined && { amenities }),
		...(seatIncluded && { seatIncluded }),
		...(flixTrain && { flixTrain }),
		...(includesRegionalPartner && { includesRegionalPartner }),
	}
}

const lowestPrice = (trips: FlixTrip[]): number | null =>
	trips.reduce<number | null>((cheapest, trip) => (cheapest === null || trip.price < cheapest ? trip.price : cheapest), null)

/** Bookable train-only itineraries of one search, ordered by departure. */
export const parseFlixTrainDay = (data: RawSearch): FlixDay => {
	// Flix decides per response whether its booking fee is part of the
	// price the traveller pays. Reading the flag rather than always
	// preferring one field is what keeps the figure honest in both cases.
	const context: SearchContext = {
		feeIncluded: data.platform_fee_in_price_required === true,
		stations: data.stations ?? {},
		brands: data.brands ?? {},
	}
	const trips: FlixTrip[] = []
	for (const trip of data.trips ?? []) {
		for (const result of Object.values(trip.results ?? {})) {
			const parsed = parseTrip(result, context)
			if (parsed) {
				trips.push(parsed)
			}
		}
	}
	trips.sort((a, b) => parseInstant(a.departure) - parseInstant(b.departure))
	return { trips, cheapest: lowestPrice(trips) }
}
