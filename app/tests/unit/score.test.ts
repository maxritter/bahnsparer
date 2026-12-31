import { describe, expect, it } from 'vitest'
import { createDelayTable, type RawDelayTable } from '../../src/lib/delay-table.js'
import {
	createArrivalWindowModel, createLiveArrivalModel, liveArrivalWindow,
	loadArrivalWindowModel, loadLiveArrivalModel, loadScoreModel, scoreConnection,
	legTransferProbabilities, type ArrivalWindowModel, type ScoreModel,
} from '../../src/lib/score.js'
import { applySubModel, createScoreModel } from '../../src/lib/score-model.js'
import { treeValue } from '../../src/lib/score-trees.js'
import type { Connection, Leg } from '../../src/lib/types.js'
import { makeLeg } from '../support/factories.js'

const leg = (over: Partial<Leg> = {}): Leg => makeLeg({
	line: 'ICE 1005',
	number: '1005',
	from: 'Berlin Hbf',
	to: 'Frankfurt (Main) Hbf',
	fromExtId: '8098160',
	toExtId: '8000105',
	departure: '2026-09-15T08:00:00',
	arrival: '2026-09-15T12:00:00',
	...over,
})

const connection = (legs: Leg[], over: Partial<Connection> = {}): Connection => ({
	departure: legs[0].departure,
	arrival: legs[legs.length - 1].arrival,
	durationMs: new Date(legs[legs.length - 1].arrival).getTime()
		- new Date(legs[0].departure).getTime(),
	changes: legs.filter(one => one.product !== 'WALK').length - 1,
	price: 63.9,
	legs,
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	cancelled: false,
	hasPartialPrice: false,
	...over,
} as Connection)

/** Everything known and identical, so the arithmetic is checkable by hand. */
const table = (over: Partial<RawDelayTable['zuege']> = {}) => createDelayTable({
	von: '2026-01',
	bis: '2026-07',
	quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
	lizenz: 'CC BY 4.0',
	minBeobachtungen: 30,
	puenktlichUnterMinuten: 6,
	felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
		'ausfall', 'beobachtungen'],
	zuege: {
		// 60% punctual, p90 20 min, median 5 min, 0% cancelled on every row. The
		// observation counts differ on purpose - 200, 300 and 100 - so a test that
		// claims the score reports the THINNEST one can fail if it reports the
		// largest.
		'8000105': { ICE1005: '1o.k.5.1o.0.5k', ICE599: '1o.k.5.1o.0.8c' },
		'8098160': { ICE1005: '1o.k.5.1o.0.5k' },
		'8000261': { ICE599: '1o.k.5.1o.0.2s' },
		...over,
	},
	basis: { '8000105': { RE: '1e.u.7.1e.1.a9' } },
})

/** Weights chosen so each term's effect is separable by hand. */
const model: ScoreModel = {
	minTransferMinutes: 5,
	transfer: {
		features: ['feederArrivalPunctual', 'feederArrivalP90', 'feederCancelled',
			'connectorDeparturePunctual', 'connectorCancelled',
			'plannedGap', 'slackAgainstFeederP90', 'logSlack', 'hourOfDay', 'isWeekend'],
		weights: [0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0],
		intercept: 0,
		correction: null,
	},
	arrival: {
		features: ['arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay', 'isWeekend'],
		weights: [0, 0, 0, 0, 0],
		intercept: 0,
		correction: null,
	},
	window: { from: '2026-01', to: '2026-05' },
	heldOut: ['2026-06', '2026-07'],
	calibrationError: 1.97,
	spread: 59.4,
}

/**
 * DB returns local wall-clock times with no zone suffix, so the fixtures have to
 * as well. Building the second leg's departure with `toISOString()` shifts it by
 * the runner's offset and makes every gap negative.
 */
const localIso = (at: Date): string => {
	const pad = (value: number): string => String(value).padStart(2, '0')
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
		+ `T${pad(at.getHours())}:${pad(at.getMinutes())}:00`
}

