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
import type { Connection, Leg } from './types.js'

interface CalibrationCorrection {
	scale: number
	offset: number
}

/** The original linear model. Kept as a readable fallback for older artifacts. */
export interface LinearSubModel {
	algorithm?: 'linear'
	features: string[]
	weights: number[]
	intercept: number
	/**
	 * A monotone rescaling of this sub-model's output, or null for none.
	 *
	 * `sigmoid(scale * logit(p) + offset)`, fitted on a summer the base model
	 * never saw. Its absence is meaningful for older artifacts: no correction
	 * is applied instead of silently inventing a neutral one.
	 */
	correction: CalibrationCorrection | null
}

/** A leaf value, or `[feature index, threshold, left, right]`. */
export type TreeNode = number | [number, number, TreeNode, TreeNode]

/** The compact histogram-gradient model selected by the held-out benchmark. */
export interface TreeSubModel {
	algorithm: 'hist-gradient'
	features: string[]
	baseline: number
	trees: TreeNode[]
	correction: CalibrationCorrection | null
}

export type SubModel = LinearSubModel | TreeSubModel

const SCORE_FEATURES = new Set([
	'feederArrivalPunctual', 'feederArrivalP90', 'feederCancelled',
	'connectorDeparturePunctual', 'connectorCancelled', 'plannedGap',
	'slackAgainstFeederP90', 'logSlack', 'hourOfDay', 'isWeekend',
	'arrivalPunctual', 'arrivalP90', 'cancelled',
])

const ARRIVAL_WINDOW_FEATURES = new Set([
	'arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay', 'isWeekend',
	'arrivalMedian', 'plannedDuration',
])

const LIVE_ARRIVAL_FEATURES = new Set([
	'forecastDelay', 'minutesUntilScheduledArrival', 'plannedElapsed',
	'destinationStopIndex', 'arrivalHour', 'isWeekend', 'isRegional',
])

const assertKnownFeatures = (
	features: string[], supported: Set<string>, artifact: string,
): void => {
	const unknown = features.filter(feature => !supported.has(feature))
	if (unknown.length > 0) throw new Error(`${artifact} uses unknown features: ${unknown.join(', ')}`)
}

export interface ScoreModel {
	/** How many minutes a change is assumed to need on the day. */
	minTransferMinutes: number
	transfer: SubModel
	arrival: SubModel
	/** The model's historical fitting window, which the UI has to be able to state. */
	window: { from: string, to: string }
	heldOut: string[]
	/** Points, from the held-out calibration. What "82 means 82" rests on. */
	calibrationError: number
	spread: number
}

interface ArrivalQuantileSubModel {
	baseline: number
	trees: TreeNode[]
}

/** Local quantile models for additional minutes at the destination. */
export interface ArrivalWindowModel {
	schemaVersion: 1 | 2
	target: 'arrival-delay-minutes-given-not-cancelled'
	population: string | null
	features: string[]
	p50: ArrivalQuantileSubModel
	p90: ArrivalQuantileSubModel
	p90OffsetMinutes: number
	p90AtLeastP50: true
}

interface RawArrivalWindowModel {
	schemaVersion: number
	target: string
	population?: string
	merkmale: string[]
	p50: { basis: number, baeume: TreeNode[] }
	p90: { basis: number, baeume: TreeNode[] }
	p90OffsetMinutes?: number
	runtimeContract: { p90AtLeastP50?: boolean }
}

type RawArrivalWindowArtifact = RawArrivalWindowModel | { model: RawArrivalWindowModel }

