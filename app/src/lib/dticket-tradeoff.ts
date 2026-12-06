// What the D-Ticket remainder gives up: the ticket from the change station
// instead of the ticket from the front door (idea 2026-12-05, Option A
// approved by Max on 2026-12-06). With the regional feeder on the
// Deutschlandticket and the long-distance train bought from the change
// station, DB issues two separate contracts: a late feeder does not lift the
// long-distance ticket's Zugbindung. The summary names that trade and how often
// the feeder misses the train, from figures it already holds - no request.
//
// Pure and free of the score module: the caller passes the transfer
// probabilities it computed, so this stays testable without the delay table.

import {
	LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, canHoldDeutschlandTicket,
	type Connection, type Leg, type Traveller,
} from './types.js'

const LONG_DISTANCE = new Set<string>(LONG_DISTANCE_PRODUCTS)
const REGIONAL = new Set<string>(REGIONAL_PRODUCTS)
/** Feeders named with a feminine noun: die S-Bahn, die U-Bahn, die Tram, die Faehre, die RB. */
const FEMININE_PRODUCTS = new Set<string>(['SBAHN', 'UBAHN', 'TRAM', 'SCHIFF'])

/** Whether the remainder fare binds the traveller to the booked train; Flexpreis does not. */
export type TrainBinding = 'bound' | 'unbound' | 'unknown'

export interface DticketTradeoff {
	/** The covered train right before the paid one, e.g. "RE 4". */
	feeder: string
	/** The feeder takes a feminine article ("bei verspaeteter S 1"). */
	feederFeminine: boolean
	/** The first train the remainder ticket pays for, e.g. "ICE 1601". */
	train: string
	/** Name the Zugbindung. False only for a fare known to carry none. */
	trainBound: boolean
	/** How many of ten measured trips miss the change; null when unmeasured or under one in ten. */
	missedOfTen: number | null
}

export interface DticketTradeoffInput {
	connection: Connection
	travellers: Traveller[]
	/** DB priced a complete remainder for the uncovered part and the summary deducted it. */
	remainder: boolean
	/** The journey leaves Germany; the foreign rest follows other rules. */
	border: boolean
	trainBinding: TrainBinding
	/** `legTransferProbabilities` for `connection.legs`, null before the model is in. */
	transferHolds: ReadonlyArray<number | null> | null
}

/*
 * Every traveller who needs a ticket holds a Deutschlandticket. A mixed party
 * keeps today's row: who rides on which contract is not something this line
 * can state for all of them (fail closed, approved design).
 */
const everyoneHolds = (travellers: Traveller[]): boolean => {
	const ticketed = travellers.filter(canHoldDeutschlandTicket)
	return ticketed.length > 0 && ticketed.every(traveller => traveller.deutschlandTicket === true)
}

/** The tenths the connection list shows, "N von 10 Fahrten"; under one in ten is no figure here. */
const missedOfTen = (hold: number | null | undefined): number | null => {
	if (typeof hold !== 'number' || !Number.isFinite(hold)) {
		return null
	}
	const missed = 10 - Math.round(hold * 10)
	return missed >= 1 ? missed : null
}

const feminine = (leg: Leg): boolean =>
	FEMININE_PRODUCTS.has(leg.product) || /^RB\b/.test(leg.category ?? leg.line)

/**
 * The two fact lines under the D-Ticket remainder, or null when they do not
 * apply: no confirmed remainder, a border journey, a party in which not
 * everyone holds the ticket, or a connection whose paid train is not reached
 * by covered regional trains alone.
 */
export const dticketTradeoff = ({
	connection, travellers, remainder, border, trainBinding, transferHolds,
}: DticketTradeoffInput): DticketTradeoff | null => {
	if (!remainder || border || !everyoneHolds(travellers)) {
		return null
	}
	const trains = connection.legs.filter(leg => leg.product !== 'WALK')
	const paid = trains.findIndex(leg => LONG_DISTANCE.has(leg.product))
	if (paid < 1 || !trains.slice(0, paid).every(leg => REGIONAL.has(leg.product))) {
		return null
	}
	const feeder = trains[paid - 1]
	const trainBound = trainBinding !== 'unbound'
	// Pair k of legTransferProbabilities is the change from train k to k + 1.
	const missed = missedOfTen(transferHolds?.[paid - 1])
	if (!trainBound && missed === null) {
		return null
	}
	return {
		feeder: feeder.line,
		feederFeminine: feminine(feeder),
		train: trains[paid].line,
		trainBound,
		missedOfTen: missed,
	}
}
