import type { RunStop, TrainRun, VendoApi } from './db-vendo.js'
import { indexOfStopByName } from './live-trip.js'
import { resolveJourneyLive } from './journey-resolve.js'
import {
	trackedJourneyLegs,
	type JourneyConnectionChange,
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
	if (fromIndex < 0 || toIndex < fromIndex) return null
	const known = run.stops
		.slice(fromIndex, toIndex + 1)
		.map(stop => stop.occupancy)
		.filter((value): value is Occupancy => value !== null)
	if (known.length === 0) return null
	return {
		first: Math.max(...known.map(value => value.first)),
		second: Math.max(...known.map(value => value.second)),
	}
}

const stopChange = (
	changes: JourneyConnectionChange[],
	legIndex: number,
	station: string,
	stop: RunStop | null,
): boolean => {
	if (!stop) {
		changes.push({ kind: 'stop-missing', legIndex, station })
		return true
	}
	if (stop.cancelled) {
		changes.push({ kind: 'stop-cancelled', legIndex, station })
		return true
	}
	return false
}

const valueChange = (
	changes: JourneyConnectionChange[],
	kind: JourneyConnectionChange['kind'],
	legIndex: number,
	station: string,
	previous: string | null | undefined,
	current: string | null,
): void => {
	if (current === null || current === previous) return
	changes.push({ kind, legIndex, station, previous: previous ?? null, current })
}

const refreshLeg = (
	leg: TrackedLeg,
	run: TrainRun | null,
	legIndex: number,
	changes: JourneyConnectionChange[],
): TrackedLeg => {
	if (!run) return leg
	const fromIndex = indexOfStopByName(run.stops, leg.from)
	const toIndex = indexOfStopByName(run.stops, leg.to)
	const fromStop = fromIndex >= 0 ? run.stops[fromIndex] : null
	const toStop = toIndex >= 0 ? run.stops[toIndex] : null
	const fromUnavailable = stopChange(changes, legIndex, leg.from, fromStop)
	const toUnavailable = stopChange(changes, legIndex, leg.to, toStop)

	if (fromStop && !fromUnavailable) {
		valueChange(
			changes, 'departure-time', legIndex, leg.from, leg.departure,
			currentTime(fromStop, 'departure'),
		)
		valueChange(
			changes, 'departure-platform', legIndex, leg.from, leg.fromPlatform,
			currentPlatform(fromStop),
		)
	}
	if (toStop && !toUnavailable) {
		valueChange(
			changes, 'arrival-time', legIndex, leg.to, leg.arrival,
			currentTime(toStop, 'arrival'),
		)
		valueChange(
			changes, 'arrival-platform', legIndex, leg.to, leg.toPlatform,
			currentPlatform(toStop),
		)
	}

	const fromCurrentPlatform = fromStop ? currentPlatform(fromStop) : null
	const toCurrentPlatform = toStop ? currentPlatform(toStop) : null
	return {
		...leg,
		fromPlatformActual: fromCurrentPlatform && fromCurrentPlatform !== leg.fromPlatform
			? fromCurrentPlatform
			: null,
		toPlatformActual: toCurrentPlatform && toCurrentPlatform !== leg.toPlatform
			? toCurrentPlatform
			: null,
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
