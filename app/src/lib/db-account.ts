import type { BahnBonus } from './bahnbonus.js'
import { DbAccountError, defaultRandomBytes, defaultSha256 } from './db-account-codec.js'
import { createDbAccountReads } from './db-account-reads.js'
import { createDbAccountSession, type ProfileCache } from './db-account-session.js'
import type { Transport } from './types.js'

export { DbAccountError } from './db-account-codec.js'
export {
	DB_ACCOUNT_AUTHORIZE_URL,
	DB_ACCOUNT_REFRESH_TOKEN_KEY,
	DB_ACCOUNT_TOKEN_URL,
} from './db-account-session.js'

/** Input passed to the native system-authentication bridge. */
export interface DbAccountAuthorizationRequest {
	url: string
	callbackScheme: string
}

/**
 * Native-only account bridge.
 *
 * The implementation must use Keychain/Keystore for secrets. Preferences,
 * synced storage, and iCloud are not valid implementations of this contract.
 */
export interface DbAccountNativeAuthBridge {
	readonly storage: 'native-secure'
	authorize(request: DbAccountAuthorizationRequest): Promise<string>
	readSecret(key: string): Promise<string | null>
	writeSecret(key: string, value: string): Promise<void>
	deleteSecrets(keys: string[]): Promise<void>
}

/** One paid order and the journey documents attached to it. */
export interface DbAccountOrderReference {
	orderNumber: string
	customerRequestIds: string[]
}

/** One trip saved in the signed-in account without a paid order. */
export interface DbAccountSavedJourneyReference {
	rkUuid: string
}

/** Current and historical journey references returned by the account. */
export interface DbAccountJourneyOverview {
	orders: DbAccountOrderReference[]
	saved: DbAccountSavedJourneyReference[]
}

/** Authenticated DB-account reads used by the import layer. */
export interface DbAccountClient {
	login(): Promise<void>
	hasSession(): Promise<boolean>
	logout(): Promise<void>
	loadIdentity(): Promise<string | null>
	loadBahnBonus(): Promise<BahnBonus>
	loadJourneyOverview(): Promise<DbAccountJourneyOverview>
	/** The order's journey document, or null when DB no longer has it. */
	loadOrderJourney(orderNumber: string, customerRequestId: string): Promise<unknown>
	/** The saved trip, or null when DB no longer has it. */
	loadSavedJourney(rkUuid: string): Promise<unknown>
}

/** Injected dependencies for the pure account client. */
export interface CreateDbAccountClientOptions {
	transport: Transport
	auth: DbAccountNativeAuthBridge
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	sha256?: (value: string) => Promise<Uint8Array>
}

/** Create the transport- and native-auth-injected DB-account client. */
export const createDbAccountClient = ({
	transport,
	auth,
	now = Date.now,
	randomBytes = defaultRandomBytes,
	sha256 = defaultSha256,
}: CreateDbAccountClientOptions): DbAccountClient => {
	if (auth.storage !== 'native-secure') {
		throw new DbAccountError('DB account tokens require a native secure bridge')
	}
	const profiles: ProfileCache = { profile: null, inFlight: null }
	const session = createDbAccountSession({ transport, auth, now, randomBytes, sha256, profiles })
	return {
		login: session.login,
		hasSession: session.hasSession,
		logout: session.logout,
		...createDbAccountReads(session, profiles),
	}
}