const twoLegs = (gapMinutes: number): Leg[] => {
	const first = leg({ arrival: '2026-09-15T12:00:00' })
	const departure = new Date(new Date(first.arrival).getTime() + gapMinutes * 60_000)
	return [first, leg({
		line: 'ICE 599', number: '599', from: 'Frankfurt (Main) Hbf', to: 'München Hbf',
		fromExtId: '8000105', toExtId: '8000261',
		departure: localIso(departure),
		arrival: '2026-09-15T16:00:00',
	})]
}

describe('the summer correction', () => {
	// ⛔ A NON-ZERO intercept, and it is the whole point of this fixture.
	//
	// The shared `model` above has every arrival weight and its intercept at
	// zero, so `total` inside `apply()` is exactly 0 - and `scale * 0` is 0 for
	// any scale at all. Tests built on that fixture pass whether or not the
	// multiplication is there, which makes them tautologies. An intercept of 1
	// is what makes the scale observable.
	const withIntercept = {
		...model, arrival: { ...model.arrival, intercept: 1 },
	}
	const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value))

	it('is applied in logit space when the fit shipped one', () => {
		// Its presence must change the answer - a correction that did nothing
		// would be indistinguishable from not having one.
		const plain = scoreConnection(connection([leg()]), table(), model)
		const corrected = scoreConnection(connection([leg()]), table(), {
			...model,
			arrival: { ...model.arrival, correction: { scale: 1, offset: -2 } },
		})
		expect(corrected.reliability).toBeLessThan(plain.reliability!)
	})

	it('MULTIPLIES by the scale rather than only adding the offset', () => {
		// The mutation this catches: dropping `scale *` from `apply()`. With a
		// linear sum of 1, a scale of 2 must give sigmoid(2), not sigmoid(1).
		const scaled = scoreConnection(connection([leg()]), table(), {
			...withIntercept,
			arrival: { ...withIntercept.arrival, correction: { scale: 2, offset: 0 } },
		})
		expect(scaled.reliability!).toBeCloseTo(100 * sigmoid(2), 0)
		expect(scaled.reliability!).not.toBeCloseTo(100 * sigmoid(1), 0)
	})

	it('adds the offset rather than only scaling', () => {
		// And the mirror mutation: dropping `+ offset`.
		const shifted = scoreConnection(connection([leg()]), table(), {
			...withIntercept,
			arrival: { ...withIntercept.arrival, correction: { scale: 1, offset: -1.5 } },
		})
		expect(shifted.reliability!).toBeCloseTo(100 * sigmoid(-0.5), 0)
	})

	it('matches the calibrator arithmetic on a worked example', () => {
		// The arithmetic the Python side does, checked by hand. If the two ever
		// diverge, every corrected score in the app is wrong by a silent amount.
		const shipped = scoreConnection(connection([leg()]), table(), {
			...withIntercept,
			arrival: {
				...withIntercept.arrival,
				correction: { scale: 1.03766, offset: -0.000325 },
			},
		})
		expect(shipped.reliability!).toBeCloseTo(100 * sigmoid(1.03766 - 0.000325), 0)
	})

	it('changes nothing when the fit shipped none', () => {
		// Absence means "measured, did not help" - not "apply a neutral one".
		const plain = scoreConnection(connection([leg()]), table(), model)
		const explicit = scoreConnection(connection([leg()]), table(), {
			...model, arrival: { ...model.arrival, correction: null },
		})
		expect(explicit.reliability).toBe(plain.reliability)
	})

	it('uses the seasonal correction of the travel month over the pooled one', () => {
		// The fixture travels in September; only month 9 may be read.
		const seasonal = scoreConnection(connection([leg()]), table(), {
			...withIntercept,
			arrival: {
				...withIntercept.arrival,
				correction: { scale: 1, offset: 0 },
				monthlyCorrections: { 9: { scale: 1, offset: -1.5 }, 10: { scale: 1, offset: 3 } },
			},
		})
		expect(seasonal.reliability!).toBeCloseTo(100 * sigmoid(-0.5), 0)
	})

	it('falls back to the pooled correction for a month without its own', () => {
		const pooled = scoreConnection(connection([leg()]), table(), {
			...withIntercept,
			arrival: {
				...withIntercept.arrival,
				correction: { scale: 1, offset: -1.5 },
				monthlyCorrections: { 12: { scale: 1, offset: 3 } },
			},
		})
		expect(pooled.reliability!).toBeCloseTo(100 * sigmoid(-0.5), 0)
	})

	it('reads monthly corrections from the artifact by two-digit month', () => {
		const raw = {
			von: '2024-07', bis: '2026-09', zurueckgehalten: ['2026-10', '2026-11'],
			mindestUmstiegMinuten: 5,
			umstieg: { verfahren: 'hist-gradient' as const, merkmale: ['plannedGap'], basis: 0, baeume: [] },
			ankunft: { verfahren: 'hist-gradient' as const, merkmale: ['arrivalPunctual'], basis: 1, baeume: [] },
			korrektur: {
				umstieg: { skalierung: 1, verschiebung: 0 },
				ankunft: { skalierung: 1, verschiebung: 0 },
			},
			korrekturNachMonat: {
				'09': {
					umstieg: { skalierung: 0.9, verschiebung: 0.2 },
					ankunft: { skalierung: 1, verschiebung: -1.5 },
				},
			},
			kalibrierungsfehler: 1.6, spreizung: 80,
		}
		const parsed = createScoreModel(raw)
		expect(parsed.arrival.monthlyCorrections?.[9]).toEqual({ scale: 1, offset: -1.5 })
		expect(parsed.transfer.monthlyCorrections?.[9]).toEqual({ scale: 0.9, offset: 0.2 })
		expect(applySubModel(parsed.arrival, { arrivalPunctual: 0 }, 9)).toBeCloseTo(sigmoid(-0.5), 6)
		expect(applySubModel(parsed.arrival, { arrivalPunctual: 0 }, 3)).toBeCloseTo(sigmoid(1), 6)
	})
})

