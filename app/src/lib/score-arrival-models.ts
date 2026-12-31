// The two destination-delay quantile models beside the reliability score
// (`score.ts`): the offline arrival window and the live-forecast uncertainty.

import {
	assertKnownFeatures, quantilePair, runtimeFeatures,
	type ArrivalQuantileSubModel, type TreeNode,
} from './score-trees.js'

const ARRIVAL_WINDOW_TARGET = 'arrival-delay-minutes-given-not-cancelled'
const LIVE_ARRIVAL_TARGET = 'arrival-delay-minutes-from-live-db-forecast'

const ARRIVAL_WINDOW_FEATURES = new Set([
	'arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay', 'isWeekend',
	'arrivalMedian', 'plannedDuration',
])

const LIVE_ARRIVAL_CORE_KEYS = new Set([
	'forecastDelay', 'minutesUntilScheduledArrival', 'plannedElapsed',
	'destinationStopIndex', 'arrivalHour', 'isWeekend', 'isRegional',
])

const LIVE_ARRIVAL_V2_NULLABLE_KEYS = new Set([
	'histArrivalMedian', 'histArrivalP90', 'histArrivalPunctual', 'histCancelled',
	'latestPassedStopDelay', 'dbOptimismGap', 'recentDelayDelta',
])

const LIVE_ARRIVAL_V2_KEYS = new Set([
	...LIVE_ARRIVAL_CORE_KEYS,
	...LIVE_ARRIVAL_V2_NULLABLE_KEYS,
	'stopsRemaining',
	'cancelledEarlierStops',
])

interface RawQuantileSubModel {
	basis: number
	baeume: TreeNode[]
}

const quantileSubModel = (raw: RawQuantileSubModel): ArrivalQuantileSubModel =>
	({ baseline: raw.basis, trees: raw.baeume })

/** Local quantile models for additional minutes at the destination. */
export interface ArrivalWindowModel {
	schemaVersion: 1 | 2
	target: typeof ARRIVAL_WINDOW_TARGET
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
	p50: RawQuantileSubModel
	p90: RawQuantileSubModel
	p90OffsetMinutes?: number
	runtimeContract: { p90AtLeastP50?: boolean }
}

export type RawArrivalWindowArtifact = RawArrivalWindowModel | { model: RawArrivalWindowModel }

const supportedSchema = (raw: RawArrivalWindowModel): raw is RawArrivalWindowModel & { schemaVersion: 1 | 2 } =>
	raw.schemaVersion === 1 || raw.schemaVersion === 2

/** Schema 2 adds the p90 offset, and without a finite one it cannot be evaluated. */
const offsetFits = (raw: RawArrivalWindowModel): boolean =>
	raw.schemaVersion !== 2 || (typeof raw.p90OffsetMinutes === 'number' && Number.isFinite(raw.p90OffsetMinutes))

const arrivalWindowContractFits = (raw: RawArrivalWindowModel): boolean =>
	raw.target === ARRIVAL_WINDOW_TARGET && raw.runtimeContract.p90AtLeastP50 === true && offsetFits(raw)

/** Validate and map the offline quantile artifact into the runtime contract. */
export const createArrivalWindowModel = (artifact: RawArrivalWindowArtifact): ArrivalWindowModel => {
	const raw = 'model' in artifact ? artifact.model : artifact
	if (!supportedSchema(raw) || !arrivalWindowContractFits(raw)) {
		throw new Error('Arrival-window model has an unsupported runtime contract')
	}
	assertKnownFeatures(raw.merkmale, ARRIVAL_WINDOW_FEATURES, 'Arrival-window model')
	return {
		schemaVersion: raw.schemaVersion,
		target: ARRIVAL_WINDOW_TARGET,
		population: raw.population ?? null,
		features: raw.merkmale,
		p50: quantileSubModel(raw.p50),
		p90: quantileSubModel(raw.p90),
		p90OffsetMinutes: raw.p90OffsetMinutes ?? 0,
		p90AtLeastP50: true,
	}
}

/** p50/p90 minutes at the destination for the given runtime values. */
export const arrivalWindowQuantiles = (
	model: ArrivalWindowModel, values: Record<string, number>,
): { p50: number, p90: number } => {
	const features = runtimeFeatures(model.features, values, 'Arrival-window')
	return quantilePair(model.p50, model.p90, model.p90OffsetMinutes, features)
}

