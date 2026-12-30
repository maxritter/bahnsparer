// On-demand, fail-closed beyond-border ("weiter fahren, frueher aussteigen")
// fare check.
//
// Booking one stop past a German border on the same train can flip a domestic
// DB fare into a cheaper Sparpreis Europa contingent. This module runs only
// after a traveller has opened a selected one-way domestic connection in the
// summary, costs zero requests for trains that stay inside Germany, and only
// surfaces a fare when DB's `fahrplan` confirms the exact same booked train
// legs up to the real destination at a strictly lower price.

import { berlinInstantMs } from './calendar-dates.js'
import type { DbApi } from './db-api.js'
import type { VendoApi } from './db-vendo.js'
import { isGermanBahnCard } from './fare-bahncard.js'
import { needsFirstClassFare } from './first-class-fares.js'
import { resolveVerifiedPrice } from './first-class-fares-offers.js'
import { linesMatch } from './journey-resolve-match.js'
import { trainLegs } from './journey-track.js'
import { connectionShopLink } from './shop-link.js'
import type { RequestPool } from './throttle.js'
import type { Connection, FareOptions, Leg, Station } from './types.js'
import { applyVoucher, type DbVoucher } from './voucher.js'
import {
	borderContinuationFor,
	firstForeignStopAfter,
	isForeignEva,
	isGermanEva,
	lastStopEvaFromJourneyId,
	type BeyondBorderStop,
} from './beyond-border-stops.js'

export type { BeyondBorderStop } from './beyond-border-stops.js'

export interface BeyondBorderOption {
	/** The first foreign station booked beyond the traveller's real destination. */
	foreignStop: BeyondBorderStop
	/** The traveller's actual domestic destination name. */
	actualDestination: string
	/** Beyond-border DB ticket price (list fare before personal vouchers). */
	price: number
	/** Current domestic DB price used as reference (list fare before vouchers). */
	originalPrice: number
	/** Net euro saving (voucher-aware when personal DB vouchers are present). */
	saving: number
	/** Matched DB connection to the foreign station. */
	connection: Connection
	/** True when the booked final train itself continues across the border. */
	sameTrainContinues: boolean
}

export interface BeyondBorderResult {
	/** Strictly cheaper, exact-train beyond-border offer, or null when none beats the domestic fare. */
	option: BeyondBorderOption | null
	/** The foreign station that was checked, for transparent UI reporting. */
	checkedStop: BeyondBorderStop | null
}

export interface FindBeyondBorderInput {
	api: DbApi
	vendoApi: VendoApi
	connection: Connection
	origin: Station
	destination: Station
	options: FareOptions
	/** Suppress for round trips so an unboarded outbound leg cannot affect a return ticket. */
	roundTrip?: boolean
	/** Current domestic fare after D-Ticket adjustment when applicable. */
	referencePrice?: number | null
	pool?: RequestPool
	vouchers?: readonly DbVoucher[]
}

const MIN_SAVING_EUR = 0.01
const RAIL_PRODUCTS: ReadonlySet<string> = new Set(['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN'])
const EXIT_DISABLED_NOTE = /(?:nur zum einsteigen|ausstieg nicht m\u00f6glich)/i

const runThrough = <T>(pool: RequestPool | undefined, work: () => Promise<T>): Promise<T> =>
	pool ? pool.run(work) : work()

const isRailLeg = (leg: Leg): boolean => RAIL_PRODUCTS.has(leg.product)

const sameInstant = (left: string | null | undefined, right: string | null | undefined): boolean => {
	const leftMs = berlinInstantMs(left)
	const rightMs = berlinInstantMs(right)
	return leftMs !== null && leftMs === rightMs
}

const evaMatches = (left: string | null | undefined, right: string | null | undefined): boolean => {
	const a = left?.trim() ?? ''
	const b = right?.trim() ?? ''
	return a.length > 0 && a === b
}

const normToken = (value: string | null | undefined): string =>
	(value ?? '').trim().toUpperCase().replaceAll(/\s+/g, ' ')

const trainsMatch = (left: Leg, right: Leg): boolean => {
	const leftNumber = normToken(left.number)
	const rightNumber = normToken(right.number)
	if (leftNumber && rightNumber) {
		if (leftNumber !== rightNumber) {
			return false
		}
		const leftCat = normToken(left.category)
		const rightCat = normToken(right.category)
		return !leftCat || !rightCat || leftCat === rightCat
	}
	return Boolean(left.line.trim() && right.line.trim() && linesMatch(left.line, right.line))
}

const legMatchesExactly = (booked: Leg, candidate: Leg): boolean =>
	evaMatches(booked.fromExtId, candidate.fromExtId) &&
	evaMatches(booked.toExtId, candidate.toExtId) &&
	sameInstant(booked.departure, candidate.departure) &&
	sameInstant(booked.arrival, candidate.arrival) &&
	trainsMatch(booked, candidate)

