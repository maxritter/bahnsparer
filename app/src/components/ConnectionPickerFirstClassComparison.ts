import { useEffect, useMemo } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { samePhysicalConnection } from '../lib/dticket.js'
import { filterConnections } from '../lib/filters.js'
import { recommendConnection } from '../lib/recommend.js'
import type { Connection, FareFilters, FareInterval, FareOffer, FareOptions } from '../lib/types.js'
import { byPriceThenDuration, connectionKey } from './ConnectionPickerChoice.js'
import {
	costsMoreThan, includedSecondClassFare as includedSecondClassFareOf, isPending, readyValue, upgradeOfferFrom,
	upgradeOnlyFrom, verifiedOrNextCompleteFirstClass, withUpgradeTotal,
} from './ConnectionPickerFares.js'
import { ridesOnDeutschlandTicket } from './ConnectionPickerLadderFare.js'
import type { BaseFares, FareLadders } from './ConnectionPickerLadders.js'
import { usesLongDistanceTrain } from './ConnectionPickerMatching.js'
import type { Async } from './TripPanels.js'

/** The list's own filters, cutoff and window, which the comparison requests share. */
export interface ComparisonFilter {
	filters: FareFilters
	punctualOf: Parameters<typeof filterConnections>[3]
	scoreValueOf: (connection: Connection) => number | null
	earliest: number | null
	pickedWindow: FareInterval | null
	passesOperatorFilter: (connection: Connection) => boolean
	/** A comparison request's row the list's own filters, cutoff and window would also show. */
	comparable: (connection: Connection) => boolean
}

export interface FirstClassComparison {
	candidates: Connection[]
	best: Connection | null
	key: string
	upgradeOnly: boolean | null
	upgradeOffer: FareOffer | null
	usesDeutschlandTicket: boolean
	includedBase: number | null
	baseFare: Async<number>
	basePrice: number | null
	baseLoading: boolean
	completeIsProvenCheaper: boolean
	usesCheaperComplete: boolean
	displayed: Connection | null
	/** Already on screen as the comparison row above the list. */
	shownAsComparison: (connection: Connection) => boolean
	retry: () => void
}

/** The cheapest complete first-class fare the comparison request offers, flagged as first class. */
const useFirstClassCandidates = (intervals: FareInterval[] | null, list: ComparisonFilter): {
	candidates: Connection[]
	best: Connection | null
	longDistanceCandidates: Connection[]
} => {
	const { filters, punctualOf, scoreValueOf, earliest, pickedWindow, passesOperatorFilter, comparable } = list
	const candidates = useMemo(() => {
		if (intervals === null) {
			return []
		}
		return filterConnections(intervals, filters, true, punctualOf, scoreValueOf)
			.filter(connection => connection.hasPartialPrice === false && comparable(connection))
			.map(connection => ({ ...connection, firstClass: true }))
	}, [earliest, filters, intervals, pickedWindow, passesOperatorFilter, punctualOf, scoreValueOf])
	// A partial fare cannot be compared with the complete 2nd-class fare. The
	// optional request may still return one, but the overview deliberately omits it.
	// Tagged here rather than trusted from the response: this row exists
	// BECAUSE the request asked for first class, and the flag is what carries
	// that fact into the fare ladder below and into the booking link if the
	// traveller chooses it.
	const best = useMemo(
		() => recommendConnection(candidates, scoreValueOf)?.cheapest ?? null,
		[candidates, scoreValueOf],
	)
	const longDistanceCandidates = useMemo(() => {
		if (!best) {
			return []
		}
		return candidates.filter(connection =>
			!samePhysicalConnection(connection, best) && usesLongDistanceTrain(connection))
			.sort(byPriceThenDuration)
	}, [best, candidates])
	return { candidates, best, longDistanceCandidates }
}

/** What the row's own ladder says, or null without a row. */
const fromOwnLadder = <T>(
	row: Connection | null,
	ladders: FareLadders['ladders'],
	read: (ladder: FareLadders['ladders'][string] | undefined, row: Connection) => T | null,
): T | null => (row ? read(ladders[connectionKey(row)], row) : null)

