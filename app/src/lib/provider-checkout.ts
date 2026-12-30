import {
	createCdReservationBookingResolver, createCdReservationCheckoutFlow,
	createCdReservationCheckoutStore, type CdReservationBookingResolver,
} from './cd-reservation-checkout.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
	createMavSellerCheckoutFlow,
} from './seller-mav-checkout.js'
import type { MavExactBookingResolver } from './seller-mav.js'
import {
	createMavReservationBookingResolver, createMavReservationCheckoutFlow,
	createMavReservationCheckoutStore,
} from './mav-reservation-checkout.js'
import type { MavReservationBookingResolver } from './mav-reservation-provider.js'
import {
	createOebbCheckoutHandoffStore, createOebbReservationBookingResolver, createOebbSellerCheckoutFlow,
	createOebbWebViewQuoteResolver,
} from './seller-oebb-checkout.js'
import type {
	OebbExactFareResolver, OebbReservationBookingResolver,
} from './seller-oebb.js'
import {
	createCdAutomatedBookingResolver, createCdSellerCheckoutFlow,
	createCdSellerCheckoutStore, createCdWebFareEvidenceResolver,
} from './seller-cd-checkout.js'
import type { CdExactBookingResolver, CdFareEvidenceResolver } from './seller-cd-types.js'
import {
	createEuropeanSleeperAutomatedBookingResolver, createEuropeanSleeperCheckoutHandoffStore,
	createEuropeanSleeperSellerCheckoutFlow,
} from './seller-european-sleeper-checkout.js'
import type { EuropeanSleeperExactBookingResolver } from './seller-european-sleeper.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
	createSnalltagetSellerCheckoutFlow,
} from './seller-snalltaget-checkout.js'
import type { SnalltagetExactBookingResolver } from './seller-snalltaget.js'
import {
	createPkpAutomatedBookingResolver, createPkpCheckoutHandoffStore, createPkpSellerCheckoutFlow,
} from './seller-pkp-checkout.js'
import type { PkpExactBookingResolver } from './seller-pkp.js'
import {
	createTrenitaliaAutomatedBookingResolver, createTrenitaliaCheckoutHandoffStore,
	createTrenitaliaSellerCheckoutFlow,
} from './seller-trenitalia-checkout.js'
import type { TrenitaliaExactBookingResolver } from './seller-trenitalia.js'
import {
	createSellerCheckoutRuntime, type SellerCheckoutBrowserClient, type SellerCheckoutRuntime,
} from './seller-checkout-runtime.js'

export interface ProviderCheckoutInfrastructure {
	runtime: SellerCheckoutRuntime | null
	mavBooking: MavExactBookingResolver | null
	mavReservationBooking: MavReservationBookingResolver | null
	cdReservationBooking: CdReservationBookingResolver | null
	oebbReservationBooking: OebbReservationBookingResolver | null
	oebbFallbackFares: OebbExactFareResolver | null
	cdFareEvidence: CdFareEvidenceResolver | null
	cdBooking: CdExactBookingResolver | null
	europeanSleeperBooking: EuropeanSleeperExactBookingResolver | null
	snalltagetBooking: SnalltagetExactBookingResolver | null
	pkpBooking: PkpExactBookingResolver | null
	trenitaliaBooking: TrenitaliaExactBookingResolver | null
}

/** One shared native checkout runtime; every resolver and flow owns the same one-use store. */
export const createProviderCheckoutInfrastructure = (
	client: SellerCheckoutBrowserClient | null,
): ProviderCheckoutInfrastructure => {
	if (!client) {
		return {
			runtime: null, mavBooking: null, mavReservationBooking: null,
			cdReservationBooking: null,
			oebbReservationBooking: null, oebbFallbackFares: null,
			cdFareEvidence: null, cdBooking: null,
			europeanSleeperBooking: null, snalltagetBooking: null, pkpBooking: null,
			trenitaliaBooking: null,
		}
	}
	const mavStore = createMavCheckoutHandoffStore()
	const mavReservationStore = createMavReservationCheckoutStore()
	const cdReservationStore = createCdReservationCheckoutStore()
	const oebbStore = createOebbCheckoutHandoffStore()
	const cdSellerStore = createCdSellerCheckoutStore()
	const europeanSleeperStore = createEuropeanSleeperCheckoutHandoffStore()
	const snalltagetStore = createSnalltagetCheckoutHandoffStore()
	const pkpStore = createPkpCheckoutHandoffStore()
	const trenitaliaStore = createTrenitaliaCheckoutHandoffStore()
	const runtime = createSellerCheckoutRuntime({
		client,
		flows: [
			createMavSellerCheckoutFlow(mavStore),
			createMavReservationCheckoutFlow(mavReservationStore),
			createCdReservationCheckoutFlow(cdReservationStore),
			createOebbSellerCheckoutFlow(oebbStore),
			createCdSellerCheckoutFlow(cdSellerStore),
			createEuropeanSleeperSellerCheckoutFlow(europeanSleeperStore),
			createSnalltagetSellerCheckoutFlow(snalltagetStore),
			createPkpSellerCheckoutFlow(pkpStore),
			createTrenitaliaSellerCheckoutFlow(trenitaliaStore),
		],
	})
	return {
		runtime,
		mavBooking: createMavAutomatedBookingResolver(mavStore),
		mavReservationBooking: createMavReservationBookingResolver(mavReservationStore),
		cdReservationBooking: createCdReservationBookingResolver(cdReservationStore),
		oebbReservationBooking: createOebbReservationBookingResolver(oebbStore),
		oebbFallbackFares: createOebbWebViewQuoteResolver({ client, store: oebbStore }),
		cdFareEvidence: createCdWebFareEvidenceResolver({ client }),
		cdBooking: createCdAutomatedBookingResolver(cdSellerStore),
		europeanSleeperBooking: createEuropeanSleeperAutomatedBookingResolver(europeanSleeperStore),
		snalltagetBooking: createSnalltagetAutomatedBookingResolver(snalltagetStore),
		pkpBooking: createPkpAutomatedBookingResolver(pkpStore),
		trenitaliaBooking: createTrenitaliaAutomatedBookingResolver(trenitaliaStore),
	}
}