const originEvaOf = (connection: Connection, origin: Station | undefined): string | null => {
	const first = trainLegs(connection)[0]
	const eva = first?.fromExtId?.trim() || origin?.extId.trim() || ''
	return eva.length > 0 ? eva : null
}

const destinationEvaOf = (connection: Connection, destination: Station): string | null => {
	const last = trainLegs(connection).at(-1)
	const eva = last?.toExtId?.trim() || destination.extId.trim()
	return eva.length > 0 ? eva : null
}

/** Whether `lastLeg` carries a `journeyId` that continues (or may continue) abroad. */
const hasCrossBorderJourneyId = (lastLeg: Leg): boolean => {
	const journeyId = lastLeg.journeyId?.trim()
	if (!journeyId) {
		return false
	}
	const lastStopEva = lastStopEvaFromJourneyId(journeyId)
	if (lastStopEva !== null) {
		return isForeignEva(lastStopEva)
	}
	// Fallback for train-run ids without `#LS#`: only ask Vendo when the train
	// heads past the traveller's exit stop.
	const direction = lastLeg.direction?.trim() ?? ''
	return direction.length > 0 && direction.toLowerCase() !== lastLeg.to.trim().toLowerCase()
}

/**
 * Pure, zero-request eligibility gate.
 *
 * Returns true only for a complete, DB-priced one-way domestic rail connection
 * (`80xxxxx` origin and destination) whose final train either continues across
 * a German border (`journeyId`) or ends at a verified German border station.
 */
export const canCheckBeyondBorder = (
	connection: Connection | null,
	destination: Station,
	options: FareOptions,
	{ roundTrip = false, origin }: { roundTrip?: boolean, origin?: Station } = {},
): boolean => {
	if (roundTrip || !connection) {
		return false
	}
	if (typeof connection.price !== 'number' || !Number.isFinite(connection.price) || connection.price <= 0) {
		return false
	}
	if (connection.hasPartialPrice || connection.cancelled || options.deutschlandTicketOnly) {
		return false
	}
	const rail = trainLegs(connection)
	const lastLeg = rail.at(-1)
	if (!lastLeg || !rail.every(isRailLeg)) {
		return false
	}
	if (lastLeg.toStopNote && EXIT_DISABLED_NOTE.test(lastLeg.toStopNote)) {
		return false
	}
	const originEva = originEvaOf(connection, origin)
	if (originEva !== null ? !isGermanEva(originEva) : origin !== undefined) {
		return false
	}
	const destEva = destinationEvaOf(connection, destination)
	if (!isGermanEva(destEva)) {
		return false
	}
	return hasCrossBorderJourneyId(lastLeg) || borderContinuationFor(destEva) !== null
}

/** Options for querying `fahrplan` and opening bahn.de toward the foreign stop. */
export const beyondBorderQueryOptions = (options: FareOptions): FareOptions => ({
	...options,
	arriveBy: false,
	deutschlandTicketOnly: false,
	// A direct-only search must not filter out a 1-leg border continuation when
	// the booked train ends at a German border terminal.
	maxTransfers: null,
})

/** Pre-filled bahn.de hand-off for the exact beyond-border connection. */
export const beyondBorderBookingHref = (
	origin: Station,
	option: BeyondBorderOption,
	options: FareOptions,
): string => connectionShopLink(
	origin,
	option.foreignStop,
	option.connection.departure,
	beyondBorderQueryOptions(options),
	{
		direct: option.connection.changes === 0,
		ownsDeutschlandTicket: false,
	},
)

const classMatches = (candidate: Connection, options: FareOptions): boolean => {
	const expected = options.firstClass ? 'KLASSE_1' : 'KLASSE_2'
	if (candidate.quotedClass !== undefined) {
		return candidate.quotedClass === expected
	}
	return candidate.firstClass === options.firstClass
}

/**
 * Verifies that `candidate` (priced to `foreignStop`) contains the exact same
 * booked rail legs up to the traveller's real destination.
 */
