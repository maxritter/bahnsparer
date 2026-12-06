import type { RunStop, TrainRun, VendoApi } from './db-vendo.js'
import { indexOfStopByName } from './live-trip.js'
import { resolveJourneyLive } from './journey-resolve.js'
import {
	trackedJourneyLegs,
	type JourneyConnectionChange,
	type JourneyConnectionChangeKind,
	type TrackedJourney,
	type TrackedLeg,
} from './journeys.js'
import type { Occupancy } from './types.js'

const currentTime = (stop: RunStop, event: 'departure' | 'arrival'): string | null =>
	event === 'departure'
		? stop.departureActual ?? stop.departure
		: stop.arrivalActual ?? stop.arrival

const currentPlatform = (stop: RunStop): string | null => stop.platformActual ?? stop.platform

const occupancyBetween = (run: TrainRun, fromIndex: number, toIndex: number): Occupancy | null => {
	if (fromIndex < 0 || toIndex < fromIndex) {
		return null
	}
	const known = run.stops
		.slice(fromIndex, toIndex + 1)
		.map(stop => stop.occupancy)
		.filter((value): value is Occupancy => value !== null)
	if (known.length === 0) {
		return null
	}
	return {
		first: Math.max(...known.map(value => value.first)),
		second: Math.max(...known.map(value => value.second)),
	}
}

type StopEvent = 'departure' | 'arrival'

/** One end of a leg: the booked values and the stop DB currently reports there. */
interface LegEnd {
	event: StopEvent
	station: string
	stop: RunStop | null
	bookedTime: string
	bookedPlatform: string | null | undefined
}

const CHANGE_KINDS = {
	departure: { time: 'departure-time', platform: 'departure-platform' },
	arrival: { time: 'arrival-time', platform: 'arrival-platform' },
} as const satisfies Record<StopEvent, Record<'time' | 'platform', JourneyConnectionChangeKind>>

const stopAt = (run: TrainRun, index: number): RunStop | null => (index >= 0 ? run.stops[index] : null)

/** A missing or cancelled stop, which replaces every value change at that end. */
const unavailableChange = ({ station, stop }: LegEnd, legIndex: number): JourneyConnectionChange | null => {
	if (!stop) {
		return { kind: 'stop-missing', legIndex, station }
	}
	if (stop.cancelled) {
		return { kind: 'stop-cancelled', legIndex, station }
	}
	return null
}

const valueChange = (
	at: Pick<JourneyConnectionChange, 'kind' | 'legIndex' | 'station'>,
	previous: string | null | undefined,
	current: string | null,
): JourneyConnectionChange | null => {
	if (current === null || current === previous) {
		return null
	}
	return { ...at, previous: previous ?? null, current }
}

const valueChanges = (end: LegEnd, legIndex: number): Array<JourneyConnectionChange | null> => {
	const { stop, station, event } = end
	if (!stop || stop.cancelled) {
		return []
	}
	const kinds = CHANGE_KINDS[event]
	return [
		valueChange({ kind: kinds.time, legIndex, station }, end.bookedTime, currentTime(stop, event)),
		valueChange({ kind: kinds.platform, legIndex, station }, end.bookedPlatform, currentPlatform(stop)),
	]
}

const isChange = (change: JourneyConnectionChange | null): change is JourneyConnectionChange => change !== null

/** The platform DB reports now, when it differs from the booked one. */
const changedPlatform = ({ stop, bookedPlatform }: LegEnd): string | null => {
	const current = stop ? currentPlatform(stop) : null
	return current && current !== bookedPlatform ? current : null
}

const refreshLeg = (
	leg: TrackedLeg,
	run: TrainRun | null,
	legIndex: number,
	changes: JourneyConnectionChange[],
): TrackedLeg => {
	if (!run) {
		return leg
	}
	const fromIndex = indexOfStopByName(run.stops, leg.from)
	const toIndex = indexOfStopByName(run.stops, leg.to)
	const from: LegEnd = {
		event: 'departure', station: leg.from, stop: stopAt(run, fromIndex),
		bookedTime: leg.departure, bookedPlatform: leg.fromPlatform,
	}
	const to: LegEnd = {
		event: 'arrival', station: leg.to, stop: stopAt(run, toIndex),
		bookedTime: leg.arrival, bookedPlatform: leg.toPlatform,
	}
	changes.push(...[
		unavailableChange(from, legIndex),
		unavailableChange(to, legIndex),
		...valueChanges(from, legIndex),
		...valueChanges(to, legIndex),
	].filter(isChange))
	return {
		...leg,
		fromPlatformActual: changedPlatform(from),
		toPlatformActual: changedPlatform(to),
		occupancy: occupancyBetween(run, fromIndex, toIndex) ?? leg.occupancy ?? null,
	}
}

/** Re-read a stored journey and retain the booked schedule beside current DB changes. */
export const refreshTrackedJourney = async (
	vendoApi: VendoApi,
	journey: TrackedJourney,
	nowMs = Date.now(),
): Promise<TrackedJourney> => {
	const live = await resolveJourneyLive(vendoApi, trackedJourneyLegs(journey), {
		force: true,
		nowMs,
	})
	const changes: JourneyConnectionChange[] = []
	const legs = journey.legs.map((leg, index) => refreshLeg(leg, live.runs[index] ?? null, index, changes))
	return {
		...journey,
		legs,
		connectionCheck: {
			checkedAt: nowMs,
			resolvedLegs: live.runs.filter(run => run !== null).length,
			totalLegs: journey.legs.length,
			changes,
		},
	}
}
