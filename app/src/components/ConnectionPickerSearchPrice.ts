import { useEffect, useMemo } from 'react'
import type { ExistingTicket } from '../lib/journeys.js'
import type { Connection, FareFilters, FareInterval, FareOffer, FareOptions } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { inWindow } from './ConnectionPickerDays.js'
import { verifiedOrNextCompleteFirstClass } from './ConnectionPickerFares.js'
import { ladderFare, ladderTotal, type FareContext } from './ConnectionPickerLadderFare.js'
import {
	NO_FARE, longDistanceAlternatives, rawRecommendation, recommendFor, recommendationCandidates, searchPriceOf,
	type Recommendation, type SearchVerification,
} from './ConnectionPickerSearchRules.js'

export type { Recommendation } from './ConnectionPickerSearchRules.js'

export interface UpgradeAwareSearchPrice {
	/** The day's pick before a first-class upgrade is proven. */
	rawRecommended: Recommendation
	/** The pick the list pins and marks. */
	recommended: Recommendation
	primary: Connection | null
	upgradeOffer: FareOffer | null
	/** A first-class search whose top fare is not proven a whole ticket. */
	upgradeAware: boolean
	effectiveSearchPrice: (connection: Connection) => number | null
	searchPriceOrLast: (connection: Connection) => number
}

/**
 * Which train the day opens on, and the price every row ranks by once a
 * first-class search's cheapest fare is proven a whole ticket or an upgrade.
 */
export const useUpgradeAwareSearchPrice = ({
	existingTicket, options, filters, all, pricedAll, usable, scoreValueOf, listIntervals, delays, model, notBefore,
	pickedWindow, fareContext, loadLadder,
}: {
	existingTicket: ExistingTicket | undefined
	options: FareOptions
	filters: FareFilters
	all: Connection[]
	pricedAll: Array<Connection & { price: number }>
	usable: (connection: { departure: string }) => boolean
	scoreValueOf: (connection: Connection) => number | null
	listIntervals: FareInterval[]
	delays: unknown
	model: unknown
	notBefore: string | undefined
	pickedWindow: FareInterval | null
	fareContext: FareContext
	loadLadder: (connection: Connection) => Promise<void>
}): UpgradeAwareSearchPrice => {
	const { ladders } = fareContext
	const firstClass = options.firstClass === true
	/**
	 * Which train the day opens on, and why.
	 *
	 * Derived from the very rows this list renders - the traveller's filters,
	 * punctuality and the outbound's arrival all already applied - so a
	 * recommendation can never reach for a train the traveller cannot see or
	 * cannot take.
	 */
	const rawRecommended = useMemo(
		() => rawRecommendation(existingTicket, all, pricedAll, usable, scoreValueOf),
		// `all` is rebuilt every render, so the INPUTS are what memoises this: the
		// same intervals under the same filters produce the same list.
		[listIntervals, filters, options.firstClass, delays, model, notBefore, existingTicket],
	)
	const primary = firstClass && !existingTicket ? rawRecommended?.cheapest ?? null : null
	const primaryKey = primary ? connectionKey(primary) : ''
	const fare = primary ? ladderFare(primary, fareContext) : NO_FARE
	const upgradeOffer = fare.upgradeOffer
	const longDistanceCandidates = useMemo(
		() => (upgradeOffer && primary ? longDistanceAlternatives(all, primary) : []),
		[all, primary, upgradeOffer],
	)
	const longDistanceResolution = useMemo(
		() => verifiedOrNextCompleteFirstClass(longDistanceCandidates, ladders, connectionKey, fareContext.hasBahnCard),
		[longDistanceCandidates, ladders, fareContext.hasBahnCard],
	)
	useEffect(() => {
		if (longDistanceResolution.next) {
			void loadLadder(longDistanceResolution.next)
		}
		// `loadLadder` owns duplicate suppression and is recreated each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [longDistanceResolution.next])
	const state: SearchVerification = {
		firstClass,
		primary,
		verification: fare.verification,
		primaryPrice: ladderTotal(fare, primary?.price ?? null),
		longDistanceVerified: longDistanceResolution.verified,
	}
	const effectiveRecommendationCandidates = useMemo(
		() => recommendationCandidates(all, firstClass, primary, ladders[primaryKey]?.kind === 'ready', state),
		[
			all, state.longDistanceVerified, primary,
			primaryKey, state.primaryPrice, upgradeOffer,
			state.verification, ladders, options.firstClass,
		],
	)
	// Inside the picked window too: a recommendation pinned above a narrowed list
	// while departing outside it is the clearest way to make the chip look broken.
	const recommended = useMemo(
		() => recommendFor(
			existingTicket,
			effectiveRecommendationCandidates.filter(candidate => usable(candidate) && inWindow(candidate, pickedWindow)),
			scoreValueOf,
		),
		[effectiveRecommendationCandidates, existingTicket, notBefore, pickedWindow, scoreValueOf],
	)
	const effectiveSearchPrice = (connection: Connection): number | null => searchPriceOf(connection, state)

	return {
		rawRecommended,
		recommended,
		primary,
		upgradeOffer,
		upgradeAware: firstClass && primary !== null && fare.verification !== false,
		effectiveSearchPrice,
		searchPriceOrLast: connection => effectiveSearchPrice(connection) ?? Number.POSITIVE_INFINITY,
	}
}
