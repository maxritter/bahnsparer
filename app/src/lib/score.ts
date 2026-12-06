// Two scores for one connection, and they are two different kinds of thing.
//
// **Zuverlaessigkeit** is a measurement. The number IS a probability: 82 means
// that of a hundred journeys DB's own record describes this way, 82 ran as
// planned - every change held, nothing was cancelled, and the train arrived less
// than six minutes late. The model behind it is fitted by
// `scripts/fit-verbindungs-score.py` against months it never saw, and the
// calibration table that proves the number means what it says is in
// `docs/reliability-score.md`.
//
// There is deliberately NO second, composite score beside it. A Komfort-Score
// combining Auslastung, Umstiege, Reisezeit and Umstiegsdauer was built and
// removed on 2026-08-12: a figure assembled from four other figures cannot be
// read without a paragraph explaining how it was assembled, and all four are
// things DB states plainly on their own. They are shown as themselves, in the
// same visual language, beside this one.
//
// The reliability half follows Bahn-Vorhersage's structure - P(journey) as the
// product of each change holding and the final arrival - for the reason they
// chose it: it generalises to any number of changes. What differs is the input.
// Their model reads DB's live delay prognosis, which does not exist until a
// train is nearly running; a fare calendar asks about a day weeks out, so this
// one reads the historical record instead.

import type { DelayRecord, DelayTable, Lateness } from './delay-table.js'
import {
	createArrivalWindowModel, createLiveArrivalModel,
	type ArrivalWindowModel, type LiveArrivalModel, type RawArrivalWindowArtifact, type RawLiveArrivalModel,
} from './score-arrival-models.js'
import { destinationLateness, minutesBetween, notableCancellations } from './score-destination.js'
import { applySubModel, createScoreModel, type RawScoreModel, type ScoreModel } from './score-model.js'
import { weekendFlag } from './score-trees.js'
import type { Connection, Leg } from './types.js'

export {
	createArrivalWindowModel, createLiveArrivalModel, liveArrivalWindow,
	type ArrivalWindowModel, type LiveArrivalInput, type LiveArrivalModel, type LiveArrivalWindow,
} from './score-arrival-models.js'
export {
	createScoreModel,
	type LinearSubModel, type RawScoreModel, type ScoreModel, type SubModel, type TreeSubModel,
} from './score-model.js'
export { NOTABLE_CANCELLATION_PERCENT } from './score-destination.js'
export type { TreeNode } from './score-trees.js'

export interface ReliabilityPart {
	label: string
	/** The probability this part contributed, 0-1. */
	probability: number
	observations: number
	basis: DelayRecord['basis'] | 'mixed'
	/**
	 * The planned transfer window in minutes, or null for the arrival part.
	 *
	 * Carried rather than parsed back out of `label`: a surface that wants to
	 * show the riskiest change needs BOTH its window and its probability from the
	 * same part, and pairing a probability with a separately-computed "shortest
	 * transfer" misattributes it whenever the shortest change is not the riskiest
	 * one.
	 */
	minutes: number | null
}

