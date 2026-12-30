import { useMemo } from 'react'
import { createDbApi } from './lib/db-api.js'
import { createVendoApi } from './lib/db-vendo.js'
import { createOperators } from './lib/operator-registry.js'
import type { Settings } from './lib/settings.js'
import { createWagenreihungApi } from './lib/wagenreihung.js'
import { checkoutInfrastructure, onBlocked, onVendoBlocked, reservationRegistry, sellerRegistry, transport } from './App-platform.js'

/** The network clients the app keeps for its lifetime, and the registries the settings narrow. */
export const useClients = (settings: Settings) => {
	const enabledReservationRegistry = useMemo(() => ({
		...reservationRegistry,
		providers: reservationRegistry.providers.filter(provider =>
			!settings.hiddenReservationProviders.includes(provider.id)),
	}), [settings.hiddenReservationProviders])
	const enabledSellerRegistry = useMemo(() => ({
		...sellerRegistry,
		providers: sellerRegistry.providers.filter(provider =>
			!settings.hiddenTicketSellers.includes(provider.id)),
	}), [settings.hiddenTicketSellers])
	// One api instance for the station lookahead, so React does not rebuild the
	// client on every keystroke.
	const lookupApi = useMemo(() => createDbApi({ transport, onBlocked, onVendoBlocked }), [])
	// Vendo supplies station suggestions and journey data used by the concrete
	// trip flows. Native fetch reaches it directly; the dev relay allows all
	// three DB hosts the app uses.
	const vendoApi = useMemo(() => createVendoApi({ transport, onBlocked: onVendoBlocked }), [])
	// Carriage order, on the third DB host. One instance so its per-departure
	// cache survives the companion being opened and closed again.
	const wagenreihungApi = useMemo(() => createWagenreihungApi({ transport }), [])
	/*
	 * Competing operators share the selected transport. Native builds call their
	 * public hosts directly; browser development and Electron route only the
	 * exact measured hosts and paths through their narrow local bridges.
	 */
	const operators = useMemo(() => createOperators(transport, {
		europeanSleeperBooking: checkoutInfrastructure.europeanSleeperBooking,
		snalltagetBooking: checkoutInfrastructure.snalltagetBooking,
		mavBooking: checkoutInfrastructure.mavBooking,
		pkpBooking: checkoutInfrastructure.pkpBooking,
		cdFareEvidence: checkoutInfrastructure.cdFareEvidence,
		cdBooking: checkoutInfrastructure.cdBooking,
		rates: sellerRegistry.rates,
	}), [])
	return { enabledReservationRegistry, enabledSellerRegistry, lookupApi, vendoApi, wagenreihungApi, operators }
}