describe('the reliability score', () => {
	it('evaluates a compact gradient tree before applying calibration', () => {
		const treeModel = {
			...model,
			arrival: {
				algorithm: 'hist-gradient',
				features: ['arrivalPunctual'],
				baseline: 0,
				trees: [[0, 50, -1, 1]],
				correction: null,
			},
		} as unknown as ScoreModel
		const scored = scoreConnection(connection([leg()]), table(), treeModel)

		// The table says 60%, so the right leaf contributes +1: sigmoid(1).
		expect(scored.reliability!).toBeCloseTo(73, 0)
	})

	it('is the product of every change holding and the final arrival', () => {
		// Only the slack term is weighted, at 0.1. A 45-minute change is 40 minutes
		// of slack against a feeder p90 of 20, so the term is 20 -> logit 2.0 ->
		// 0.8808. Every arrival weight is zero, so that term is logistic(0) = 0.5.
		const scored = scoreConnection(connection(twoLegs(45)), table(), model)
		expect(scored.reliability).not.toBeNull()
		expect(scored.reliability!).toBeCloseTo(100 * 0.880797 * 0.5, 0)
	})

	it('is the arrival term alone on a direct connection', () => {
		const scored = scoreConnection(connection([leg()]), table(), model)
		expect(scored.reliability!).toBeCloseTo(50, 5)
	})

	it('falls as the change gets tighter, which is the whole mechanism', () => {
		const generous = scoreConnection(connection(twoLegs(45)), table(), model)
		const tight = scoreConnection(connection(twoLegs(8)), table(), model)
		expect(tight.reliability!).toBeLessThan(generous.reliability!)
	})

	it('is null only when NOTHING about the journey can be measured', () => {
		// One leg, and its station is unknown, so there is no rest of the journey
		// to fall back on. Scoring it from a national average would be the silent
		// default the score exists to avoid.
		const scored = scoreConnection(connection([leg({ toExtId: '8000999' })]), table(), model)
		expect(scored.reliability).toBeNull()
		expect(scored.uncovered).toEqual(['ICE 1005'])
	})

	it('scores the measurable legs when one leg cannot be traced', () => {
		// A replacement bus has no delay record anywhere, but the ICE legs around
		// it do. Blanking the whole journey threw away the part we know, which is
		// the part the traveller is choosing between.
		const [first, second] = twoLegs(25)
		const bus = leg({
			line: 'Bus SEV', product: 'BUS', category: 'Bsv', number: 'SEV',
			from: 'München Hbf', to: 'Rosenheim',
			fromExtId: '8000261', toExtId: '8000999',
			departure: second.arrival, arrival: '2026-09-15T17:00:00',
		})
		const scored = scoreConnection(connection([first, second, bus]), table(), model)
		expect(scored.reliability).not.toBeNull()
		expect(scored.uncovered).toEqual(['Ersatzverkehr (Bus SEV)'])
		expect(scored.parts.some(part => part.label.startsWith('Umstieg'))).toBe(true)
	})

	it('reads the arrival at the last measurable train when the final legs are unlisted', () => {
		// Mindelheim-style: the ICE has a record at its arrival, the S-Bahn to
		// the door has none anywhere. Before, the score existed only through the
		// change (none here) and went null; the ICE's own arrival - the part the
		// traveller is choosing - was thrown away.
		const ice = leg()
		const sBahn = leg({
			line: 'S 5', product: 'SBAHN', category: 'S', number: '5',
			from: 'Frankfurt (Main) Hbf', to: 'Frankfurt Süd',
			fromExtId: '8000105', toExtId: '8000999',
			departure: '2026-09-15T12:15:00', arrival: '2026-09-15T12:30:00',
		})
		const scored = scoreConnection(connection([ice, sBahn]), table(), model)
		// Every arrival weight is zero, so the term is logistic(0) = 0.5.
		expect(scored.reliability).toBe(50)
		expect(scored.parts.map(part => part.label)).toEqual(['Ankunft in Frankfurt (Main) Hbf'])
		expect(scored.uncovered).toEqual(['S 5'])
		// The minutes figure is a statement about the destination, and the
		// destination is unlisted: it stays null rather than borrowing the ICE's.
		expect(scored.lateness).toBeNull()
		expect(scored.arrivalP90Minutes).toBeNull()
	})

	it('reports that it fell back to the category when it did', () => {
		const regional = [leg({ line: 'RE 55', category: 'RE', number: '55' })]
		const scored = scoreConnection(connection(regional), table(), model)
		expect(scored.reliability).not.toBeNull()
		expect(scored.basis).toBe('category')
	})

	it('keeps a regional transfer labelled as regional', () => {
		const regionalTable = createDelayTable({
			von: '2026-01',
			bis: '2026-07',
			quelle: 'test',
			lizenz: 'CC BY 4.0',
			minBeobachtungen: 30,
			puenktlichUnterMinuten: 6,
			felder: [],
			zuege: {},
			basis: {},
			nahverkehr: {
				'8098160': '1e.u.7.1e.1.a9',
				'8000105': '1e.u.7.1e.1.a9',
				'8000261': '1e.u.7.1e.1.a9',
			},
		})
		const [first, second] = twoLegs(25).map(one => ({
			...one,
			line: 'RE 55',
			product: 'REGIONAL' as const,
			category: 'RE',
			number: '55',
		}))
		const scored = scoreConnection(connection([first, second]), regionalTable, model)

		expect(scored.parts[0].basis).toBe('regional')
		expect(scored.basis).toBe('regional')
	})

	it('carries the smallest observation count behind it, not the largest', () => {
		// The figure is only as good as its thinnest input, and a surface that
		// quotes an observation count must not quote the flattering one.
		// The change sees 200 and 300; the arrival sees 100. The thinnest wins.
		const scored = scoreConnection(connection(twoLegs(25)), table(), model)
		expect(scored.observations).toBe(100)
	})

	it('ignores walking sections when pairing up changes', () => {
		// A Fussweg between two platforms is not a train and has no record. Treating
		// it as a leg would make every station-change connection unscoreable.
		const [first, second] = twoLegs(25)
		const walk = leg({
			line: 'Fussweg', product: 'WALK', category: null, number: null,
			from: 'Frankfurt (Main) Hbf', to: 'Frankfurt (Main) Hbf',
			fromExtId: '8000105', toExtId: '8000105',
			departure: first.arrival, arrival: first.arrival,
		})
		const scored = scoreConnection(connection([first, walk, second]), table(), model)
		expect(scored.reliability).not.toBeNull()
	})
})

