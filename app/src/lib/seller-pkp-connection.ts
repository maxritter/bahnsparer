import { sellerItinerariesMatch, type SellerItinerary, type SellerItineraryLeg } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type { PkpSellerProviderOptions } from './seller-pkp.js'
import {
	ISO_INSTANT, LOCAL_DATE_TIME, integer, localDateTimeFields, objectValue, stringArray, stringValue,
} from './seller-pkp-values.js'

export interface ExactSegment {
	trainNumber: number
	trainCategory: string
	departureLocal: string
	arrivalLocal: string
	originUic: number
	destinationUic: number
	remarks: readonly string[]
}

export interface ExactConnection {
	itinerary: SellerItinerary
	segments: readonly ExactSegment[]
	connectionKey: string
}

const offsetMinutes = (reference: string): number | null => {
	const match = /(Z|([+-])(\d{2}):(\d{2}))$/.exec(reference)
	if (!match) {
		return null
	}
	if (match[1] === 'Z') {
		return 0
	}
	if (!match[2] || !match[3] || !match[4]) {
		return null
	}
	const value = Number(match[3]) * 60 + Number(match[4])
	return match[2] === '+' ? value : -value
}

const returnedInstant = (value: unknown, reference: string | null): string | null => {
	const raw = stringValue(value)
	if (!raw || !reference || !ISO_INSTANT.test(reference)) {
		return null
	}
	const match = LOCAL_DATE_TIME.exec(raw)
	const offset = offsetMinutes(reference)
	if (!match || offset === null) {
		return null
	}
	const { year, month, day, hour, minute, second } = localDateTimeFields(match)
	const milliseconds = Date.UTC(year, month - 1, day, hour, minute, second) - offset * 60_000
	if (!Number.isSafeInteger(milliseconds)) {
		return null
	}
	const parsed = new Date(milliseconds)
	return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

type RequestedLeg = SellerQuoteRequest['itinerary']['legs'][number]

/** The fields PKP returns for one train of a connection, all present and well-formed. */
interface ReturnedTrain {
	originCode: number
	destinationCode: number
	trainNumber: number
	category: string
	departureLocal: string
	arrivalLocal: string
	departure: string
	arrival: string
	remarks: readonly string[]
}

const returnedCodes = (leg: Record<string, unknown>): Pick<
	ReturnedTrain, 'originCode' | 'destinationCode' | 'trainNumber'
> | null => {
	const originCode = integer(leg.stacjaWyjazdu)
	const destinationCode = integer(leg.stacjaPrzyjazdu)
	const trainNumber = integer(leg.nrPociagu)
	if (originCode === null || destinationCode === null || trainNumber === null) {
		return null
	}
	return { originCode, destinationCode, trainNumber }
}

const returnedLocalTimes = (leg: Record<string, unknown>): Pick<
	ReturnedTrain, 'category' | 'departureLocal' | 'arrivalLocal' | 'remarks'
> | null => {
	const category = stringValue(leg.kategoriaPociagu)
	const departureLocal = stringValue(leg.dataWyjazdu)
	const arrivalLocal = stringValue(leg.dataPrzyjazdu)
	const remarks = stringArray(leg.uwagi)
	if (!category || !departureLocal || !arrivalLocal || !remarks) {
		return null
	}
	return { category, departureLocal, arrivalLocal, remarks }
}

const returnedTrain = (leg: Record<string, unknown>, requested: RequestedLeg): ReturnedTrain | null => {
	const codes = returnedCodes(leg)
	const local = returnedLocalTimes(leg)
	const departure = returnedInstant(leg.dataWyjazdu, requested.departure)
	const arrival = returnedInstant(leg.dataPrzyjazdu, requested.arrival)
	if (!codes || !local || !departure || !arrival) {
		return null
	}
	return { ...codes, ...local, departure, arrival }
}

interface ExactLeg {
	itineraryLeg: SellerItineraryLeg
	segment: ExactSegment
	keySegment: string
}

interface LegPosition {
	first: boolean
	last: boolean
}

const exactLeg = (
	value: unknown,
	requested: RequestedLeg | undefined,
	position: LegPosition,
	options: PkpSellerProviderOptions,
): ExactLeg | null => {
	const leg = objectValue(value)
	if (!leg || !requested?.origin || !requested.destination) {
		return null
	}
	const train = returnedTrain(leg, requested)
	const requestOrigin = options.resolveRequestStation(requested.origin)
	const requestDestination = options.resolveRequestStation(requested.destination)
	if (!train || !requestOrigin || !requestDestination) {
		return null
	}
	// Comparing a journey somebody else planned means every station has to be
	// named back; only PKP's own discovery may take its ends on trust, and it
	// says so through `trustRequestedEndpoints`.
	const trusted = options.trustRequestedEndpoints === true
	const origin = trusted && position.first
		? requested.origin
		: options.resolveReturnedStation(train.originCode)
	const destination = trusted && position.last
		? requested.destination
		: options.resolveReturnedStation(train.destinationCode)
	if (!origin || !destination) {
		return null
	}
	return {
		itineraryLeg: {
			mode: 'rail', origin, destination, departure: train.departure, arrival: train.arrival,
			trainCategory: train.category, trainNumber: String(train.trainNumber),
		},
		segment: {
			trainNumber: train.trainNumber,
			trainCategory: train.category,
			departureLocal: train.departureLocal,
			arrivalLocal: train.arrivalLocal,
			originUic: requestOrigin.uicCode,
			destinationUic: requestDestination.uicCode,
			remarks: train.remarks,
		},
		keySegment: `${train.trainNumber}_${train.originCode}`,
	}
}

const exactLegs = (
	trains: readonly unknown[],
	request: SellerQuoteRequest,
	options: PkpSellerProviderOptions,
): ExactLeg[] | null => {
	const legs: ExactLeg[] = []
	for (const [index, value] of trains.entries()) {
		const position = { first: index === 0, last: index === trains.length - 1 }
		const leg = exactLeg(value, request.itinerary.legs[index], position, options)
		if (!leg) {
			return null
		}
		legs.push(leg)
	}
	return legs
}

/** The returned connection when it reproduces the requested itinerary exactly. */
export const exactConnection = (
	value: unknown,
	request: SellerQuoteRequest,
	options: PkpSellerProviderOptions,
): ExactConnection | null => {
	const raw = objectValue(value)
	if (!raw || !Array.isArray(raw.pociagi) || raw.pociagi.length !== request.itinerary.legs.length) {
		return null
	}
	const legs = exactLegs(raw.pociagi, request, options)
	const departureLocal = stringValue(raw.dataWyjazdu)
	const arrivalLocal = stringValue(raw.dataPrzyjazdu)
	const connectionId = integer(raw.idPolaczenia)
	if (!legs || !departureLocal || !arrivalLocal || connectionId === null) {
		return null
	}
	const itinerary = { legs: legs.map(leg => leg.itineraryLeg) }
	const keySegments = legs.map(leg => leg.keySegment).join('|')
	const connectionKey = `${departureLocal}_${arrivalLocal}_${connectionId}_${keySegments}`
	return sellerItinerariesMatch(itinerary, request.itinerary)
		? { itinerary, segments: legs.map(leg => leg.segment), connectionKey }
		: null
}