export interface ConnectionScore {
	/** 0-100, or null when NO part of the journey could be measured. */
	reliability: number | null
	/**
	 * The legs the figure does NOT cover, in words a surface can show.
	 *
	 * Empty means the score covers the whole journey. Non-empty means it covers
	 * the rest of it, and the surface must say so - a replacement bus is the
	 * usual case, and blanking the ICE legs because of it threw away the part we
	 * do know.
	 */
	uncovered: string[]
	/** What the reliability figure rests on, or null when there is none. */
	basis: 'train' | 'category' | 'regional' | 'mixed' | null
	/** The THINNEST observation count behind the figure, never the largest. */
	observations: number | null
	parts: ReliabilityPart[]
	/**
	 * How late this connection typically ARRIVES, in minutes, or null.
	 *
	 * A different kind of statement from `reliability`, and the two must never be
	 * blurred into one figure. Reliability is a fitted probability that the whole
	 * journey runs as planned; this is the median arrival delay at the
	 * destination, straight from the table, unfitted. It answers the question the
	 * probability cannot - "how much time will this cost me" - which is why it is
	 * measured at the final arrival rather than averaged over the legs.
	 *
	 * It carries its own window and its own observation count, because the recent
	 * window's rows are thinner than the season's and a surface showing one has
	 * to be able to say which it is showing.
	 */
	lateness: Lateness | null
	/**
	 * The season window's p90 arrival delay at the destination, minutes - the
	 * "jede 10. Ankunft" figure - or null when it has nothing to add.
	 *
	 * Null is a statement, not a gap, mirroring the recent layer's convention:
	 * it means the spread over the median stays under the table's own
	 * punctuality line (`punctualUnderMinutes`, DB's 6-minute definition of
	 * "late"), so the median already says everything. Also null whenever
	 * `lateness` comes from the RECENT window, because the recent layer carries
	 * no p90 and pairing a recent median with a season p90 would silently mix
	 * two windows in one sentence.
	 */
	arrivalP90Minutes: number | null
	/**
	 * Trains on this journey that were cancelled notably often in the season
	 * window - the higher of the two leg-end rates, each train named once.
	 *
	 * "Notable" is the top decile of the shipped table itself: measured
	 * 2026-08-20 over its 9,785 train and category rows (2026-01..07), the
	 * distribution is p50 6 %, p75 11 %, p90 17 %, p95 20 %. Below that line a
	 * rate is ordinary DB reality and would mark two thirds of all legs.
	 */
	cancellations: Array<{ line: string, percent: number }>
}

/** DB's own products for a rail-replacement service, which has no delay record. */
const REPLACEMENT_PRODUCTS = new Set(['BUS', 'FERNBUS', 'ERSATZVERKEHR'])

/** The legs a traveller actually rides. A Fussweg is not a train and has no record. */
const ridden = (connection: Connection): Leg[] =>
	connection.legs.filter(one => one.product !== 'WALK')

/**
 * P(this one change holds), from the fitted transfer sub-model.
 *
 * Extracted so there is exactly ONE copy of this arithmetic. The search list
 * reaches it through `scoreConnection`, and the live journey companion through
 * `legTransferProbabilities`; before that split existed the companion answered
 * the same question with a hard-coded five-minute rule instead.
 *
 * ⛔ `gapMinutes` is the PLANNED window. Feeding the live, delay-adjusted window
 * back in would double-count: `feederArrivalPunctual` and `feederArrivalP90`
 * already carry the feeder's lateness distribution, and today's observed delay
 * is a draw FROM that distribution, not a second independent fact about it. The
 * calibration in `docs/reliability-score.md` is measured per planned-buffer band
 * and says nothing about a live-adjusted one. The live window is read alongside
 * this figure by `transferTier` in `journey-track.ts`, never through it.
 */
const transferHoldProbability = (
	feeder: DelayRecord, connector: DelayRecord, gapMinutes: number,
	departureIso: string, model: ScoreModel,
): number => {
	const slack = gapMinutes - model.minTransferMinutes
	const departure = new Date(departureIso)
	return applySubModel(model.transfer, {
		feederArrivalPunctual: feeder.arrivalPunctualPercent,
		feederArrivalP90: feeder.arrivalP90Minutes,
		feederCancelled: feeder.cancelledPercent,
		connectorDeparturePunctual: connector.departurePunctualPercent,
		connectorCancelled: connector.cancelledPercent,
		plannedGap: gapMinutes,
		slackAgainstFeederP90: slack - feeder.arrivalP90Minutes,
		logSlack: Math.log1p(Math.max(0, slack)),
		hourOfDay: departure.getHours(),
		isWeekend: weekendFlag(departure),
	}, departure.getMonth() + 1)
}

/** Each item paired with the one after it, in order. */
const consecutivePairs = <T>(items: T[]): Array<[T, T]> => {
	const [first, ...rest] = items
	if (first === undefined) {
		return []
	}
	const pairs: Array<[T, T]> = []
	let previous: T = first
	for (const item of rest) {
		pairs.push([previous, item])
		previous = item
	}
	return pairs
}

/**
 * P(each change holds) for a list of legs, one entry per CHANGE.
 *
 * Index `i` is the change between train leg `i` and train leg `i + 1`, which is
 * the same indexing `journeyTransfers` uses, so the two zip directly. Walking
 * legs are dropped first - a Fussweg is part of the change, not a leg of it.
 *
 * `null` means at least one of the two trains has no record. It is never a
 * default or an average: the same rule `docs/reliability-score.md` sets when it
 * refuses a national category fallback.
 */