describe('legTransferProbabilities', () => {
	it('is the SAME arithmetic the connection score uses, not a second copy', () => {
		// The live journey companion and the search list must never answer the
		// same question two different ways. Both read this one function, so a
		// drift between them fails here rather than on a traveller's screen.
		const legs = twoLegs(30)
		const [live] = legTransferProbabilities(legs, table(), model)
		const scored = scoreConnection(connection(legs), table(), model)

		expect(live).not.toBeNull()
		expect(live).toBeCloseTo(scored.parts[0].probability, 12)
	})

	it('reads the planned window, so a wider gap holds more often', () => {
		const tight = legTransferProbabilities(twoLegs(10), table(), model)[0]
		const roomy = legTransferProbabilities(twoLegs(60), table(), model)[0]

		expect(tight).not.toBeNull()
		expect(roomy as number).toBeGreaterThan(tight as number)
	})

	it('is null for a change whose trains have no record, never a default', () => {
		// An unmeasured change must not silently score as an average one - the
		// same rule `docs/reliability-score.md` sets for the national fallback.
		// The onward train leaves a station the table does not carry at all, so
		// neither the train layer nor the station-keyed regional layer answers.
		const [first, second] = twoLegs(30)
		const unlisted = { ...second, fromExtId: '8999999', from: 'Nirgendwo Hbf' }
		const probabilities = legTransferProbabilities([first, unlisted], table(), model)

		expect(probabilities).toEqual([null])
	})

	it('returns one entry per change, aligned to the changes not the legs', () => {
		expect(legTransferProbabilities(twoLegs(30), table(), model)).toHaveLength(1)
		expect(legTransferProbabilities([leg()], table(), model)).toHaveLength(0)
	})

	it('ignores walking legs, so a Fussweg does not become a change', () => {
		const [first, second] = twoLegs(25)
		const walk = leg({
			line: 'Fussweg', product: 'WALK', category: null, number: null,
			from: 'Frankfurt (Main) Hbf', to: 'Frankfurt (Main) Hbf',
			fromExtId: '8000105', toExtId: '8000105',
			departure: first.arrival, arrival: first.arrival,
		})

		expect(legTransferProbabilities([first, walk, second], table(), model)).toHaveLength(1)
	})
})