/** A local uncertainty model around DB's current destination prognosis. */
export interface LiveArrivalModel {
	schemaVersion: 1 | 2
	target: typeof LIVE_ARRIVAL_TARGET
	features: string[]
	horizons: number[]
	p50: ArrivalQuantileSubModel
	p90: ArrivalQuantileSubModel
	p90OffsetMinutes: number
	p90AtLeastP50: true
	dbForecastRemainsPrimary: true
}

export interface RawLiveArrivalModel {
	schemaVersion: number
	target: string
	merkmale: string[]
	horizons: number[]
	p50: RawQuantileSubModel
	p90: RawQuantileSubModel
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
	histArrivalMedian?: number
	histArrivalP90?: number
	histArrivalPunctual?: number
	histCancelled?: number
	latestPassedStopDelay?: number
	dbOptimismGap?: number
	recentDelayDelta?: number
	stopsRemaining?: number
	cancelledEarlierStops?: number
}

export interface LiveArrivalWindow {
	p50DelayMinutes: number
	p90DelayMinutes: number
}

const supportedLiveSchema = (raw: RawLiveArrivalModel): raw is RawLiveArrivalModel & { schemaVersion: 1 | 2 } =>
	raw.schemaVersion === 1 || raw.schemaVersion === 2

const liveContractFits = (raw: RawLiveArrivalModel): boolean =>
	raw.target === LIVE_ARRIVAL_TARGET
	&& raw.runtimeContract.p90AtLeastP50 === true
	&& raw.runtimeContract.dbForecastRemainsPrimary === true

const horizonsFit = (horizons: unknown): boolean =>
	Array.isArray(horizons) && horizons.length > 0 && horizons.every(horizon => Number.isFinite(horizon))

/** Validate the fail-safe contract before a forecast artifact can affect UI. */
export const createLiveArrivalModel = (raw: RawLiveArrivalModel): LiveArrivalModel => {
	if (!supportedLiveSchema(raw) || !liveContractFits(raw) || !Number.isFinite(raw.p90OffsetMinutes) || !horizonsFit(raw.horizons)) {
		throw new Error('Live-arrival model has an unsupported runtime contract')
	}
	const allowedFeatures = raw.schemaVersion === 2 ? LIVE_ARRIVAL_V2_KEYS : LIVE_ARRIVAL_CORE_KEYS
	assertKnownFeatures(raw.merkmale, allowedFeatures, 'Live-arrival model')
	return {
		schemaVersion: raw.schemaVersion,
		target: LIVE_ARRIVAL_TARGET,
		features: raw.merkmale,
		horizons: [...raw.horizons].sort((left, right) => left - right),
		p50: quantileSubModel(raw.p50),
		p90: quantileSubModel(raw.p90),
		p90OffsetMinutes: raw.p90OffsetMinutes,
		p90AtLeastP50: true,
		dbForecastRemainsPrimary: true,
	}
}

/** Whether `minutes` falls outside the measured horizons, or none were measured. */
const outsideHorizons = (horizons: number[], minutes: number): boolean => {
	const minimum = horizons[0]
	const maximum = horizons.at(-1)
	if (minimum === undefined || maximum === undefined) {
		return true
	}
	return minutes < minimum || minutes > maximum
}

/** Predict only inside the measured horizon; unknown remains unknown. */
export const liveArrivalWindow = (
	model: LiveArrivalModel, input: LiveArrivalInput,
): LiveArrivalWindow | null => {
	if (outsideHorizons(model.horizons, input.minutesUntilScheduledArrival)) {
		return null
	}
	const values: Record<string, number | undefined> = { ...input }
	const usable = (value: number, feature: string): boolean =>
		Number.isFinite(value)
		|| (model.schemaVersion === 2 && LIVE_ARRIVAL_V2_NULLABLE_KEYS.has(feature) && Number.isNaN(value))
	const features = runtimeFeatures(model.features, values, 'Live-arrival', usable)
	const { p50, p90 } = quantilePair(model.p50, model.p90, model.p90OffsetMinutes, features)
	return {
		p50DelayMinutes: Math.round(p50),
		p90DelayMinutes: Math.round(p90),
	}
}
