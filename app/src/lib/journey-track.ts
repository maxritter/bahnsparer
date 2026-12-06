// Multi-leg journey tracking: the pure core of the live journey companion. Given
// a chosen connection's train legs (and, when the app has resolved them to live
// runs, their delays), it works out the transfer windows between legs and how at
// risk each transfer is. No network, no React - just the maths the companion
// renders, so the risky part (a missed-connection call) is unit-tested.

import type { Connection, Leg } from './types.js'

/**
 * How a change reads, worst first when two readings disagree.
 *
 * This replaced a three-level rule (`ok`/`tight`/`missed`) that fired off one
 * hard-coded five-minute cliff and knew nothing about the two trains involved.
 * Four minutes at a quiet station between two punctual trains was "tight" while
 * six minutes at Koeln between two chronically late ones was "ok", which is
 * backwards. The tier reads BOTH the live window and the fitted model's
 * probability for that change, and takes the worse of the two.
 */
export type TransferTier = 'comfortable' | 'good' | 'fine' | 'tight' | 'risky' | 'missed'

/** Increasing severity. `transferTier` takes the max, i.e. the weaker reading. */
const TIER_ORDER: TransferTier[] = ['comfortable', 'good', 'fine', 'tight', 'risky', 'missed']

/** Below this many minutes a change cannot be relied on; below zero it is gone. */
export const MIN_TRANSFER_MIN = 5

/**
 * The probability bands, and what they are.
 *
 * ⛔ These cut-offs are DECLARED, not measured - the same standing as the
 * removed comfort weights, and the opposite of the probability they cut. The
 * number they bucket IS a measurement (`docs/reliability-score.md`: fitted,
 * held-out, 1.21 points of calibration error); where one band ends and the next
 * begins is our reading of it. A surface may say "these two trains held this
 * change in 35 % of comparable cases"; it may NOT say the tier was measured.
 */
const PROBABILITY_BANDS: Array<[number, TransferTier]> = [
	[0.9, 'comfortable'],
	[0.75, 'good'],
	[0.6, 'fine'],
	[0.4, 'tight'],
]

/** The same, for the live window in minutes. `MIN_TRANSFER_MIN` is the floor. */
const MINUTE_BANDS: Array<[number, TransferTier]> = [
	[30, 'comfortable'],
	[15, 'good'],
	[10, 'fine'],
	[MIN_TRANSFER_MIN, 'tight'],
]

const bandOf = (value: number, bands: Array<[number, TransferTier]>, below: TransferTier): TransferTier => {
	return bands.find(([floor]) => value >= floor)?.[1] ?? below
}

/**
 * How a change reads, from its live window and - when both its trains have a
 * record - the fitted model's probability that it holds.
 *
 * The two are combined by taking the WEAKER reading rather than averaging them,
 * because they fail for different reasons and either one is sufficient on its
 * own: a window that has already collapsed is not rescued by a strong history,
 * and a roomy window between two trains that miss each other a third of the
 * time is not the comfortable change the minutes suggest.
 */
export const transferTier = (
	realMinutes: number,
	probability: number | null,
	minTransferMinutes = MIN_TRANSFER_MIN,
): TransferTier => {
	if (realMinutes < 0) {
		return 'missed'
	}
	const byMinutes = realMinutes < minTransferMinutes
		? 'risky'
		: bandOf(realMinutes, MINUTE_BANDS, 'tight')
	if (probability === null) {
		return byMinutes
	}
	const byRecord = bandOf(probability, PROBABILITY_BANDS, 'risky')
	return TIER_ORDER.indexOf(byRecord) > TIER_ORDER.indexOf(byMinutes) ? byRecord : byMinutes
}

/** Whether this change is worth offering the traveller an alternative for. */
export const transferAtRisk = (tier: TransferTier): boolean =>
	TIER_ORDER.indexOf(tier) >= TIER_ORDER.indexOf('tight')

export interface LegDelays {
	/** Minutes the arriving train is late at the transfer station. */
	arrivalDelayMin?: number
	/** Minutes the onward train is late leaving it. */
	departureDelayMin?: number
}

