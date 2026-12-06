import type { OebbExactFareContext, OebbExactLegEvidence } from './seller-oebb.js'
import {
	CONNECTION_ID, arrayValue, integer, isPresent, objectValue, sameScheduledTrain,
	sameTrain, stringValue,
} from './seller-oebb-values.js'

export interface ExactConnection {
	id: string
	leg: OebbExactLegEvidence
}

type LegSchedule = Pick<OebbExactLegEvidence, 'departure' | 'arrival' | 'trainCategory' | 'trainNumber'>

/** One returned journey section with its stops' EVA numbers as the shop sent them. */
interface ReturnedSection extends LegSchedule {
	originEsn: number | null
	destinationEsn: number | null
}

const MAX_SECTIONS = 6

const returnedSection = (value: unknown): ReturnedSection | null => {
	const raw = objectValue(value)
	const from = objectValue(raw?.from)
	const to = objectValue(raw?.to)
	const category = objectValue(raw?.category)
	if (raw?.type !== 'journey' || !from || !to || category?.train !== true) {
		return null
	}
	const departure = stringValue(from.departure)
	const arrival = stringValue(to.arrival)
	const trainCategory = stringValue(category.name)
	const trainNumber = stringValue(category.number)
	if (!departure || !arrival || !trainCategory || !trainNumber) {
		return null
	}
	return {
		originEsn: integer(from.esn), destinationEsn: integer(to.esn),
		departure, arrival, trainCategory, trainNumber,
	}
}

const legEvidence = (schedule: LegSchedule, context: OebbExactFareContext): OebbExactLegEvidence => ({
	originEva: context.leg.origin.eva,
	destinationEva: context.leg.destination.eva,
	departure: schedule.departure,
	arrival: schedule.arrival,
	trainCategory: schedule.trainCategory,
	trainNumber: schedule.trainNumber,
})

const sectionSpansLeg = (
	first: ReturnedSection,
	last: ReturnedSection,
	context: OebbExactFareContext,
): boolean =>
	first.originEsn === context.leg.origin.eva && last.destinationEsn === context.leg.destination.eva &&
	sameScheduledTrain({ ...first, arrival: last.arrival }, context.leg)

/** The single section of a direct leg, or null when it is not exactly the requested train. */
export const exactReturnedLeg = (
	value: unknown,
	context: OebbExactFareContext,
): OebbExactLegEvidence | null => {
	const section = returnedSection(value)
	return section && sectionSpansLeg(section, section, context) ? legEvidence(section, context) : null
}

const knownStops = (section: ReturnedSection): boolean =>
	section.originEsn !== null && section.destinationEsn !== null

const sameTrainSection = (value: unknown, context: OebbExactFareContext): ReturnedSection | null => {
	const section = returnedSection(value)
	return section && knownStops(section) && sameTrain(section, context.leg) ? section : null
}

const sectionsChained = (sections: readonly ReturnedSection[]): boolean =>
	sections.slice(1).every((current, index) => {
		const previous = sections[index]
		return previous?.destinationEsn === current.originEsn && previous.arrival <= current.departure
	})

/** One train split into several sections by the shop, joined back into the requested leg. */
const multiSectionLeg = (
	values: readonly unknown[],
	context: OebbExactFareContext,
): OebbExactLegEvidence | null => {
	const sections = values.map(value => sameTrainSection(value, context))
	if (!sections.every(isPresent)) {
		return null
	}
	const first = sections[0]
	const last = sections.at(-1)
	if (!first || !last || !sectionSpansLeg(first, last, context) || !sectionsChained(sections)) {
		return null
	}
	return legEvidence({ ...first, arrival: last.arrival }, context)
}

export const exactReturnedLegs = (
	values: readonly unknown[],
	context: OebbExactFareContext,
): OebbExactLegEvidence | null => {
	if (values.length === 0 || values.length > MAX_SECTIONS) {
		return null
	}
	return values.length === 1 ? exactReturnedLeg(values[0], context) : multiSectionLeg(values, context)
}

const stopMatches = (
	stop: Record<string, unknown> | null,
	eva: number,
	time: { field: 'departure' | 'arrival', value: string },
): boolean => integer(stop?.esn) === eva && stringValue(stop?.[time.field]) === time.value

export const exactConnection = (
	value: unknown,
	context: OebbExactFareContext,
): ExactConnection | null => {
	const raw = objectValue(value)
	const id = stringValue(raw?.id)
	const leg = exactReturnedLegs(arrayValue(raw?.sections), context)
	if (!id || !CONNECTION_ID.test(id) || raw?.switches !== 0 || !leg) {
		return null
	}
	const departs = stopMatches(objectValue(raw.from), context.origin.eva, { field: 'departure', value: leg.departure })
	const arrives = stopMatches(objectValue(raw.to), context.destination.eva, { field: 'arrival', value: leg.arrival })
	return departs && arrives ? { id, leg } : null
}