/** Validate and map the offline quantile artifact into the runtime contract. */
export const createArrivalWindowModel = (artifact: RawArrivalWindowArtifact): ArrivalWindowModel => {
	const raw = 'model' in artifact ? artifact.model : artifact
	if ((raw.schemaVersion !== 1 && raw.schemaVersion !== 2)
		|| raw.target !== 'arrival-delay-minutes-given-not-cancelled'
		|| raw.runtimeContract.p90AtLeastP50 !== true
		|| (raw.schemaVersion === 2 && (typeof raw.p90OffsetMinutes !== 'number'
			|| !Number.isFinite(raw.p90OffsetMinutes)))) {
		throw new Error('Arrival-window model has an unsupported runtime contract')
	}
	assertKnownFeatures(raw.merkmale, ARRIVAL_WINDOW_FEATURES, 'Arrival-window model')
	return {
		schemaVersion: raw.schemaVersion,
		target: 'arrival-delay-minutes-given-not-cancelled',
		population: raw.population ?? null,
		features: raw.merkmale,
		p50: { baseline: raw.p50.basis, trees: raw.p50.baeume },
		p90: { baseline: raw.p90.basis, trees: raw.p90.baeume },
		p90OffsetMinutes: raw.p90OffsetMinutes ?? 0,
		p90AtLeastP50: true,
	}
}

/** A local uncertainty model around DB's current destination prognosis. */
export interface LiveArrivalModel {
	target: 'arrival-delay-minutes-from-live-db-forecast'
	features: string[]
	horizons: number[]
	p50: ArrivalQuantileSubModel
	p90: ArrivalQuantileSubModel
	p90OffsetMinutes: number
	p90AtLeastP50: true
	dbForecastRemainsPrimary: true
}

interface RawLiveArrivalModel {
	schemaVersion: number
	target: string
	merkmale: string[]
	horizons: number[]
	p50: { basis: number, baeume: TreeNode[] }
	p90: { basis: number, baeume: TreeNode[] }
	p90OffsetMinutes: number
	runtimeContract: {
		p90AtLeastP50?: boolean
		dbForecastRemainsPrimary?: boolean
	}
}

export interface LiveArrivalInput {
	forecastDelay: number
	minutesUntilScheduledArrival: number
	plannedElapsed: number
	destinationStopIndex: number
	arrivalHour: number
	isWeekend: number
	isRegional: number
}

export interface LiveArrivalWindow {
	p50DelayMinutes: number
	p90DelayMinutes: number
}

/** Validate the fail-safe contract before a forecast artifact can affect UI. */
export const createLiveArrivalModel = (raw: RawLiveArrivalModel): LiveArrivalModel => {
	if (raw.schemaVersion !== 1
		|| raw.target !== 'arrival-delay-minutes-from-live-db-forecast'
		|| raw.runtimeContract.p90AtLeastP50 !== true
		|| raw.runtimeContract.dbForecastRemainsPrimary !== true
		|| !Number.isFinite(raw.p90OffsetMinutes)
		|| !Array.isArray(raw.horizons) || raw.horizons.length === 0
		|| raw.horizons.some(horizon => !Number.isFinite(horizon))) {
		throw new Error('Live-arrival model has an unsupported runtime contract')
	}
	assertKnownFeatures(raw.merkmale, LIVE_ARRIVAL_FEATURES, 'Live-arrival model')
	return {
		target: 'arrival-delay-minutes-from-live-db-forecast',
		features: raw.merkmale,
		horizons: [...raw.horizons].sort((left, right) => left - right),
		p50: { baseline: raw.p50.basis, trees: raw.p50.baeume },
		p90: { baseline: raw.p90.basis, trees: raw.p90.baeume },
		p90OffsetMinutes: raw.p90OffsetMinutes,
		p90AtLeastP50: true,
		dbForecastRemainsPrimary: true,
	}
}

/** Predict only inside the measured horizon; unknown remains unknown. */
export const liveArrivalWindow = (
	model: LiveArrivalModel, input: LiveArrivalInput,
): LiveArrivalWindow | null => {
	const minimum = model.horizons[0]
	const maximum = model.horizons[model.horizons.length - 1]
	if (minimum === undefined || maximum === undefined
		|| input.minutesUntilScheduledArrival < minimum
		|| input.minutesUntilScheduledArrival > maximum) return null
	const values: Record<string, number> = { ...input }
	const features = model.features.map(feature => {
		const value = values[feature]
		if (value === undefined || !Number.isFinite(value)) {
			throw new Error(`Live-arrival feature has no runtime value: ${feature}`)
		}
		return value
	})
	const p50 = quantileValue(model.p50, features)
	const p90 = Math.max(
		p50,
		quantileValue(model.p90, features) + model.p90OffsetMinutes,
	)
	return {
		p50DelayMinutes: Math.round(p50),
		p90DelayMinutes: Math.round(p90),
	}
}