export interface JourneyTransfer {
	station: string
	/** Index (into the train-leg list) of the arriving leg. */
	fromLegIndex: number
	/** The scheduled transfer window, minutes. */
	plannedMinutes: number
	/** The window once live delays are applied; equals planned with no live data. */
	realMinutes: number
	/**
	 * The fitted model's P(this change holds), 0-1, or null when either train has
	 * no delay record. Measured on the PLANNED window, which is what
	 * `docs/reliability-score.md` calibrated; the live window enters through
	 * `tier`, never by being fed back into the model.
	 */
	probability: number | null
	tier: TransferTier
	/** Both trains keep the same platform, when known - a calmer transfer. */
	samePlatform: boolean
}

const toMs = (iso: string): number => new Date(iso).getTime()
const minutesBetween = (fromIso: string, toIso: string): number =>
	Math.round((toMs(toIso) - toMs(fromIso)) / 60_000)

/** Just the train legs of a connection; a walking leg is part of the transfer. */
export const trainLegs = (connection: Connection): Leg[] =>
	connection.legs.filter(leg => leg.product !== 'WALK')

/**
 * The transfers between adjacent train legs. `delays[i]` carries the live delays
 * for train leg `i` (same order as `trainLegs`); an absent entry means no live
 * data, so that transfer stays at its planned window.
 *
 * Real window = planned window - (arriving train's delay) + (onward train's delay):
 * a late arrival eats into the transfer, a late departure gives it back.
 *
 * `probabilities[i]` is the fitted model's P(change i holds), from
 * `legTransferProbabilities` in `score.ts`. It is passed IN rather than computed
 * here on purpose: that function needs the roughly 0.5 MB delay table, and this module
 * is reachable from the Background Runner, which deliberately does not ship it
 * (`bahnsparer-project.md`, `watchableFilters`). An absent or null entry simply
 * means the tier is read from the window alone.
 *
 * ⛔ Walking legs are dropped here, exactly as `legTransferProbabilities` drops
 * them, so the two can never index their changes differently. They agreed only
 * by luck before - every current caller happens to pass walk-free legs - and a
 * caller that passed a Fussweg would have got probabilities belonging to a
 * different change than the window they were rendered beside. `delays` is
 * indexed to the legs as PASSED, because that is how a caller resolves them.
 */
export const journeyTransfers = (
	all: Leg[], delays: LegDelays[] = [], probabilities: Array<number | null> = [],
): JourneyTransfer[] => {
	// Index map back to the caller's own array, so `delays` still lines up.
	const kept = all.map((leg, index) => ({ leg, index })).filter(one => one.leg.product !== 'WALK')
	const legs = kept.map(one => one.leg)
	const transfers: JourneyTransfer[] = []
	for (let i = 0; i < legs.length - 1; i++) {
		const arriving = legs[i]
		const onward = legs[i + 1]
		const planned = minutesBetween(arriving.arrival, onward.departure)
		const arrivalDelay = delays[kept[i].index]?.arrivalDelayMin ?? 0
		const departureDelay = delays[kept[i + 1].index]?.departureDelayMin ?? 0
		const real = planned - arrivalDelay + departureDelay
		const probability = probabilities[i] ?? null
		transfers.push({
			station: arriving.to,
			fromLegIndex: kept[i].index,
			plannedMinutes: planned,
			realMinutes: real,
			probability,
			tier: transferTier(real, probability),
			samePlatform: arriving.samePlatformAfter === true,
		})
	}
	return transfers
}

/**
 * The stops the onward train shares with the arriving one beyond the transfer
 * station, in the onward train's order - or [] when the two part ways there.
 *
 * A regional train that continues on the long-distance train's own line
 * cannot overtake it, and the dispatcher often holds it a few minutes for
 * the late arrival (user report 2026-09-08: the RE 70 Mannheim-Frankfurt
 * behind the ICE from Basel). Neither DB nor this app can promise that; what
 * the app CAN state is the shared corridor, and that is all this returns.
 * Names, not EVA numbers, because the run data sometimes carries only names.
 */
