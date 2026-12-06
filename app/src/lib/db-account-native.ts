import { Capacitor, registerPlugin } from '@capacitor/core'

import type { DbAccountNativeAuthBridge, DbAccountAuthorizationRequest } from './db-account.js'

interface DbAccountAuthPlugin {
	authorize(request: DbAccountAuthorizationRequest): Promise<{ url: string }>
	readSecret(options: { key: string }): Promise<{ value?: string | null }>
	writeSecret(options: { key: string; value: string }): Promise<void>
	deleteSecrets(options: { keys: string[] }): Promise<void>
}

const nativePlugin = registerPlugin<DbAccountAuthPlugin>('DbAccountAuth')

/** Whether this binary contains the native OAuth and secure-storage bridge. */
export const supportsDbAccountAuth = (): boolean => {
	if (!Capacitor.isNativePlatform()) {
		return false
	}
	const platform = Capacitor.getPlatform()
	return platform === 'ios' || platform === 'android'
}

const rejectionCode = (error: unknown): string => {
	if (typeof error !== 'object' || error === null || !('code' in error)) {
		return ''
	}
	return typeof error.code === 'string' ? error.code : ''
}

/**
 * What the Profil card says when a login attempt ends without a session.
 *
 * The native bridges reject with a stable `code`; the first report of the
 * generic line ("Die Anmeldung konnte nicht abgeschlossen werden", Pixel 4a,
 * 2026-09-07) hid that no browser had opened at all. Each line names what
 * failed and the next useful action.
 */
export const dbLoginFailureMessage = (error: unknown): string => {
	const code = rejectionCode(error)
	const message = error instanceof Error ? error.message : ''
	if (code === 'DB_AUTH_CANCELLED' || /cancel|aborted/i.test(message)) {
		return 'Anmeldung abgebrochen. Es wurden keine Daten \u00fcbernommen.'
	}
	switch (code) {
		case 'DB_AUTH_UNSUPPORTED':
			return 'Der Browser hat die DB-Anmeldung nicht abgeschlossen. Versuche es erneut.'
		case 'DB_AUTH_START_FAILED':
		case 'DB_AUTH_ALREADY_OPEN':
			return 'Die DB-Anmeldeseite konnte nicht ge\u00f6ffnet werden. Versuche es erneut.'
		case 'DB_AUTH_SECURE_STORAGE_FAILED':
			return 'Der sichere Speicher dieses Ger\u00e4ts ist nicht verf\u00fcgbar. Die Anmeldung wurde nicht gespeichert.'
		default:
			return 'Die Anmeldung konnte nicht abgeschlossen werden. Versuche es erneut.'
	}
}

const requireNativeBridge = (): void => {
	if (!supportsDbAccountAuth()) {
		throw new Error('DB account login is only available in the iOS and Android apps')
	}
}

/**
 * Native DB-account bridge used by the OAuth client.
 *
 * Only the refresh token crosses this boundary. Access tokens, PKCE state and
 * verifier stay in JavaScript memory and are never written to Preferences.
 */
export const dbAccountNativeAuthBridge: DbAccountNativeAuthBridge = {
	storage: 'native-secure',
	async authorize(request): Promise<string> {
		requireNativeBridge()
		const result = await nativePlugin.authorize(request)
		return result.url
	},
	async readSecret(key): Promise<string | null> {
		requireNativeBridge()
		const result = await nativePlugin.readSecret({ key })
		return result.value ?? null
	},
	async writeSecret(key, value): Promise<void> {
		requireNativeBridge()
		await nativePlugin.writeSecret({ key, value })
	},
	async deleteSecrets(keys): Promise<void> {
		requireNativeBridge()
		await nativePlugin.deleteSecrets({ keys })
	},
}