describe('what the score does NOT do', () => {
	it('has no composite figure beside the reliability one', async () => {
		// A Komfort-Score combining Auslastung, Umstiege, Reisezeit and
		// Umstiegsdauer existed and was removed on 2026-08-12: a number assembled
		// from four other numbers cannot be read without a paragraph explaining
		// the assembly. Asserted on the module's surface so it cannot creep back
		// in under another name.
		const module = await import('../../src/lib/score.js')
		expect(Object.keys(module)).not.toContain('COMFORT_WEIGHTS')
		const scored = scoreConnection(connection([leg()]), table(), model)
		expect(scored).not.toHaveProperty('comfort')
	})
})

describe('spread and cancellations for the decision level', () => {
	it('reports the season p90 when it clears the median by DB\'s own lateness line', () => {
		// Destination row: median 5, p90 20 - a 15-minute spread against the
		// table's 6-minute punctuality line. That is the "gibt es Ausreisser?"
		// case the median alone hides.
		const scored = scoreConnection(connection([leg()]), table(), model)
		expect(scored.arrivalP90Minutes).toBe(20)
	})

	it('stays silent when p90 and median nearly agree', () => {
		// median 5, p90 8: a 3-minute spread is under the 6-minute line and the
		// median already says everything.
		const scored = scoreConnection(connection([leg()]), table({
			'8000105': { ICE1005: '1o.8.5.1o.0.5k' },
		}), model)
		expect(scored.arrivalP90Minutes).toBeNull()
	})

	it('stays silent when the recent window overrides the median', () => {
		// The recent layer carries no p90, so pairing a recent median with a
		// season p90 would silently mix two windows in one sentence.
		const withRecent = createDelayTable({
			von: '2026-01', bis: '2026-07',
			quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
			lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
			felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
				'ausfall', 'beobachtungen'],
			zuege: { '8000105': { ICE1005: '1o.k.5.1o.0.5k' }, '8098160': { ICE1005: '1o.k.5.1o.0.5k' } },
			basis: {},
			aktuell: {
				tage: 30, bis: '2026-08-01', minBeobachtungen: 10,
				felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
				zuege: { '8000105': { ICE1005: 'c.14.u' } },
				basis: {},
			},
		})
		const scored = scoreConnection(connection([leg()]), withRecent, model)
		expect(scored.lateness?.window).toBe('recent')
		expect(scored.arrivalP90Minutes).toBeNull()
	})

	it('names a train cancelled notably often, and only from the top decile up', () => {
		// 17 % is the measured p90 of the shipped table's own rows (2026-08-20,
		// n=9785: p50 6, p90 17). One point under it stays ordinary DB reality.
		const notable = scoreConnection(connection([leg()]), table({
			'8000105': { ICE1005: '1o.k.5.1o.h.5k' },
		}), model)
		expect(notable.cancellations).toEqual([{ line: 'ICE 1005', percent: 17 }])

		const ordinary = scoreConnection(connection([leg()]), table({
			'8000105': { ICE1005: '1o.k.5.1o.g.5k' },
		}), model)
		expect(ordinary.cancellations).toEqual([])
	})

	it('names a cancelled-often train once, not once per leg', () => {
		// Both ends of the two-leg journey read the same ICE 599 rows; the
		// sentence about that train must not repeat.
		const scored = scoreConnection(connection(twoLegs(20)), table({
			'8000105': { ICE1005: '1o.k.5.1o.0.5k', ICE599: '1o.k.5.1o.h.8c' },
			'8000261': { ICE599: '1o.k.5.1o.h.2s' },
		}), model)
		expect(scored.cancellations).toEqual([{ line: 'ICE 599', percent: 17 }])
	})

	it('does not attribute a category fallback cancellation rate to one train', () => {
		const fallback = createDelayTable({
			von: '2026-01', bis: '2026-07',
			quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
			lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
			felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
				'ausfall', 'beobachtungen'],
			zuege: {},
			basis: {
				'8098160': { RE: '1e.k.5.1e.h.a9' },
				'8000105': { RE: '1e.k.5.1e.h.a9' },
			},
		})
		const scored = scoreConnection(connection([
			leg({ line: 'RE 55', product: 'REGIONAL', category: 'RE', number: '55' }),
		]), fallback, model)

		expect(scored.basis).toBe('category')
		expect(scored.cancellations).toEqual([])
	})
})