/** The whole second-class ticket the comparison's upgrade needs, asked for once per train. */
const useFirstClassBaseFare = ({
	api, options, hasBahnCard, best, upgradeOffer, usesDeutschlandTicket, includedBase, inFlight, baseFares,
}: {
	api: DbApi
	options: FareOptions
	hasBahnCard: boolean
	best: Connection | null
	upgradeOffer: FareOffer | null
	usesDeutschlandTicket: boolean
	includedBase: number | null
	inFlight: FareLadders['inFlight']
	baseFares: BaseFares
}): Async<number> => {
	const { firstClassBaseFares, setFirstClassBaseFares, baseFareAttempt, requestBaseFare } = baseFares
	const baseKey = best ? connectionKey(best) : ''
	useEffect(() => {
		const token = best?.refreshToken
		const needsBase = upgradeOffer !== null && !usesDeutschlandTicket && includedBase === null
		if (!best || !token || !needsBase) {
			return
		}
		const requestKey = `first-class-base:${baseKey}`
		if (!inFlight.current[requestKey] && !firstClassBaseFares[baseKey]) {
			requestBaseFare(best, token, baseKey, requestKey, setFirstClassBaseFares)
		}
		// `requestBaseFare` is recreated each render and only issues the request.
	}, [
		api, best, upgradeOffer, usesDeutschlandTicket,
		baseFareAttempt, firstClassBaseFares, baseKey, hasBahnCard,
		includedBase, options,
	])
	return firstClassBaseFares[baseKey] ?? { kind: 'idle' }
}

/** The comparison's price once its upgrade total is known, and whether a complete fare replaces it. */
const firstClassTotals = ({
	best, upgradeOffer, usesDeutschlandTicket, includedBase, baseFare, longDistanceVerified,
}: {
	best: Connection | null
	upgradeOffer: FareOffer | null
	usesDeutschlandTicket: boolean
	includedBase: number | null
	baseFare: Async<number>
	longDistanceVerified: Connection | null
}): Pick<
	FirstClassComparison,
	'basePrice' | 'baseLoading' | 'completeIsProvenCheaper' | 'usesCheaperComplete' | 'displayed'
> & { needsBase: boolean } => {
	const needsBase = upgradeOffer !== null && !usesDeutschlandTicket
	const basePrice = includedBase ?? readyValue(baseFare)
	const connection = withUpgradeTotal(best, upgradeOffer, usesDeutschlandTicket, basePrice)
	const completeIsProvenCheaper = upgradeOffer !== null && costsMoreThan(connection, longDistanceVerified)
	const usesCheaperComplete = upgradeOffer !== null && longDistanceVerified !== null && (
		(!usesDeutschlandTicket && basePrice === null) ||
		completeIsProvenCheaper
	)
	return {
		needsBase,
		basePrice,
		baseLoading: needsBase && basePrice === null && isPending(baseFare),
		completeIsProvenCheaper,
		usesCheaperComplete,
		displayed: usesCheaperComplete ? longDistanceVerified : connection,
	}
}

/**
 * Already on screen as the comparison row above the list.
 *
 * The list and the count below share this one predicate so the caption can
 * never disagree with the rows it is counting. Deliberately narrower than a
 * class check alone: it drops only the connection the row is actually
 * showing, so a first-class fare arriving in a second-class day response by
 * some other route stays listed, counted and tagged for what it is.
 */
const shownAsComparisonOf = (displayed: Connection | null, firstClassSearch: boolean) =>
	(candidate: Connection): boolean =>
		displayed !== null && candidate.firstClass === true && !firstClassSearch &&
		samePhysicalConnection(candidate, displayed)

/** Asks again for the comparison's price: its second-class base when that is missing, its ladder otherwise. */
const retryFirstClass = (
	best: Connection | null,
	baseMissing: boolean,
	baseFares: BaseFares,
	retryLadder: FareLadders['retryLadder'],
): void => {
	if (!best) {
		return
	}
	if (baseMissing) {
		const key = connectionKey(best)
		baseFares.retryBaseFare(best, key, `first-class-base:${key}`, baseFares.setFirstClassBaseFares)
		return
	}
	retryLadder(best)
}