export const sharedCorridorAhead = (
	arrivingStops: readonly { name: string }[],
	onwardStops: readonly { name: string }[],
	station: string,
): string[] => {
	const after = (stops: readonly { name: string }[]): string[] => {
		const at = stops.findIndex(stop => stop.name === station)
		return at < 0 ? [] : stops.slice(at + 1).map(stop => stop.name)
	}
	const ahead = new Set(after(arrivingStops))
	return after(onwardStops).filter(name => ahead.has(name))
}

export type JourneyPhase = 'before' | 'riding' | 'transfer' | 'arrived'

export interface JourneyProgress {
	phase: JourneyPhase
	/** The leg the traveller is on (riding), or heading toward (before/transfer). */
	activeLegIndex: number
}

/** The risky change that belongs to the traveller's current phase, if any. */
export const activeRiskTransferIndex = (
	transfers: JourneyTransfer[], progress: JourneyProgress,
): number | null => {
	if (progress.phase === 'arrived') {
		return null
	}

	let found = -1
	if (progress.phase === 'before' || progress.phase === 'riding') {
		found = transfers.findIndex(transfer => transfer.fromLegIndex === progress.activeLegIndex)
	} else {
		// During a transfer `activeLegIndex` is the train being walked toward. A
		// walking section may sit between both trains, so choose the nearest change
		// before it rather than assuming `activeLegIndex - 1`.
		for (let index = 0; index < transfers.length; index++) {
			if (transfers[index].fromLegIndex < progress.activeLegIndex) {
				found = index
			}
		}
	}
	return found >= 0 && transferAtRisk(transfers[found].tier) ? found : null
}

interface LegWindow { departureMs: number, arrivalMs: number }

const delayedWindows = (legs: Leg[], delays: LegDelays[]): LegWindow[] => legs.map((leg, i) => ({
	departureMs: toMs(leg.departure) + (delays[i]?.departureDelayMin ?? 0) * 60_000,
	arrivalMs: toMs(leg.arrival) + (delays[i]?.arrivalDelayMin ?? 0) * 60_000,
}))

const isBetween = (nowMs: number, fromMs: number, untilMs: number): boolean => nowMs >= fromMs && nowMs < untilMs

/** The leg being ridden, or the clean transfer gap the traveller is in, if any. */
const cleanBucket = (windows: LegWindow[], nowMs: number): JourneyProgress | null => {
	for (let i = 0; i < windows.length; i++) {
		if (isBetween(nowMs, windows[i].departureMs, windows[i].arrivalMs)) {
			return { phase: 'riding', activeLegIndex: i }
		}
		const next = windows[i + 1]
		if (next && isBetween(nowMs, windows[i].arrivalMs, next.departureMs)) {
			return { phase: 'transfer', activeLegIndex: i + 1 }
		}
	}
	return null
}

/**
 * Where the traveller is on the journey now, from the (delay-adjusted) times.
 * Before the first departure, riding a leg, in a transfer between legs, or done.
 */
export const journeyProgress = (legs: Leg[], nowMs: number, delays: LegDelays[] = []): JourneyProgress => {
	if (legs.length === 0) {
		return { phase: 'arrived', activeLegIndex: 0 }
	}
	const windows = delayedWindows(legs, delays)
	const last = legs.length - 1

	if (nowMs < windows[0].departureMs) {
		return { phase: 'before', activeLegIndex: 0 }
	}
	if (nowMs >= windows[last].arrivalMs) {
		return { phase: 'arrived', activeLegIndex: last }
	}
	const bucket = cleanBucket(windows, nowMs)
	if (bucket) {
		return bucket
	}
	// Between legs with no clean bucket (a negative transfer window) - treat as
	// heading to the next un-departed leg.
	const next = windows.findIndex(window => nowMs < window.departureMs)
	return next >= 0
		? { phase: 'transfer', activeLegIndex: next }
		: { phase: 'riding', activeLegIndex: last }
}
