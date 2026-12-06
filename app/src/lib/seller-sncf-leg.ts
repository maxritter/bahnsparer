// The single train of one SNCF Connect proposal, read into a normalized leg.
// The travel id, the train step and the proposal summary must all agree.

import type { SncfNormalizedLeg } from './seller-sncf.js'
import { boundedText, objectValue, stringValue, trainNumber } from './seller-sncf-json.js'

type JsonObject = Record<string, unknown>

const TRAVEL_ID = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})_(.+)$/
const CLOCK_TIME = /^\d{2}:\d{2}$/

interface TrainLabels {
	originLabel: string
	destinationLabel: string
	departureTime: string
	arrivalTime: string
	category: string
	number: string
}

const addDay = (isoDay: string, days: number): string | null => {
	const parsed = Date.parse(`${isoDay}T00:00:00Z`)
	if (!Number.isFinite(parsed)) {
		return null
	}
	return new Date(parsed + days * 86_400_000).toISOString().slice(0, 10)
}

const isClockTime = (value: string | null): value is string => value !== null && CLOCK_TIME.test(value)

/** The travel id's parts and the timeline's only train step. */
const singleTrain = (proposal: JsonObject): { match: RegExpExecArray, train: JsonObject } | null => {
	const travelId = stringValue(proposal.travelId)
	const match = travelId ? TRAVEL_ID.exec(travelId) : null
	const timeline = objectValue(proposal.globalTimeline)
	if (!match || !timeline || !Array.isArray(timeline.steps)) {
		return null
	}
	const trainSteps = timeline.steps
		.map(step => objectValue(objectValue(step)?.train))
		.filter((step): step is JsonObject => step !== null)
	const train = trainSteps.length === 1 ? trainSteps[0] : undefined
	return train ? { match, train } : null
}

const trainLabels = (train: JsonObject): TrainLabels | null => {
	const departure = objectValue(train.departure)
	const arrival = objectValue(train.arrival)
	const transporter = objectValue(train.transporter)
	const originLabel = boundedText(stringValue(departure?.stationLabel))
	const destinationLabel = boundedText(stringValue(arrival?.stationLabel))
	const departureTime = stringValue(departure?.timeLabel)
	const arrivalTime = stringValue(arrival?.timeLabel)
	const category = boundedText(stringValue(transporter?.description), 60)
	const number = trainNumber(transporter?.number)
	if (!originLabel || !destinationLabel || !category) {
		return null
	}
	if (!number || !isClockTime(departureTime) || !isClockTime(arrivalTime)) {
		return null
	}
	return { originLabel, destinationLabel, departureTime, arrivalTime, category, number }
}

const travelIdMatches = (match: RegExpExecArray, labels: TrainLabels): boolean =>
	match[2] === labels.departureTime &&
	match[3]?.split(',').map(value => value.trim()).includes(labels.number) === true

/** The proposal's own summary must name the same stations and times as its train. */
const summaryMatches = (proposal: JsonObject, labels: TrainLabels): boolean => {
	const departure = objectValue(proposal.departure)
	const arrival = objectValue(proposal.arrival)
	if (stringValue(departure?.originStationLabel) !== labels.originLabel ||
		stringValue(departure?.timeLabel) !== labels.departureTime) {
		return false
	}
	return stringValue(arrival?.destinationStationLabel) === labels.destinationLabel &&
		stringValue(arrival?.timeLabel) === labels.arrivalTime
}

export const parsedLeg = (proposal: JsonObject): SncfNormalizedLeg | null => {
	const timeline = singleTrain(proposal)
	const labels = timeline && trainLabels(timeline.train)
	const departureDay = timeline?.match[1]
	if (!timeline || !labels || !departureDay || !travelIdMatches(timeline.match, labels)) {
		return null
	}
	const arrivalDay = labels.arrivalTime < labels.departureTime ? addDay(departureDay, 1) : departureDay
	if (!arrivalDay || !summaryMatches(proposal, labels)) {
		return null
	}
	return {
		originLabel: labels.originLabel,
		destinationLabel: labels.destinationLabel,
		departureDay,
		departureTime: labels.departureTime,
		arrivalDay,
		arrivalTime: labels.arrivalTime,
		trainCategory: labels.category,
		trainNumber: labels.number,
	}
}