/** The shape `scripts/fit-verbindungs-score.py` writes. German keys are its keys. */
export interface RawScoreModel {
	von: string
	bis: string
	zurueckgehalten: string[]
	mindestUmstiegMinuten: number
	umstieg: RawSubModel
	ankunft: RawSubModel
	korrektur?: {
		umstieg: { skalierung: number, verschiebung: number }
		ankunft: { skalierung: number, verschiebung: number }
	}
	kalibrierungsfehler: number
	spreizung: number
}

interface RawLinearSubModel {
	verfahren?: 'logistisch'
	merkmale: string[]
	gewichte: number[]
	achsenabschnitt: number
}

interface RawTreeSubModel {
	verfahren: 'hist-gradient'
	merkmale: string[]
	basis: number
	baeume: TreeNode[]
}

type RawSubModel = RawLinearSubModel | RawTreeSubModel

const subModel = (
	raw: RawSubModel, correction: CalibrationCorrection | null,
): SubModel => raw.verfahren === 'hist-gradient'
	? {
		algorithm: 'hist-gradient', features: raw.merkmale,
		baseline: raw.basis, trees: raw.baeume, correction,
	}
	: {
		algorithm: 'linear', features: raw.merkmale,
		weights: raw.gewichte, intercept: raw.achsenabschnitt, correction,
	}

export const createScoreModel = (raw: RawScoreModel): ScoreModel => {
	assertKnownFeatures(raw.umstieg.merkmale, SCORE_FEATURES, 'Transfer score model')
	assertKnownFeatures(raw.ankunft.merkmale, SCORE_FEATURES, 'Arrival score model')
	return {
		minTransferMinutes: raw.mindestUmstiegMinuten,
		transfer: subModel(raw.umstieg, raw.korrektur
			? { scale: raw.korrektur.umstieg.skalierung, offset: raw.korrektur.umstieg.verschiebung }
			: null),
		arrival: subModel(raw.ankunft, raw.korrektur
			? { scale: raw.korrektur.ankunft.skalierung, offset: raw.korrektur.ankunft.verschiebung }
			: null),
		window: { from: raw.von, to: raw.bis },
		heldOut: raw.zurueckgehalten,
		calibrationError: raw.kalibrierungsfehler,
		spread: raw.spreizung,
	}
}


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

/** Cancellation rates are stated from this share upward - see `cancellations`. */
export const NOTABLE_CANCELLATION_PERCENT = 17

const logistic = (value: number): number => 1 / (1 + Math.exp(-value))

const minutesBetween = (from: string, to: string): number =>
	(new Date(to).getTime() - new Date(from).getTime()) / 60_000

const treeValue = (root: TreeNode, features: number[]): number => {
	let node = root
	while (Array.isArray(node)) {
		const [feature, threshold, left, right] = node
		node = (features[feature] ?? 0) <= threshold ? left : right
	}
	return node
}

const quantileValue = (
	model: ArrivalQuantileSubModel, features: number[],
): number => model.baseline + model.trees.reduce<number>(
	(sum, tree) => sum + treeValue(tree, features), 0,
)