export const matchesBeyondBorderConnection = (
	booked: Connection,
	candidate: Connection,
	foreignStop: BeyondBorderStop,
	destination: Station,
	options: FareOptions,
): { sameTrainContinues: boolean } | null => {
	if (typeof candidate.price !== 'number' || !Number.isFinite(candidate.price) || candidate.price <= 0) {
		return null
	}
	if (candidate.hasPartialPrice || candidate.cancelled || !classMatches(candidate, options)) {
		return null
	}
	if (!sameInstant(booked.departure, candidate.departure)) {
		return null
	}
	const bookedLegs = trainLegs(booked)
	const candLegs = trainLegs(candidate)
	if (
		bookedLegs.length === 0 ||
		candLegs.length < bookedLegs.length ||
		candLegs.length > bookedLegs.length + 1 ||
		!bookedLegs.every(isRailLeg) ||
		!candLegs.every(isRailLeg)
	) {
		return null
	}
	for (let index = 0; index < bookedLegs.length - 1; index++) {
		if (!legMatchesExactly(bookedLegs[index], candLegs[index])) {
			return null
		}
	}
	const bookedLast = bookedLegs[bookedLegs.length - 1]
	const candLast = candLegs[bookedLegs.length - 1]
	if (
		!evaMatches(bookedLast.fromExtId, candLast.fromExtId) ||
		!sameInstant(bookedLast.departure, candLast.departure) ||
		!trainsMatch(bookedLast, candLast)
	) {
		return null
	}

	// Case 1: The exact same final train continues past the domestic exit stop to `foreignStop`.
	if (candLegs.length === bookedLegs.length) {
		if (!evaMatches(candLast.toExtId, foreignStop.extId)) {
			return null
		}
		const exitEva = bookedLast.toExtId?.trim() || destination.extId.trim()
		if (!exitEva) {
			return null
		}
		const matchingStops = candidate.stopovers.filter(stop =>
			evaMatches(stop.extId, exitEva) &&
			sameInstant(stop.arrival, bookedLast.arrival),
		)
		const usableStop = matchingStops.length > 0 &&
			matchingStops.every(stop => stop.cancelled !== true && stop.alightingDisabled !== true)
		return usableStop ? { sameTrainContinues: true } : null
	}

	// Case 2: Final train terminates at the German border station and a direct rail
	// leg continues from that same station to `foreignStop`.
	const continuation = candLegs[bookedLegs.length]
	const arrivalMs = berlinInstantMs(bookedLast.arrival)
	const contDepMs = berlinInstantMs(continuation.departure)
	if (
		!evaMatches(candLast.toExtId, bookedLast.toExtId) ||
		!sameInstant(candLast.arrival, bookedLast.arrival) ||
		!evaMatches(continuation.fromExtId, bookedLast.toExtId) ||
		!evaMatches(continuation.toExtId, foreignStop.extId) ||
		arrivalMs === null || contDepMs === null || contDepMs < arrivalMs
	) {
		return null
	}
	return { sameTrainContinues: false }
}

const resolveForeignStationId = async (
	api: DbApi,
	extId: string,
	name: string,
	pool: RequestPool | undefined,
): Promise<BeyondBorderStop | null> => {
	const byEva = await runThrough(pool, () => api.locations(extId, { limit: 3 }))
	const exactByEva = byEva.find(station => evaMatches(station.extId, extId) && station.id.trim().length > 0)
	if (exactByEva) {
		return { id: exactByEva.id, extId: exactByEva.extId, name: exactByEva.name || name }
	}
	const byName = await runThrough(pool, () => api.locations(name, { limit: 5 }))
	const exactByName = byName.find(station => evaMatches(station.extId, extId) && station.id.trim().length > 0)
	return exactByName ? { id: exactByName.id, extId: exactByName.extId, name: exactByName.name || name } : null
}

const resolveForeignStop = async (
	api: DbApi,
	vendoApi: VendoApi,
	connection: Connection,
	destination: Station,
	pool: RequestPool | undefined,
): Promise<BeyondBorderStop | null> => {
	const lastLeg = trainLegs(connection).at(-1)
	if (!lastLeg) {
		return null
	}
	const destEva = destinationEvaOf(connection, destination)
	if (hasCrossBorderJourneyId(lastLeg) && lastLeg.journeyId) {
		const run = await runThrough(pool, () => vendoApi.trainRun(lastLeg.journeyId!))
		const nextForeign = firstForeignStopAfter(run.stops, lastLeg.toExtId, destination.extId)
		if (nextForeign) {
			if (nextForeign.id) {
				return { id: nextForeign.id, extId: nextForeign.extId, name: nextForeign.name }
			}
			return resolveForeignStationId(api, nextForeign.extId, nextForeign.name, pool)
		}
	}
	return borderContinuationFor(destEva)
}

const effectivePrice = (price: number, vouchers: readonly DbVoucher[]): number =>
	applyVoucher(price, vouchers)?.price ?? price

/**
 * Re-evaluates a previously computed beyond-border result against an updated
 * payable domestic reference (e.g. after a Deutschlandticket retry).
 */
