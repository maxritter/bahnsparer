// Read the segments of one M\u00c1V offer and keep the trains between its ends.

const STATION_CODE = /^\d{9}$/
const RAIL_MODALITY = 100
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

export interface RouteStation {
	code: string
	name: string
}

export interface ParsedSegment {
	origin: RouteStation
	destination: RouteStation
	departure: string
	arrival: string
	category: string | null
	number: string | null
	trainId: string | null
	operatorCode: string | null
	modalityCode: number | null
}

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const validInstant = (value: string): boolean =>
	ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const routeStation = (value: unknown): RouteStation | null => {
	const station = objectValue(value)
	const code = stringValue(station?.code)
	const name = stringValue(station?.name)
	return code && STATION_CODE.test(code) && name ? { code, name } : null
}

const trainKindName = (trainKind: Record<string, unknown> | null): string | null =>
	stringValue(trainKind?.sortName) ?? stringValue(trainKind?.name)

export const timeOf = (value: unknown): string | null => stringValue(objectValue(value)?.time)

const bothValid = (departure: string, arrival: string): boolean =>
	validInstant(departure) && validInstant(arrival)

export const instantPair = (
	departure: string | null,
	arrival: string | null,
): { departure: string, arrival: string } | null =>
	departure !== null && arrival !== null && bothValid(departure, arrival)
		? { departure, arrival }
		: null

const parsedSegment = (value: unknown): ParsedSegment | null => {
	const segment = objectValue(value)
	const train = objectValue(segment?.trainDetails)
	const origin = routeStation(segment?.startStation)
	const destination = routeStation(segment?.destionationStation)
	const times = instantPair(timeOf(segment?.departure), timeOf(segment?.arrival))
	if (!segment || !train || !origin || !destination) {
		return null
	}
	if (!times || Date.parse(times.arrival) < Date.parse(times.departure)) {
		return null
	}
	return {
		origin,
		destination,
		...times,
		category: trainKindName(objectValue(train.trainKind)),
		number: stringValue(train.trainNumber),
		trainId: stringValue(train.trainId),
		operatorCode: stringValue(train.kozlekedesiTarsasagKod),
		modalityCode: integer(objectValue(train.modality)?.code),
	}
}

const chains = (previous: ParsedSegment, current: ParsedSegment): boolean =>
	previous.destination.code === current.origin.code &&
	Date.parse(current.departure) >= Date.parse(previous.arrival)

export const chainedSegments = (values: readonly unknown[]): ParsedSegment[] | null => {
	const segments: ParsedSegment[] = []
	for (const value of values) {
		const segment = parsedSegment(value)
		if (!segment) {
			return null
		}
		segments.push(segment)
	}
	const linked = segments.slice(1).every((current, index) => chains(segments[index], current))
	return linked ? segments : null
}

const trainFields = (segment: ParsedSegment): Array<string | null> =>
	[segment.category, segment.number, segment.trainId]

// M\u00c1V's own placeholder for a link it runs no train on - the city
// transport its ticket includes. It is named by the absence of every
// train identity, not by how long it takes: measured 2026-09-02, the
// Budapest-Nyugati -> Budapest-Keleti link on a Dresden Hbf offer takes
// 35 minutes, and a half-hour cap dropped that whole corridor. A real
// replacement bus carries a modality and is refused below.
const pseudoSegment = (segment: ParsedSegment): boolean =>
	trainFields(segment).every(field => field === null) &&
	segment.operatorCode === null && segment.modalityCode === null

const railTrain = (segment: ParsedSegment): boolean =>
	trainFields(segment).every(field => field !== null) &&
	segment.operatorCode !== null && segment.modalityCode === RAIL_MODALITY

// MAV describes a journey as train segments plus short pseudo segments - the
// local link at either end, or a border hop it names no train for. Measured
// 2026-09-02: Berlin Hbf -> Budapest-Keleti and Dresden Hbf ->
// Budapest-Keleti are both sold that way, and rejecting the whole offer over
// one pseudo segment hid every one of them. The seller has always skipped
// them, so the two halves of the same journey disagreed.
export const railSegments = (segments: readonly ParsedSegment[]): ParsedSegment[] | null => {
	const rail: ParsedSegment[] = []
	for (const segment of segments) {
		if (pseudoSegment(segment)) {
			continue
		}
		if (!railTrain(segment)) {
			return null
		}
		rail.push(segment)
	}
	return rail
}
