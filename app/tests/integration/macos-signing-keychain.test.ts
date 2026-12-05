import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	cleanupSigningKeychain,
	prepareSigningKeychain,
} from '../../scripts/macos-signing-keychain.mjs'

const temporaryDirectories: string[] = []

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { force: true, recursive: true })))
})

describe('macOS signing keychain', () => {
	it('makes the imported identity visible to codesign and restores the user keychains', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-keychain-'))
		temporaryDirectories.push(directory)
		const calls: string[][] = []
		const expectedIdentity = 'Developer ID Application: Maximilian Ritter (T9RHL46525)'
		const runSecurity = async (args: string[]) => {
			calls.push(args)
			if (args[0] === 'list-keychains' && !args.includes('-s')) {
				return '    "/Users/runner/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n'
			}
			if (args[0] === 'default-keychain' && !args.includes('-s')) {
				return '    "/Users/runner/Library/Keychains/login.keychain-db"\n'
			}
			if (args[0] === 'find-identity') {
				return `  1) ABCDEF "${expectedIdentity}"\n     1 valid identities found\n`
			}
			return ''
		}
		const config = {
			keychain: join(directory, 'desktop.keychain-db'),
			keychainPassword: 'temporary-password',
			p12Path: join(directory, 'developer-id.p12'),
			p12Password: 'certificate-password',
			expectedIdentity,
			statePath: join(directory, 'keychain-state.json'),
		}

		await prepareSigningKeychain(config, { runSecurity })

		const searchList = calls.find(args => args[0] === 'list-keychains' && args.includes('-s'))
		expect(searchList).toEqual([
			'list-keychains',
			'-d',
			'user',
			'-s',
			config.keychain,
			'/Users/runner/Library/Keychains/login.keychain-db',
			'/Library/Keychains/System.keychain',
		])
		expect(calls).toContainEqual([
			'default-keychain',
			'-d',
			'user',
			'-s',
			config.keychain,
		])
		expect(calls).toContainEqual([
			'set-key-partition-list',
			'-S',
			'apple-tool:,apple:,codesign:',
			'-s',
			'-k',
			config.keychainPassword,
			config.keychain,
		])
		const identityIndex = calls.findIndex(args => args[0] === 'find-identity')
		expect(identityIndex).toBeGreaterThan(calls.findIndex(args => args[0] === 'default-keychain' && args.includes('-s')))

		calls.length = 0
		await cleanupSigningKeychain(config, { runSecurity })

		expect(calls).toContainEqual([
			'default-keychain',
			'-d',
			'user',
			'-s',
			'/Users/runner/Library/Keychains/login.keychain-db',
		])
		expect(calls).toContainEqual([
			'list-keychains',
			'-d',
			'user',
			'-s',
			'/Users/runner/Library/Keychains/login.keychain-db',
			'/Library/Keychains/System.keychain',
		])
		expect(calls.at(-1)).toEqual(['delete-keychain', config.keychain])
	})
})