export const legTransferProbabilities = (
	legs: Leg[], table: DelayTable, model: ScoreModel,
): Array<number | null> => {
	const trains = legs.filter(one => one.product !== 'WALK')
	return consecutivePairs(trains).map(([previous, leg]) => {
		const feeder = table.lookup(previous, 'to')
		const connector = table.lookup(leg, 'from')
		return feeder && connector
			? transferHoldProbability(
				feeder, connector, minutesBetween(previous.arrival, leg.departure),
				leg.departure, model,
			)
			: null
	})
}

const clamp = (value: number, low = 0, high = 100): number =>
	Math.max(low, Math.min(high, value))

/** How a leg is named when the score cannot include it. */
const nameOf = (leg: Leg): string =>
	REPLACEMENT_PRODUCTS.has(leg.product) ? `Ersatzverkehr (${leg.line})` : leg.line

/** The measured parts of one journey, their combined probability and the legs left out. */
interface ScoredParts {
	parts: ReliabilityPart[]
	uncovered: string[]
	probability: number
}

const scoreTransfers = (legs: Leg[], table: DelayTable, model: ScoreModel, scored: ScoredParts): void => {
	// Each change is scored only when BOTH its trains have a record. One leg we
	// cannot measure removes that change and its neighbours' contribution from
	// the figure - it does not remove the figure. A journey is Muenchen to
	// Berlin plus a replacement bus for one stretch; the Muenchen-to-Berlin part
	// is still the part the traveller is choosing between.
	for (const [previous, leg] of consecutivePairs(legs)) {
		const feeder = table.lookup(previous, 'to')
		const connector = table.lookup(leg, 'from')
		if (!feeder) {
			scored.uncovered.push(nameOf(previous))
		}
		if (!connector) {
			scored.uncovered.push(nameOf(leg))
		}
		if (!feeder || !connector) {
			continue
		}

		const gap = minutesBetween(previous.arrival, leg.departure)
		const held = transferHoldProbability(feeder, connector, gap, leg.departure, model)
		scored.probability *= held
		scored.parts.push({
			label: `Umstieg in ${leg.from}, ${Math.round(gap)} min`,
			probability: held,
			observations: Math.min(feeder.observations, connector.observations),
			basis: feeder.basis === connector.basis ? feeder.basis : 'mixed',
			minutes: Math.round(gap),
		})
	}
}

interface ArrivalAnchor {
	/** The last ridden leg whose arrival has a record, with that record. */
	anchor: { leg: Leg, record: DelayRecord } | null
	/** The legs after the anchor - every leg when none has a record. */
	tail: Leg[]
}

const arrivalAnchor = (legs: Leg[], table: DelayTable): ArrivalAnchor => {
	for (const [index, leg] of [...legs.entries()].reverse()) {
		const record = table.lookup(leg, 'to')
		if (record) {
			return { anchor: { leg, record }, tail: legs.slice(index + 1) }
		}
	}
	return { anchor: null, tail: legs }
}

const scoreArrival = (legs: Leg[], table: DelayTable, model: ScoreModel, scored: ScoredParts): void => {
	// The arrival term is read at the destination - and when the last legs have
	// no record anywhere (the S-Bahn or bus to the door behind a Mindelheim ->
	// Berlin ICE), at the last train that has one. Those tail legs are named as
	// uncovered; the ICE's own arrival is the part the traveller is choosing,
	// and dropping it for the sake of an unlisted S-Bahn made the whole journey
	// "nicht bewertbar" (2026-09-06). The destination's own lateness figures
	// below do NOT move: they are a statement about the destination.
	const { anchor, tail } = arrivalAnchor(legs, table)
	for (const leg of tail) {
		if (!scored.uncovered.includes(nameOf(leg))) {
			scored.uncovered.push(nameOf(leg))
		}
	}
	if (!anchor) {
		return
	}
	const { leg: anchorLeg, record: arrivalRecord } = anchor
	const arrivalTime = new Date(anchorLeg.arrival)
	const onTime = applySubModel(model.arrival, {
		arrivalPunctual: arrivalRecord.arrivalPunctualPercent,
		arrivalP90: arrivalRecord.arrivalP90Minutes,
		cancelled: arrivalRecord.cancelledPercent,
		hourOfDay: arrivalTime.getHours(),
		isWeekend: weekendFlag(arrivalTime),
	}, arrivalTime.getMonth() + 1)
	scored.probability *= onTime
	scored.parts.push({
		label: `Ankunft in ${anchorLeg.to}`,
		probability: onTime,
		observations: arrivalRecord.observations,
		basis: arrivalRecord.basis,
		minutes: null,
	})
}

