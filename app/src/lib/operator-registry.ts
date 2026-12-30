// Which competing operators the app knows about.
//
// This list is the only runtime registry. Adding a provider is an adapter plus
// its generated route asset and one line here; no picker, summary, calendar or
// runner code changes.
//
// `docs/other-operators-findings.md` records the measured route, transport and
// checkout evidence behind every entry. A source joins a surface only after
// that exact runtime has a complete-price path; another provider's success is
// never used as evidence for it.

import { createCdOperator, CD_OPERATOR_ID } from './operator-cd.js'
import { createFlixProvider, FLIX_ID } from './operator-flix.js'
import { createGoVoltaProvider, GOVOLTA_ID } from './operator-govolta.js'
import { createLeoProvider, LEO_ID } from './operator-leo.js'
import { createNightjetProvider, NIGHTJET_ID } from './operator-nightjet.js'
import { createRegioJetProvider, REGIOJET_ID } from './operator-regiojet.js'
import { createMavOperator, MAV_OPERATOR_ID } from './operator-mav.js'
import { createPkpOperator, PKP_OPERATOR_ID } from './operator-pkp.js'
import {
	createEuropeanSleeperOperator, EUROPEAN_SLEEPER_OPERATOR_ID,
} from './operator-european-sleeper.js'
import { createSnalltagetOperator, SNALLTAGET_OPERATOR_ID } from './operator-snalltaget.js'
import { createWestbahnProvider, WESTBAHN_ID } from './operator-westbahn.js'
import { createEcbRateProvider, type EcbRateProvider } from './seller-fx.js'
import type { CdExactBookingResolver, CdFareEvidenceResolver } from './seller-cd-types.js'
import type { EuropeanSleeperExactBookingResolver } from './seller-european-sleeper.js'
import type { MavExactBookingResolver } from './seller-mav.js'
import type { PkpExactBookingResolver } from './seller-pkp.js'
import type { SnalltagetExactBookingResolver } from './seller-snalltaget.js'
import type { ActiveOperator } from './operator-registry-scan.js'
import {
	cacheDays, operatorSupportsProducts, operatorSupportsSurface,
	type OperatorProvider, type OperatorSurface,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export {
	connectionMatchesHiddenOperator, connectionMatchesProvider, filterHiddenOperatorIntervals,
} from './operator-registry-intervals.js'
export {
	allTrips, cheapestPerProvider, scanOperatorDays,
	type ActiveOperator, type OperatorDayScanOptions,
} from './operator-registry-scan.js'

export interface OperatorRegistryOptions {
	europeanSleeperBooking?: EuropeanSleeperExactBookingResolver | null
	snalltagetBooking?: SnalltagetExactBookingResolver | null
	mavBooking?: MavExactBookingResolver | null
	pkpBooking?: PkpExactBookingResolver | null
	cdFareEvidence?: CdFareEvidenceResolver | null
	cdBooking?: CdExactBookingResolver | null
	rates?: EcbRateProvider
}

const JOURNEY_SELLER = 'journey-seller'

/** Installed-app provider catalogue shown in Profile before a route is selected. */
export const OPERATOR_SETTINGS_CATALOG = [
	{ id: FLIX_ID, name: 'FlixTrain', role: 'operator' },
	{ id: WESTBAHN_ID, name: 'Westbahn', role: 'operator' },
	{ id: LEO_ID, name: 'Leo Express', role: 'operator' },
	{ id: REGIOJET_ID, name: 'RegioJet', role: 'operator' },
	{ id: GOVOLTA_ID, name: 'GoVolta', role: 'operator' },
	{ id: NIGHTJET_ID, name: '\u00d6BB Nightjet', role: 'operator' },
	{ id: EUROPEAN_SLEEPER_OPERATOR_ID, name: 'European Sleeper', role: 'operator' },
	{ id: SNALLTAGET_OPERATOR_ID, name: 'Sn\u00e4llt\u00e5get', role: 'operator' },
	{ id: MAV_OPERATOR_ID, name: 'M\u00c1V', role: JOURNEY_SELLER },
	{ id: PKP_OPERATOR_ID, name: 'PKP Intercity', role: JOURNEY_SELLER },
	{ id: CD_OPERATOR_ID, name: '\u010cD', role: JOURNEY_SELLER },
] as const satisfies ReadonlyArray<Pick<OperatorProvider, 'id' | 'name' | 'role'>>

export const createOperators = (
	transport: Transport,
	{
		europeanSleeperBooking = null,
		snalltagetBooking = null,
		mavBooking = null,
		pkpBooking = null,
		cdFareEvidence = null,
		cdBooking = null,
		rates = createEcbRateProvider({ transport }),
	}: OperatorRegistryOptions = {},
): OperatorProvider[] => [
	// Cached at the registry, so every surface shares one day's fetch - the
	// calendar pass and the day list used to ask for the same day separately.
	cacheDays(createFlixProvider(transport)),
	cacheDays(createWestbahnProvider(transport)),
	cacheDays(createLeoProvider(transport)),
	cacheDays(createRegioJetProvider(transport)),
	cacheDays(createGoVoltaProvider(transport)),
	cacheDays(createNightjetProvider(transport)),
	createEuropeanSleeperOperator({
		transport,
		resolveExactBooking: europeanSleeperBooking,
	}),
	createSnalltagetOperator({
		transport,
		rates,
		resolveExactBooking: snalltagetBooking,
	}),
	createMavOperator({
		transport,
		resolveExactBooking: mavBooking,
	}),
	// PKP Intercity and CD search for themselves again (2026-09-08). Their route
	// gate is now the country their own shop sells from rather than the handful
	// of station pairs that had been measured first, so a traveller going to
	// Wroclaw or Brno sees the same comparison a traveller to Warszawa saw.
	createPkpOperator({
		transport,
		rates,
		resolveExactBooking: pkpBooking,
	}),
	createCdOperator({
		transport,
		rates,
		resolveFareEvidence: cdFareEvidence,
		resolveExactBooking: cdBooking,
	}),
]

export interface BlockedOperator {
	providerId: string
	name: string
	blocker: 'party' | 'first-class'
	reason: string | null
}

/** One route question to the registry: who could price this party, here, on this surface. */
export interface OperatorQuery {
	providers: readonly OperatorProvider[]
	origin: Station
	destination: Station
	options: FareOptions
	/**
	 * Provider ids the traveller switched off. None when omitted.
	 *
	 * Applied HERE rather than at each surface, because this is the one place
	 * every surface already asks - the calendar markers, the day list, the
	 * summary check and the background run all go silent together, which is the
	 * only behaviour a switch labelled "off" can honestly have.
	 */
	hidden?: readonly string[]
	/** Every surface when omitted. */
	surface?: OperatorSurface
}

/** Providers on this surface matching the search's products and not switched off. */
const considered = (
	providers: readonly OperatorProvider[],
	options: FareOptions,
	hidden: readonly string[],
	surface: OperatorSurface | undefined,
): OperatorProvider[] => {
	if (options.deutschlandTicketOnly) {
		return []
	}
	return providers.filter(provider =>
		(!surface || operatorSupportsSurface(provider, surface)) &&
		!hidden.includes(provider.id) &&
		operatorSupportsProducts(provider, options.products))
}

/**
 * The providers that serve this route AND can price this party.
 *
 * Free of requests by construction - `serves` reads shipped data and `blocks`
 * reads the options - which is what lets every surface ask this question before
 * deciding whether to render anything at all.
 */
export const activeOperators = (query: OperatorQuery): ActiveOperator[] => {
	const { providers, origin, destination, options, hidden = [], surface } = query
	const active: ActiveOperator[] = []
	for (const provider of considered(providers, options, hidden, surface)) {
		if (provider.blocks(options) !== null) {
			continue
		}
		const route = provider.serves(origin, destination)
		if (route) {
			active.push({ provider, route })
		}
	}
	return active
}

/** Providers on this route that cannot price the selected party or class. */
export const blockedOperators = (query: OperatorQuery): BlockedOperator[] => {
	const { providers, origin, destination, options, hidden = [], surface } = query
	const blocked: BlockedOperator[] = []
	for (const provider of considered(providers, options, hidden, surface)) {
		const blocker = provider.serves(origin, destination) ? provider.blocks(options) : null
		if (blocker !== null) {
			blocked.push({
				providerId: provider.id,
				name: provider.name,
				blocker,
				reason: provider.blockReason?.(options, blocker) ?? null,
			})
		}
	}
	return blocked
}

/** Why nobody could be compared, when nobody could. Null if someone can. */
export const blockedReason = (query: OperatorQuery): 'party' | 'first-class' | null => {
	if (activeOperators(query).length > 0) {
		return null
	}
	return blockedOperators(query)[0]?.blocker ?? null
}