describe('the trained destination-arrival window', () => {
	const arrivalWindow: ArrivalWindowModel = {
		schemaVersion: 2,
		target: 'arrival-delay-minutes-given-not-cancelled',
		population: 'test-destination-segments',
		features: [
			'arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay',
			'isWeekend', 'arrivalMedian', 'plannedDuration',
		],
		p50: { baseline: 8, trees: [] },
		p90: { baseline: 28, trees: [] },
		p90OffsetMinutes: 0,
		p90AtLeastP50: true,
	}

	it('replaces the raw season median and p90 with the trained quantiles', () => {
		const scored = scoreConnection(connection([leg()]), table(), model, arrivalWindow)

		expect(scored.lateness?.minutes).toBe(8)
		expect(scored.arrivalP90Minutes).toBe(28)
	})

	it('refuses a crossing p90 instead of showing an impossible earlier tail', () => {
		const scored = scoreConnection(connection([leg()]), table(), model, {
			...arrivalWindow,
			p50: { baseline: 30, trees: [] },
			p90: { baseline: 20, trees: [] },
		})

		expect(scored.lateness?.minutes).toBe(30)
		expect(scored.arrivalP90Minutes).toBeNull()
	})

	it('applies the calibration offset before enforcing p90 at least p50', () => {
		const scored = scoreConnection(connection([leg()]), table(), model, {
			...arrivalWindow,
			p50: { baseline: 8, trees: [] },
			p90: { baseline: 24, trees: [] },
			p90OffsetMinutes: 5,
		})

		expect(scored.lateness?.minutes).toBe(8)
		expect(scored.arrivalP90Minutes).toBe(29)
	})

	it('loads the promoted pinned artifact with both quantile ensembles', async () => {
		const [shipped, reliability] = await Promise.all([
			loadArrivalWindowModel(), loadScoreModel(),
		])

		expect(shipped.schemaVersion).toBe(2)
		expect(shipped.population).toMatch(/destination|segment/)
		expect(shipped.features).toContain('plannedDuration')
		expect(shipped.p50.trees.length).toBeGreaterThan(0)
		expect(shipped.p90.trees.length).toBeGreaterThan(0)
		expect(Number.isFinite(shipped.p90OffsetMinutes)).toBe(true)
		expect(reliability.transfer.features).toContain('plannedGap')
	})

	it('uses the shipped quantiles instead of merely loading an unused artifact', async () => {
		const shipped = await loadArrivalWindowModel()
		const raw = scoreConnection(connection([leg()]), table(), model)
		const modeled = scoreConnection(connection([leg()]), table(), model, shipped)

		expect([
			modeled.lateness?.minutes, modeled.arrivalP90Minutes,
		]).not.toEqual([
			raw.lateness?.minutes, raw.arrivalP90Minutes,
		])
	})

	it('rejects an artifact whose runtime contract is not fail-safe', () => {
		expect(() => createArrivalWindowModel({
			schemaVersion: 2,
			target: 'arrival-delay-minutes-given-not-cancelled',
			population: 'test',
			merkmale: [],
			p50: { basis: 0, baeume: [] },
			p90: { basis: 0, baeume: [] },
			p90OffsetMinutes: 0,
			runtimeContract: {},
	})).toThrow(/unsupported runtime contract/)
	})

	it('rejects a v2 artifact without its calibrated p90 offset', () => {
		expect(() => createArrivalWindowModel({
			schemaVersion: 2,
			target: 'arrival-delay-minutes-given-not-cancelled',
			population: 'test',
			merkmale: [],
			p50: { basis: 0, baeume: [] },
			p90: { basis: 0, baeume: [] },
			runtimeContract: { p90AtLeastP50: true },
		})).toThrow(/unsupported runtime contract/)
	})

	it('rejects unknown feature names instead of silently filling them with zero', () => {
		expect(() => createArrivalWindowModel({
			schemaVersion: 2,
			target: 'arrival-delay-minutes-given-not-cancelled',
			population: 'test',
			merkmale: ['futureFeature'],
			p50: { basis: 0, baeume: [] },
			p90: { basis: 0, baeume: [] },
			p90OffsetMinutes: 0,
			runtimeContract: { p90AtLeastP50: true },
		})).toThrow(/unknown features: futureFeature/)
	})
})