export const reconcileBeyondBorderResult = (
	result: BeyondBorderResult,
	referencePrice: number | null | undefined,
	vouchers: readonly DbVoucher[] = [],
): BeyondBorderResult => {
	if (!result.option || referencePrice === undefined) {
		return result
	}
	if (referencePrice === null || !Number.isFinite(referencePrice) || referencePrice <= 0) {
		return { option: null, checkedStop: result.checkedStop }
	}
	if (result.option.price + MIN_SAVING_EUR > referencePrice) {
		return { option: null, checkedStop: result.checkedStop }
	}
	const currentEffective = effectivePrice(referencePrice, vouchers)
	const beyondEffective = effectivePrice(result.option.price, vouchers)
	const saving = Number((currentEffective - beyondEffective).toFixed(2))
	if (saving < MIN_SAVING_EUR) {
		return { option: null, checkedStop: result.checkedStop }
	}
	return {
		...result,
		option: {
			...result.option,
			originalPrice: referencePrice,
			saving,
		},
	}
}

const verifiedCandidatePrice = async (
	api: DbApi,
	candidate: Connection,
	options: FareOptions,
	pool: RequestPool | undefined,
): Promise<number | null> => {
	if (candidate.price === null || !Number.isFinite(candidate.price) || candidate.price <= 0) {
		return null
	}
	if (!options.firstClass || !needsFirstClassFare(candidate)) {
		return candidate.price
	}
	// Regional first-class quotes can be bare class supplements; verify the
	// complete fare ladder before advertising any saving.
	if (!candidate.refreshToken) {
		return null
	}
	const offers = await runThrough(pool, () =>
		api.fareLadder(candidate.refreshToken!, candidate.departure, options),
	)
	const hasCard = options.travellers.some(traveller => isGermanBahnCard(traveller.bahncard))
	const hasDeutschlandTicket = options.travellers.some(traveller => traveller.deutschlandTicket === true)
	const allowChildOnly = options.travellers.length > 0 &&
		options.travellers.every(traveller => traveller.type === 'KIND' || traveller.type === 'KLEINKIND')
	const verified = await resolveVerifiedPrice(
		candidate.price,
		offers,
		hasCard,
		hasDeutschlandTicket,
		() => runThrough(pool, () =>
			api.fareLadder(candidate.refreshToken!, candidate.departure, { ...options, firstClass: false }),
		),
		{ allowChildOnly },
	)
	return verified.complete !== null && verified.complete > 0 ? verified.complete : null
}

/**
 * Checks whether booking the exact same train one stop across the German border
 * produces a strictly cheaper complete DB fare.
 */
export const findBeyondBorderFare = async ({
	api,
	vendoApi,
	connection,
	origin,
	destination,
	options,
	roundTrip = false,
	referencePrice,
	pool,
	vouchers = [],
}: FindBeyondBorderInput): Promise<BeyondBorderResult | null> => {
	if (!canCheckBeyondBorder(connection, destination, options, { roundTrip, origin })) {
		return null
	}
	// Distinguish a confirmed €0 (e.g. full Deutschlandticket coverage) or invalid
	// reference from an omitted one: never fall back to the full domestic price.
	if (referencePrice !== undefined && referencePrice !== null) {
		if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
			return { option: null, checkedStop: null }
		}
	}
	const currentPrice = referencePrice ?? connection.price
	if (currentPrice === null || !Number.isFinite(currentPrice) || currentPrice <= 0) {
		return null
	}
	const foreignStop = await resolveForeignStop(api, vendoApi, connection, destination, pool)
	if (!foreignStop) {
		return { option: null, checkedStop: null }
	}
	const queryOptions = beyondBorderQueryOptions(options)
	const candidates = await runThrough(pool, () =>
		api.journeysAt(origin.id, foreignStop.id, connection.departure, queryOptions),
	)
	const currentEffective = effectivePrice(currentPrice, vouchers)
	let best: BeyondBorderOption | null = null
	let bestEffective = Number.POSITIVE_INFINITY
	for (const candidate of candidates) {
		const match = matchesBeyondBorderConnection(connection, candidate, foreignStop, destination, options)
		if (!match) {
			continue
		}
		const verifiedPrice = await verifiedCandidatePrice(api, candidate, queryOptions, pool)
		if (verifiedPrice === null || verifiedPrice + MIN_SAVING_EUR > currentPrice) {
			continue
		}
		const beyondEffective = effectivePrice(verifiedPrice, vouchers)
		const saving = Number((currentEffective - beyondEffective).toFixed(2))
		if (saving < MIN_SAVING_EUR) {
			continue
		}
		if (
			!best ||
			beyondEffective < bestEffective ||
			(beyondEffective === bestEffective && verifiedPrice < best.price)
		) {
			bestEffective = beyondEffective
			best = {
				foreignStop,
				actualDestination: destination.name,
				price: verifiedPrice,
				originalPrice: currentPrice,
				saving,
				connection: verifiedPrice === candidate.price ? candidate : { ...candidate, price: verifiedPrice },
				sameTrainContinues: match.sameTrainContinues,
			}
		}
	}
	return { option: best, checkedStop: foreignStop }
}