/**
 * The first-class comparison row: the cheapest first-class fare of the day,
 * proven a whole ticket or an upgrade by its own ladder, and replaced by the
 * next complete long-distance fare when that is cheaper or the upgrade's total
 * cannot be known.
 */
export const useFirstClassComparison = ({
	intervals, list, api, options, hasBahnCard, allDeutschlandTicket, listIntervals, fareLadders, baseFares,
}: {
	intervals: FareInterval[] | null
	list: ComparisonFilter
	api: DbApi
	options: FareOptions
	hasBahnCard: boolean
	allDeutschlandTicket: boolean
	listIntervals: FareInterval[]
	fareLadders: FareLadders
	baseFares: BaseFares
}): FirstClassComparison => {
	const { ladders, loadLadder, retryLadder, inFlight } = fareLadders
	const { candidates, best, longDistanceCandidates } = useFirstClassCandidates(intervals, list)
	const key = best ? `first-class:${connectionKey(best)}` : ''

	/*
	 * One fare ladder for the comparison row, fetched without being asked for.
	 *
	 * `tagesbestpreis` carries no marker for a first-class fare that is really a
	 * class UPGRADE - measured 2026-08-18, Bochum Hbf -> Muenster(Westf)Hbf came
	 * back at 12.90 EUR in first class against 17.99 EUR in second, and the fare
	 * behind it was `NRWupgrade1.KlasseFahrt`, which is only valid alongside a
	 * second-class ticket. Recon is the only endpoint that says so. This row is
	 * the one place in the app that makes a cross-class price claim, so it is
	 * worth one request per opened day to make the claim true - and it replaces
	 * the whole second calendar the old "switch to first class" button spent.
	 */
	useEffect(() => {
		if (best) {
			void loadLadder(best)
		}
		// `loadLadder` guards against a repeat itself, and is recreated every
		// render, so the connection is what this depends on.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [best])

	/**
	 * Whether the row's price buys a ticket or only an upgrade.
	 *
	 * Null while the ladder is loading or after it failed: an unproven "this is
	 * only a supplement" is as wrong as the comparison it would replace, so the
	 * row states neither until the answer is in.
	 */
	const upgradeOnly = useMemo(
		() => fromOwnLadder(best, ladders, (ladder, row) => upgradeOnlyFrom(ladder, row, hasBahnCard)),
		[best, ladders],
	)
	const upgradeOffer = useMemo(
		() => fromOwnLadder(best, ladders, (ladder, row) => upgradeOfferFrom(ladder, row, hasBahnCard)),
		[best, ladders],
	)
	const longDistanceResolution = useMemo(
		() => verifiedOrNextCompleteFirstClass(longDistanceCandidates, ladders, connectionKey, hasBahnCard),
		[longDistanceCandidates, ladders, hasBahnCard],
	)
	useEffect(() => {
		if (upgradeOffer && longDistanceResolution.next) {
			void loadLadder(longDistanceResolution.next)
		}
		// `loadLadder` owns duplicate suppression and is recreated each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [longDistanceResolution.next, upgradeOffer])
	const usesDeutschlandTicket = best !== null &&
		ridesOnDeutschlandTicket(upgradeOffer, best, { allDeutschlandTicket, listIntervals })
	const includedBase = useMemo(
		() => fromOwnLadder(best, ladders, ladder => includedSecondClassFareOf(ladder, hasBahnCard)),
		[best, ladders],
	)
	const baseFare = useFirstClassBaseFare({
		api, options, hasBahnCard, best, upgradeOffer, usesDeutschlandTicket, includedBase, inFlight, baseFares,
	})
	const totals = firstClassTotals({
		best, upgradeOffer, usesDeutschlandTicket, includedBase, baseFare,
		longDistanceVerified: longDistanceResolution.verified,
	})

	return {
		candidates,
		best,
		key,
		upgradeOnly,
		upgradeOffer,
		usesDeutschlandTicket,
		includedBase,
		baseFare,
		...totals,
		shownAsComparison: shownAsComparisonOf(totals.displayed, options.firstClass),
		retry: () => retryFirstClass(best, totals.needsBase && includedBase === null, baseFares, retryLadder),
	}
}
