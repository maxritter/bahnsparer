import { bookedJourneyLegs, type TrackedJourney } from './journeys.js'
import { normalizedEva, normalizedStation, normalizedTime } from './db-account-import-values.js'

const stationFingerprint = (eva: string | null, name: string): string =>
	eva ? `eva:${normalizedEva(eva)}` : `name:${normalizedStation(name)}`

const trainNumberFingerprint = (number: string | null): string => {
	if (!number) {
		return '-'
	}
	const compact = number.toLowerCase().replaceAll(/\s+/g, '')
	return compact.replace(/^0+(?=\d)/, '')
}

/** Stable schedule identity shared by local, ordered, and saved journeys. */
export const journeyFingerprint = (journey: TrackedJourney): string => {
	const booked = bookedJourneyLegs(journey)
	if (booked.length === 0) {
		return 'db-v2:invalid'
	}
	const legs = booked.map(leg => [
		stationFingerprint(leg.fromExtId, leg.from),
		stationFingerprint(leg.toExtId, leg.to),
		normalizedTime(leg.departure),
		normalizedTime(leg.arrival),
		normalizedStation(leg.category ?? '-'),
		trainNumberFingerprint(leg.number),
	].join('|'))
	return `db-v2|${legs.join('||')}`
}