const apply = (model: SubModel, values: Record<string, number>): number => {
	const features = model.features.map(feature => values[feature] ?? 0)
	const total = model.algorithm === 'hist-gradient'
		? model.baseline + model.trees.reduce<number>(
			(sum, tree) => sum + treeValue(tree, features), 0)
		: model.intercept + features.reduce(
			(sum, value, index) => sum + (model.weights[index] ?? 0) * value, 0)
	// The correction is applied in LOGIT space, which is where it was fitted, so
	// this is the same arithmetic the Python side did rather than a re-derivation
	// of it. No correction means none is applied - see `SubModel.correction`.
	if (model.correction) {
		return logistic(model.correction.scale * total + model.correction.offset)
	}
	return logistic(total)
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
	return apply(model.transfer, {
		feederArrivalPunctual: feeder.arrivalPunctualPercent,
		feederArrivalP90: feeder.arrivalP90Minutes,
		feederCancelled: feeder.cancelledPercent,
		connectorDeparturePunctual: connector.departurePunctualPercent,
		connectorCancelled: connector.cancelledPercent,
		plannedGap: gapMinutes,
		slackAgainstFeederP90: slack - feeder.arrivalP90Minutes,
		logSlack: Math.log1p(Math.max(0, slack)),
		hourOfDay: departure.getHours(),
		isWeekend: departure.getDay() === 0 || departure.getDay() === 6 ? 1 : 0,
	})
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
	const out: Array<number | null> = []
	for (let index = 1; index < trains.length; index++) {
		const previous = trains[index - 1]
		const leg = trains[index]
		const feeder = table.lookup(previous, 'to')
		const connector = table.lookup(leg, 'from')
		out.push(feeder && connector
			? transferHoldProbability(
				feeder, connector, minutesBetween(previous.arrival, leg.departure),
				leg.departure, model,
			)
			: null)
	}
	return out
}

const clamp = (value: number, low = 0, high = 100): number =>
	Math.max(low, Math.min(high, value))

