import { Capacitor } from '@capacitor/core'
import type { SyncPlatform } from './components/SyncSettings.js'
import { androidDbTransport } from './lib/android-db-transport.js'
import { createBlockRecovery } from './lib/db-cookies.js'
import { desktopTransport } from './lib/desktop.js'
import { createProviderCheckoutInfrastructure } from './lib/provider-checkout.js'
import { FOREGROUND_REQUEST_POLICY, withRequestPolicy } from './lib/request-policy.js'
import { createReservationProviderRegistry } from './lib/reservation-provider-registry.js'
import { capgoSellerCheckoutBrowserClient } from './lib/seller-checkout-capgo.js'
import { desktopSellerCheckoutBrowserClient } from './lib/seller-checkout-desktop.js'
import { createSellerQuoteRegistry } from './lib/seller-registry.js'
import { directTransport, devRelayTransport } from './lib/transport.js'
import type { Transport } from './lib/types.js'
import { syncPlatformFor } from './App-status.js'

// Electron crosses into Chromium's native network stack through its narrow
// preload bridge. Browser development alone uses Vite's curl relay; production
// bundles strip that endpoint and use the platform's direct fetch otherwise.
// Whichever it is, every attempt gets a deadline and transient failures a
// paced retry (request-policy.ts), so no check can wait forever on one request.
const mobileOrBrowserTransport = (): Transport => {
	if (Capacitor.getPlatform() === 'android') {
		return androidDbTransport(directTransport)
	}
	return Capacitor.isNativePlatform() || !import.meta.env.DEV ? directTransport : devRelayTransport
}
export const transport = withRequestPolicy(
	desktopTransport() ?? mobileOrBrowserTransport(),
	FOREGROUND_REQUEST_POLICY,
)
export const native = Capacitor.isNativePlatform()

const checkoutBrowserClient = native
	? capgoSellerCheckoutBrowserClient : desktopSellerCheckoutBrowserClient()
export const checkoutInfrastructure = createProviderCheckoutInfrastructure(checkoutBrowserClient)
export const reservationRegistry = createReservationProviderRegistry(transport, {
	cdBooking: checkoutInfrastructure.cdReservationBooking,
	oebbReservationBooking: checkoutInfrastructure.oebbReservationBooking,
	mavReservationBooking: checkoutInfrastructure.mavReservationBooking,
	oebbFallbackFares: checkoutInfrastructure.oebbFallbackFares,
	checkout: checkoutInfrastructure.runtime,
})
export const sellerRegistry = createSellerQuoteRegistry(transport, {
	checkout: checkoutInfrastructure.runtime,
	mavBooking: checkoutInfrastructure.mavBooking,
	cdFareEvidence: checkoutInfrastructure.cdFareEvidence,
	cdBooking: checkoutInfrastructure.cdBooking,
	europeanSleeperBooking: checkoutInfrastructure.europeanSleeperBooking,
	snalltagetBooking: checkoutInfrastructure.snalltagetBooking,
	pkpBooking: checkoutInfrastructure.pkpBooking,
	trenitaliaBooking: checkoutInfrastructure.trenitaliaBooking,
})
// DB's bot manager stores a block in a cookie this device keeps for up to a
// year, so a blocked app stayed blocked through every relaunch. ONE recovery
// per API family for the whole session: `int.bahn.de`'s guaranteed 403 on
// Android must not spend Vendo's own Cronet cookie reset.
export const onBlocked = createBlockRecovery()
export const onVendoBlocked = createBlockRecovery()
export const platform: SyncPlatform = syncPlatformFor(native, Capacitor.getPlatform())
export const nativePlatform = platform === 'web' ? undefined : platform

/** Spread onto a container the traveller cannot reach right now. */
export const inertWhen = (hidden: boolean): { inert?: true } => (hidden ? { inert: true } : {})

let fallbackIdCounter = 0
export const newId = (): string => {
	if (typeof globalThis.crypto?.randomUUID === 'function') {
		return globalThis.crypto.randomUUID()
	}
	if (typeof globalThis.crypto?.getRandomValues === 'function') {
		const bytes = new Uint8Array(12)
		globalThis.crypto.getRandomValues(bytes)
		return `w${Date.now()}${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
	}
	fallbackIdCounter += 1
	return `w${Date.now()}-${fallbackIdCounter}`
}
