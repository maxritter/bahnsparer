// The fitted reliability model (`score.ts`): its runtime shape, the mapping
// from the artifact `scripts/fit-verbindungs-score.py` writes, and evaluation.

import { assertKnownFeatures, logistic, treeSum, type TreeNode } from './score-trees.js'

const HIST_GRADIENT = 'hist-gradient'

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
	/**
	 * Seasonal corrections by calendar month (1-12), fitted on the same month a
	 * year earlier. A month without its own entry uses `correction`.
	 */
	monthlyCorrections?: Partial<Record<number, CalibrationCorrection>>
}

/** The compact histogram-gradient model selected by the held-out benchmark. */
export interface TreeSubModel {
	algorithm: typeof HIST_GRADIENT
	features: string[]
	baseline: number
	trees: TreeNode[]
	correction: CalibrationCorrection | null
	monthlyCorrections?: Partial<Record<number, CalibrationCorrection>>
}

export type SubModel = LinearSubModel | TreeSubModel

const SCORE_FEATURES = new Set([
	'feederArrivalPunctual', 'feederArrivalP90', 'feederCancelled',
	'connectorDeparturePunctual', 'connectorCancelled', 'plannedGap',
	'slackAgainstFeederP90', 'logSlack', 'hourOfDay', 'isWeekend',
	'arrivalPunctual', 'arrivalP90', 'cancelled',
])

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

interface RawCorrection {
	skalierung: number
	verschiebung: number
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
		umstieg: RawCorrection
		ankunft: RawCorrection
	}
	/** Seasonal corrections keyed by two-digit calendar month ("01".."12"). */
	korrekturNachMonat?: Record<string, {
		umstieg: RawCorrection
		ankunft: RawCorrection
	}>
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
	verfahren: typeof HIST_GRADIENT
	merkmale: string[]
	basis: number
	baeume: TreeNode[]
}

type RawSubModel = RawLinearSubModel | RawTreeSubModel

const subModel = (
	raw: RawSubModel, correction: CalibrationCorrection | null,
): SubModel => {
	if (raw.verfahren === HIST_GRADIENT) {
		return {
			algorithm: HIST_GRADIENT, features: raw.merkmale,
			baseline: raw.basis, trees: raw.baeume, correction,
		}
	}
	return {
		algorithm: 'linear', features: raw.merkmale,
		weights: raw.gewichte, intercept: raw.achsenabschnitt, correction,
	}
}

const correctionOf = (raw: RawCorrection | undefined): CalibrationCorrection | null =>
	raw ? { scale: raw.skalierung, offset: raw.verschiebung } : null

const monthlyCorrectionsOf = (
	raw: RawScoreModel['korrekturNachMonat'], part: 'umstieg' | 'ankunft',
): Partial<Record<number, CalibrationCorrection>> | undefined => {
	if (!raw) {
		return undefined
	}
	const corrections: Partial<Record<number, CalibrationCorrection>> = {}
	for (const [month, entry] of Object.entries(raw)) {
		const number = Number(month)
		const correction = correctionOf(entry[part])
		if (Number.isInteger(number) && number >= 1 && number <= 12 && correction) {
			corrections[number] = correction
		}
	}
	return corrections
}

const withMonthly = (
	model: SubModel, monthly: Partial<Record<number, CalibrationCorrection>> | undefined,
): SubModel => monthly ? { ...model, monthlyCorrections: monthly } : model

export const createScoreModel = (raw: RawScoreModel): ScoreModel => {
	assertKnownFeatures(raw.umstieg.merkmale, SCORE_FEATURES, 'Transfer score model')
	assertKnownFeatures(raw.ankunft.merkmale, SCORE_FEATURES, 'Arrival score model')
	return {
		minTransferMinutes: raw.mindestUmstiegMinuten,
		transfer: withMonthly(
			subModel(raw.umstieg, correctionOf(raw.korrektur?.umstieg)),
			monthlyCorrectionsOf(raw.korrekturNachMonat, 'umstieg'),
		),
		arrival: withMonthly(
			subModel(raw.ankunft, correctionOf(raw.korrektur?.ankunft)),
			monthlyCorrectionsOf(raw.korrekturNachMonat, 'ankunft'),
		),
		window: { from: raw.von, to: raw.bis },
		heldOut: raw.zurueckgehalten,
		calibrationError: raw.kalibrierungsfehler,
		spread: raw.spreizung,
	}
}

const logit = (model: SubModel, features: number[]): number => {
	if (model.algorithm === HIST_GRADIENT) {
		return model.baseline + treeSum(model.trees, features)
	}
	return model.intercept + features.reduce(
		(sum, value, index) => sum + (model.weights[index] ?? 0) * value, 0)
}

/**
 * `month` is the travel month (1-12). A seasonal correction for that month wins
 * over the pooled one; without either, no correction is applied.
 */
export const applySubModel = (
	model: SubModel, values: Record<string, number>, month?: number,
): number => {
	const features = model.features.map(feature => values[feature] ?? 0)
	const total = logit(model, features)
	// The correction is applied in LOGIT space, which is where it was fitted, so
	// this is the same arithmetic the Python side did rather than a re-derivation
	// of it. No correction means none is applied - see `SubModel.correction`.
	const correction = (month === undefined ? undefined : model.monthlyCorrections?.[month])
		?? model.correction
	if (correction) {
		return logistic(correction.scale * total + correction.offset)
	}
	return logistic(total)
}