const EMPTY_SCORE: ConnectionScore = {
	reliability: null, uncovered: [], basis: null, observations: null, parts: [],
	lateness: null, arrivalP90Minutes: null, cancellations: [],
}

const commonBasis = (parts: ReliabilityPart[]): ConnectionScore['basis'] => {
	const bases = new Set(parts.map(part => part.basis))
	const only = bases.size === 1 ? [...bases][0] : undefined
	return only ?? 'mixed'
}

const reliabilityOf = (
	connection: Connection, table: DelayTable, model: ScoreModel,
	arrivalWindowModel?: ArrivalWindowModel,
): ConnectionScore => {
	const legs = ridden(connection)
	const last = legs.at(-1)
	if (!last) {
		return { ...EMPTY_SCORE, uncovered: [], parts: [], cancellations: [] }
	}

	const cancellations = notableCancellations(legs, table)
	const scored: ScoredParts = { parts: [], uncovered: [], probability: 1 }
	scoreTransfers(legs, table, model, scored)
	scoreArrival(legs, table, model, scored)
	const { lateness, arrivalP90Minutes } = destinationLateness(last, table, arrivalWindowModel)
	const uncovered = [...new Set(scored.uncovered)]

	// Nothing measurable at all - a single unlisted leg, typically. Then the
	// honest answer really is nothing, because there is no rest of the journey.
	if (!scored.parts.length) {
		return { ...EMPTY_SCORE, parts: [], uncovered, lateness, arrivalP90Minutes, cancellations }
	}

	return {
		reliability: clamp(Math.round(scored.probability * 100)),
		uncovered,
		basis: commonBasis(scored.parts),
		observations: Math.min(...scored.parts.map(part => part.observations)),
		parts: scored.parts,
		lateness,
		arrivalP90Minutes,
		cancellations,
	}
}

/**
 * Both scores for one connection.
 *
 * `reliability` is null only when no part of the connection can be measured.
 * When part of it has no record, `uncovered` names that gap and the score covers
 * the measurable remainder. A surface must disclose that narrower basis.
 */
export const scoreConnection = (
	connection: Connection, table: DelayTable, model: ScoreModel,
	arrivalWindowModel?: ArrivalWindowModel,
): ConnectionScore => reliabilityOf(connection, table, model, arrivalWindowModel)

let pending: Promise<ScoreModel> | null = null
let pendingArrivalWindow: Promise<ArrivalWindowModel> | null = null
let pendingLiveArrival: Promise<LiveArrivalModel> | null = null

/** The shipped model, fetched at most once per app run. */
export const loadScoreModel = (): Promise<ScoreModel> => {
	pending ??= import('../data/score-model.json')
		.then(module => createScoreModel(module.default as unknown as RawScoreModel))
	return pending
}

/** The shipped destination-quantile model, fetched at most once per app run. */
export const loadArrivalWindowModel = (): Promise<ArrivalWindowModel> => {
	pendingArrivalWindow ??= import('../data/arrival-window-model.json')
		.then(module => createArrivalWindowModel(module.default as unknown as RawArrivalWindowArtifact))
	return pendingArrivalWindow
}

/** The optional live-arrival uncertainty model, fetched at most once per app run. */
export const loadLiveArrivalModel = (): Promise<LiveArrivalModel> => {
	pendingLiveArrival ??= import('../data/live-arrival-model.json')
		.then(module => createLiveArrivalModel(module.default as unknown as RawLiveArrivalModel))
	return pendingLiveArrival
}
