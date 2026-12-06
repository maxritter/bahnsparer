// SNCF Connect itinerary response read into normalized direct proposals. A
// response with any unreadable proposal is incomplete as a whole.

import type {
	SncfConnectItineraryRequest, SncfNormalizedProposal, SncfSearchResult,
} from './seller-sncf.js'
import { classFares } from './seller-sncf-fare.js'
import { parsedLeg } from './seller-sncf-leg.js'
import {
	booleanValue, boundedText, failure, integer, isAbsent, objectValue, stringValue,
} from './seller-sncf-json.js'

const INCOMPLETE_RESPONSE = 'incomplete-response'
const INVALID_RESPONSE = 'invalid-response'

const parsedProposal = (value: unknown): SncfNormalizedProposal | null => {
	const raw = objectValue(value)
	if (!raw) {
		return null
	}
	const proposalId = boundedText(stringValue(raw.id), 180)
	const travelId = boundedText(stringValue(raw.travelId), 180)
	const partyCount = integer(raw.passengersCount)
	const bookable = booleanValue(objectValue(raw.status)?.isBookable)
	const leg = parsedLeg(raw)
	if (!proposalId || !travelId || !leg) {
		return null
	}
	if (bookable === null || partyCount === null || integer(objectValue(raw.quantities)?.TRAVELER) !== partyCount) {
		return null
	}
	const first = classFares(raw, proposalId, leg, 'first')
	const second = classFares(raw, proposalId, leg, 'second')
	return {
		proposalId,
		travelId,
		partyCount,
		bookable,
		legs: [leg],
		fares: [...first.fares, ...second.fares],
		availability: { first: first.status, second: second.status },
	}
}

const stepKind = (value: unknown): 'train' | 'other' | 'invalid' => {
	const step = objectValue(value)
	if (!step) {
		return 'invalid'
	}
	if (isAbsent(step.train)) {
		return 'other'
	}
	return objectValue(step.train) ? 'train' : 'invalid'
}

const proposalDirectness = (value: unknown): 'direct' | 'other' | 'invalid' => {
	const timeline = objectValue(objectValue(value)?.globalTimeline)
	if (!timeline || !Array.isArray(timeline.steps)) {
		return 'invalid'
	}
	const kinds = timeline.steps.map(stepKind)
	if (kinds.includes('invalid')) {
		return 'invalid'
	}
	return kinds.filter(kind => kind === 'train').length === 1 ? 'direct' : 'other'
}

const parsedJson = (body: string): { data: unknown } | null => {
	try {
		return { data: JSON.parse(body) }
	} catch {
		return null
	}
}

export const parseBffResponse = (
	body: string,
	request: SncfConnectItineraryRequest,
): SncfSearchResult => {
	const parsedBody = parsedJson(body)
	if (!parsedBody) {
		return failure(/datadome|captcha|access denied/i.test(body) ? 'challenge' : INVALID_RESPONSE, false)
	}
	const proposals = objectValue(objectValue(objectValue(parsedBody.data)?.longDistance)?.proposals)
	if (!proposals || !Array.isArray(proposals.proposals)) {
		return failure(INVALID_RESPONSE, false)
	}
	const classified = proposals.proposals.map(value => ({ value, directness: proposalDirectness(value) }))
	if (classified.some(value => value.directness === 'invalid')) {
		return failure(INCOMPLETE_RESPONSE, false)
	}
	const parsed = classified
		.filter(value => value.directness === 'direct')
		.map(value => parsedProposal(value.value))
	const complete = parsed.filter((proposal): proposal is SncfNormalizedProposal => proposal !== null)
	if (complete.length !== parsed.length) {
		return failure(INCOMPLETE_RESPONSE, false)
	}
	return {
		kind: 'success',
		proposals: complete,
		evidence: { kind: 'connect-bff', request },
	}
}