describe('the live arrival uncertainty model', () => {
	const artifact = {
		schemaVersion: 1,
		target: 'arrival-delay-minutes-from-live-db-forecast',
		merkmale: [
			'forecastDelay', 'minutesUntilScheduledArrival', 'plannedElapsed',
			'destinationStopIndex', 'arrivalHour', 'isWeekend', 'isRegional',
		],
		horizons: [15, 30, 60, 120, 360],
		p50: { basis: 8, baeume: [] },
		p90: { basis: 20, baeume: [] },
		p90OffsetMinutes: 2,
		runtimeContract: { p90AtLeastP50: true, dbForecastRemainsPrimary: true },
	}

	it('returns a local p50/p90 only inside the measured pre-arrival horizon', () => {
		const model = createLiveArrivalModel(artifact)
		const input = {
			forecastDelay: 5, minutesUntilScheduledArrival: 60, plannedElapsed: 240,
			destinationStopIndex: 12, arrivalHour: 18, isWeekend: 0, isRegional: 0,
		}
		expect(liveArrivalWindow(model, input)).toEqual({
			p50DelayMinutes: 8, p90DelayMinutes: 22,
		})
		expect(liveArrivalWindow(model, { ...input, minutesUntilScheduledArrival: 10 })).toBeNull()
		expect(liveArrivalWindow(model, { ...input, minutesUntilScheduledArrival: 361 })).toBeNull()
	})

	it('rejects an artifact that may replace the official DB prognosis', () => {
		expect(() => createLiveArrivalModel({
			...artifact,
			runtimeContract: { p90AtLeastP50: true, dbForecastRemainsPrimary: false },
		})).toThrow(/unsupported runtime contract/)
	})

	it('loads the promoted live artifact and keeps its measured horizon', async () => {
		const shipped = await loadLiveArrivalModel()
		expect(shipped.schemaVersion).toBe(2)
		expect(shipped.features).toHaveLength(16)
		expect(shipped.horizons).toEqual([15, 30, 60, 120, 360])
		expect(shipped.p50.trees.length).toBeGreaterThan(0)
		expect(shipped.p90.trees.length).toBeGreaterThan(0)
		expect(shipped.dbForecastRemainsPrimary).toBe(true)
		expect(shipped.p90AtLeastP50).toBe(true)
	})

	it('routes NaN left only on 5-tuple nodes marked with missing_go_to_left = 1', () => {
		expect(treeValue([0, 5, 10, 20, 1], [Number.NaN])).toBe(10)
		expect(treeValue([0, 5, 10, 20], [Number.NaN])).toBe(20)
		expect(treeValue([0, 5, 10, 20, 1], [5])).toBe(10)
		expect(treeValue([0, 5, 10, 20, 1], [6])).toBe(20)
		expect(treeValue([0, 5, 10, 20], [3])).toBe(10)
	})

	it('rejects v2 features in a schemaVersion 1 artifact and unsupported schema versions', () => {
		expect(() => createLiveArrivalModel({
			...artifact,
			merkmale: [...artifact.merkmale, 'dbOptimismGap'],
		})).toThrow(/unknown features: dbOptimismGap/)
		expect(() => createLiveArrivalModel({
			...artifact,
			schemaVersion: 3,
		})).toThrow(/unsupported runtime contract/)
	})

	it('accepts schemaVersion 2 with nullable priors/momentum while rejecting non-finite core or infinite values', () => {
		const v2 = createLiveArrivalModel({
			...artifact,
			schemaVersion: 2,
			merkmale: [
				...artifact.merkmale,
				'histArrivalMedian', 'histArrivalP90', 'histArrivalPunctual', 'histCancelled',
				'latestPassedStopDelay', 'dbOptimismGap', 'recentDelayDelta',
				'stopsRemaining', 'cancelledEarlierStops',
			],
			p50: { basis: 10, baeume: [[7, 8, 1, 5, 1]] },
			p90: { basis: 20, baeume: [[12, 3, 2, 8]] },
			p90OffsetMinutes: 1,
		})
		expect(v2.schemaVersion).toBe(2)
		const base = {
			forecastDelay: 5, minutesUntilScheduledArrival: 60, plannedElapsed: 240,
			destinationStopIndex: 12, arrivalHour: 18, isWeekend: 0, isRegional: 0,
			histArrivalMedian: Number.NaN, histArrivalP90: Number.NaN,
			histArrivalPunctual: Number.NaN, histCancelled: Number.NaN,
			latestPassedStopDelay: Number.NaN, dbOptimismGap: Number.NaN, recentDelayDelta: Number.NaN,
			stopsRemaining: 12, cancelledEarlierStops: 0,
		}
		// histArrivalMedian (idx 7) is NaN -> 5-tuple goes left (+1 -> p50=11)
		// dbOptimismGap (idx 12) is NaN -> 4-tuple goes right (+8 -> p90=20+8+1=29)
		expect(liveArrivalWindow(v2, base)).toEqual({ p50DelayMinutes: 11, p90DelayMinutes: 29 })

		// Core features and strictly finite v2 features reject NaN
		expect(() => liveArrivalWindow(v2, { ...base, forecastDelay: Number.NaN })).toThrow(/no runtime value: forecastDelay/)
		expect(() => liveArrivalWindow(v2, { ...base, stopsRemaining: Number.NaN })).toThrow(/no runtime value: stopsRemaining/)
		expect(() => liveArrivalWindow(v2, { ...base, cancelledEarlierStops: Number.NaN })).toThrow(/no runtime value: cancelledEarlierStops/)
		// Nullable v2 features still reject Infinity / -Infinity / undefined
		expect(() => liveArrivalWindow(v2, { ...base, dbOptimismGap: Number.POSITIVE_INFINITY })).toThrow(/no runtime value: dbOptimismGap/)
		expect(() => liveArrivalWindow(v2, { ...base, histArrivalP90: Number.NEGATIVE_INFINITY })).toThrow(/no runtime value: histArrivalP90/)
		const missingField = { ...base, histCancelled: undefined }
		expect(() => liveArrivalWindow(v2, missingField)).toThrow(/no runtime value: histCancelled/)
	})
})