const reliabilityOf = (
	connection: Connection, table: DelayTable, model: ScoreModel,
	arrivalWindowModel?: ArrivalWindowModel,
): ConnectionScore => {
	const legs = ridden(connection)
	const empty: ConnectionScore = {
		reliability: null, uncovered: [], basis: null, observations: null, parts: [],
		lateness: null, arrivalP90Minutes: null, cancellations: [],
	}
	if (!legs.length) return empty

	const cancellations: ConnectionScore['cancellations'] = []
	for (const one of legs) {
		const exactRates = [table.lookup(one, 'from'), table.lookup(one, 'to')]
			.filter((record): record is DelayRecord => record?.basis === 'train')
			.map(record => record.cancelledPercent)
		const percent = exactRates.length > 0 ? Math.max(...exactRates) : 0
		if (percent >= NOTABLE_CANCELLATION_PERCENT
			&& !cancellations.some(existing => existing.line === one.line)) {
			cancellations.push({ line: one.line, percent })
		}
	}

	/** How a leg is named when the score cannot include it. */
	const nameOf = (leg: Leg): string =>
		REPLACEMENT_PRODUCTS.has(leg.product) ? `Ersatzverkehr (${leg.line})` : leg.line

	const parts: ReliabilityPart[] = []
	const uncovered: string[] = []
	let probability = 1

	// Each change is scored only when BOTH its trains have a record. One leg we
	// cannot measure removes that change and its neighbours' contribution from
	// the figure - it does not remove the figure. A journey is Muenchen to
	// Berlin plus a replacement bus for one stretch; the Muenchen-to-Berlin part
	// is still the part the traveller is choosing between.
	for (const [index, leg] of legs.entries()) {
		if (index === 0) continue
		const previous = legs[index - 1]
		const feeder = table.lookup(previous, 'to')
		const connector = table.lookup(leg, 'from')
		if (!feeder || !connector) {
			if (!feeder) uncovered.push(nameOf(previous))
			if (!connector) uncovered.push(nameOf(leg))
			continue
		}

		const gap = minutesBetween(previous.arrival, leg.departure)
		const held = transferHoldProbability(feeder, connector, gap, leg.departure, model)
		probability *= held
		parts.push({
			label: `Umstieg in ${leg.from}, ${Math.round(gap)} min`,
			probability: held,
			observations: Math.min(feeder.observations, connector.observations),
			basis: feeder.basis === connector.basis ? feeder.basis : 'mixed',
			minutes: Math.round(gap),
		})
	}

	const last = legs[legs.length - 1]
	const destination = table.lookup(last, 'to')

	// The arrival term is read at the destination - and when the last legs have
	// no record anywhere (the S-Bahn or bus to the door behind a Mindelheim ->
	// Berlin ICE), at the last train that has one. Those tail legs are named as
	// uncovered; the ICE's own arrival is the part the traveller is choosing,
	// and dropping it for the sake of an unlisted S-Bahn made the whole journey
	// "nicht bewertbar" (2026-09-06). The destination's own lateness figures
	// below do NOT move: they are a statement about the destination.
	let anchorIndex = legs.length - 1
	while (anchorIndex >= 0 && !table.lookup(legs[anchorIndex], 'to')) anchorIndex--
	for (const tail of legs.slice(anchorIndex + 1)) {
		if (!uncovered.includes(nameOf(tail))) uncovered.push(nameOf(tail))
	}
	if (anchorIndex >= 0) {
		const anchor = legs[anchorIndex]
		const arrivalRecord = table.lookup(anchor, 'to') as DelayRecord
		const arrivalTime = new Date(anchor.arrival)
		const onTime = apply(model.arrival, {
			arrivalPunctual: arrivalRecord.arrivalPunctualPercent,
			arrivalP90: arrivalRecord.arrivalP90Minutes,
			cancelled: arrivalRecord.cancelledPercent,
			hourOfDay: arrivalTime.getHours(),
			isWeekend: arrivalTime.getDay() === 0 || arrivalTime.getDay() === 6 ? 1 : 0,
		})
		probability *= onTime
		parts.push({
			label: `Ankunft in ${anchor.to}`,
			probability: onTime,
			observations: arrivalRecord.observations,
			basis: arrivalRecord.basis,
			minutes: null,
		})
	}

	// Lateness is read at the destination and is INDEPENDENT of the score above:
	// a journey whose changes cannot be measured still has a known arrival, so a
	// null reliability does not blank the minutes figure. The two are separate
	// answers to separate questions and fail separately.
	let lateness = table.lateness(last, 'to')

	// The window guard and the spread line are both stated on the interface.
	let arrivalP90Minutes = destination !== null && lateness !== null
		&& lateness.window === 'season'
		&& destination.arrivalP90Minutes - destination.arrivalMedianMinutes >= table.punctualUnderMinutes
		? destination.arrivalP90Minutes
		: null
	if (arrivalWindowModel && destination && lateness?.window === 'season') {
		const arrival = new Date(last.arrival)
		const values: Record<string, number> = {
			arrivalPunctual: destination.arrivalPunctualPercent,
			arrivalP90: destination.arrivalP90Minutes,
			cancelled: destination.cancelledPercent,
			hourOfDay: arrival.getHours(),
			isWeekend: arrival.getDay() === 0 || arrival.getDay() === 6 ? 1 : 0,
			arrivalMedian: destination.arrivalMedianMinutes,
			plannedDuration: minutesBetween(last.departure, last.arrival),
		}
		const features = arrivalWindowModel.features.map(feature => {
			const value = values[feature]
			if (value === undefined) throw new Error(`Arrival-window feature has no runtime value: ${feature}`)
			return value
		})
		const p50 = quantileValue(arrivalWindowModel.p50, features)
		const p90 = Math.max(
			p50,
			quantileValue(arrivalWindowModel.p90, features)
				+ arrivalWindowModel.p90OffsetMinutes,
		)
		lateness = { ...lateness, minutes: Math.round(p50) }
		arrivalP90Minutes = p90 - p50 >= table.punctualUnderMinutes ? Math.round(p90) : null
	}

	// Nothing measurable at all - a single unlisted leg, typically. Then the
	// honest answer really is nothing, because there is no rest of the journey.
	if (!parts.length) {
		return { ...empty, uncovered: [...new Set(uncovered)], lateness, arrivalP90Minutes, cancellations }
	}

	const bases = new Set(parts.map(part => part.basis))
	return {
		reliability: clamp(Math.round(probability * 100)),
		uncovered: [...new Set(uncovered)],
		basis: bases.size === 1 ? [...bases][0] : 'mixed',
		observations: Math.min(...parts.map(part => part.observations)),
		parts,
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
