import { useEffect } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { ExistingTicket } from '../lib/journeys.js'
import type { Connection, FareOptions } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { includedSecondClassFare, upgradeOfferFrom } from './ConnectionPickerFares.js'
import { ridesOnDeutschlandTicket, type FareContext } from './ConnectionPickerLadderFare.js'
import type { BaseFares, InFlight } from './ConnectionPickerLadders.js'

/** A listed upgrade whose second-class base is neither known nor asked for yet. */
const needsUpgradeBase = (candidate: Connection, context: FareContext): boolean => {
	const key = connectionKey(candidate)
	if (context.upgradeBaseFares[key] || !candidate.refreshToken) {
		return false
	}
	const offer = upgradeOfferFrom(context.ladders[key], candidate, context.hasBahnCard)
	if (!offer || ridesOnDeutschlandTicket(offer, candidate, context)) {
		return false
	}
	return includedSecondClassFare(context.ladders[key], context.hasBahnCard) === null
}

/** In a first-class search, asks for the second-class base of the first listed upgrade that lacks one. */
export const useUpgradeBaseRequests = ({
	existingTicket, options, all, fareContext, api, baseFares, inFlight,
}: {
	existingTicket: ExistingTicket | undefined
	options: FareOptions
	all: Connection[]
	fareContext: FareContext
	api: DbApi
	baseFares: BaseFares
	inFlight: InFlight
}): void => {
	const { ladders, upgradeBaseFares, hasBahnCard, allDeutschlandTicket, listIntervals } = fareContext
	const { baseFareAttempt, requestBaseFare, setUpgradeBaseFares } = baseFares
	useEffect(() => {
		if (existingTicket || !options.firstClass) {
			return
		}
		const connection = all.find(candidate => needsUpgradeBase(candidate, fareContext))
		const token = connection?.refreshToken
		if (!connection || !token) {
			return
		}
		const key = connectionKey(connection)
		const requestKey = `upgrade-base:${key}`
		if (!inFlight.current[requestKey]) {
			requestBaseFare(connection, token, key, requestKey, setUpgradeBaseFares)
		}
	}, [
		all, allDeutschlandTicket, api, baseFareAttempt, hasBahnCard, ladders, listIntervals,
		existingTicket, options, upgradeBaseFares,
	])
}
