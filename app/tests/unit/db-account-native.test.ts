import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
	platform: 'ios',
	authorize: vi.fn(),
	readSecret: vi.fn(),
	writeSecret: vi.fn(),
	deleteSecrets: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => native.platform !== 'web',
		getPlatform: () => native.platform,
	},
	registerPlugin: vi.fn(() => ({
		authorize: native.authorize,
		readSecret: native.readSecret,
		writeSecret: native.writeSecret,
		deleteSecrets: native.deleteSecrets,
	})),
}))

import {
	dbAccountNativeAuthBridge,
	dbLoginFailureMessage,
	supportsDbAccountAuth,
} from '../../src/lib/db-account-native.js'

describe('dbLoginFailureMessage', () => {
	const rejection = (code: string): Error => Object.assign(new Error('native rejection'), { code })

	it('names what failed for each native rejection, and the next step', () => {
		expect(dbLoginFailureMessage(rejection('DB_AUTH_CANCELLED'))).toMatch(/^Anmeldung abgebrochen/)
		expect(dbLoginFailureMessage(rejection('DB_AUTH_UNSUPPORTED')))
			.toBe('Der Browser hat die DB-Anmeldung nicht abgeschlossen. Versuche es erneut.')
		expect(dbLoginFailureMessage(rejection('DB_AUTH_START_FAILED')))
			.toBe('Die DB-Anmeldeseite konnte nicht ge\u00f6ffnet werden. Versuche es erneut.')
		expect(dbLoginFailureMessage(rejection('DB_AUTH_ALREADY_OPEN')))
			.toBe('Die DB-Anmeldeseite konnte nicht ge\u00f6ffnet werden. Versuche es erneut.')
		expect(dbLoginFailureMessage(rejection('DB_AUTH_SECURE_STORAGE_FAILED'))).toMatch(/^Der sichere Speicher/)
	})

	it('treats the OAuth client\'s own cancellation like the native one', () => {
		expect(dbLoginFailureMessage(new Error('OAuth authorization was cancelled'))).toMatch(/^Anmeldung abgebrochen/)
	})

	it('falls back to the generic line for a failed code exchange', () => {
		expect(dbLoginFailureMessage(new Error('DB account authorization failed')))
			.toBe('Die Anmeldung konnte nicht abgeschlossen werden. Versuche es erneut.')
		expect(dbLoginFailureMessage('not even an error'))
			.toBe('Die Anmeldung konnte nicht abgeschlossen werden. Versuche es erneut.')
	})
})

describe('native DB-account bridge', () => {
	beforeEach(() => {
		native.platform = 'ios'
		native.authorize.mockReset()
		native.readSecret.mockReset()
		native.writeSecret.mockReset()
		native.deleteSecrets.mockReset()
	})

	it.each(['ios', 'android'])('forwards OAuth and secure storage on %s', async platform => {
		native.platform = platform
		native.authorize.mockResolvedValue({ url: 'dbnav://dbnavigator.bahn.de/login/success?code=ok' })
		native.readSecret.mockResolvedValue({ value: 'refresh-token' })
		native.writeSecret.mockResolvedValue(undefined)
		native.deleteSecrets.mockResolvedValue(undefined)

		expect(supportsDbAccountAuth()).toBe(true)
		await expect(dbAccountNativeAuthBridge.authorize({
			url: 'https://accounts.bahn.de/auth',
			callbackScheme: 'dbnav',
		})).resolves.toBe('dbnav://dbnavigator.bahn.de/login/success?code=ok')
		await expect(dbAccountNativeAuthBridge.readSecret('db-account.refresh-token'))
			.resolves.toBe('refresh-token')
		await expect(dbAccountNativeAuthBridge.writeSecret('db-account.refresh-token', 'rotated'))
			.resolves.toBeUndefined()
		await expect(dbAccountNativeAuthBridge.deleteSecrets(['db-account.refresh-token']))
			.resolves.toBeUndefined()

		expect(native.writeSecret).toHaveBeenCalledWith({
			key: 'db-account.refresh-token',
			value: 'rotated',
		})
		expect(native.deleteSecrets).toHaveBeenCalledWith({ keys: ['db-account.refresh-token'] })
	})

	it('maps a missing native secret to null', async () => {
		native.readSecret.mockResolvedValue({})

		await expect(dbAccountNativeAuthBridge.readSecret('db-account.refresh-token')).resolves.toBeNull()
	})

	it.each(['web', 'electron'])('fails before calling the native plugin on %s', async platform => {
		native.platform = platform

		expect(supportsDbAccountAuth()).toBe(false)
		await expect(dbAccountNativeAuthBridge.authorize({ url: 'https://accounts.bahn.de', callbackScheme: 'dbnav' }))
			.rejects.toThrow('only available in the iOS and Android apps')
		await expect(dbAccountNativeAuthBridge.readSecret('db-account.refresh-token'))
			.rejects.toThrow('only available in the iOS and Android apps')
		await expect(dbAccountNativeAuthBridge.writeSecret('db-account.refresh-token', 'token'))
			.rejects.toThrow('only available in the iOS and Android apps')
		await expect(dbAccountNativeAuthBridge.deleteSecrets(['db-account.refresh-token']))
			.rejects.toThrow('only available in the iOS and Android apps')

		expect(native.authorize).not.toHaveBeenCalled()
		expect(native.readSecret).not.toHaveBeenCalled()
		expect(native.writeSecret).not.toHaveBeenCalled()
		expect(native.deleteSecrets).not.toHaveBeenCalled()
	})
})
