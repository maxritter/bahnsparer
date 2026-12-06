import { execFile } from 'node:child_process'
import { access, chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)

const runSecurityCommand = async args => {
	try {
		const { stdout } = await execFileAsync('/usr/bin/security', args, {
			encoding: 'utf8',
			maxBuffer: 1024 * 1024,
		})
		return stdout
	} catch (error) {
		const stderr = error && typeof error === 'object' && 'stderr' in error
			? String(error.stderr).trim()
			: ''
		throw new Error(`security ${args[0]} failed${stderr ? `: ${stderr}` : ''}`)
	}
}

const parseKeychains = output => [...output.matchAll(/"([^"]+)"/g)].map(match => match[1])

const requireValue = (value, name) => {
	if (!value) {
		throw new Error(`${name} is required`)
	}
	return value
}

export const prepareSigningKeychain = async (config, dependencies = {}) => {
	const runSecurity = dependencies.runSecurity ?? runSecurityCommand
	const keychain = requireValue(config.keychain, 'keychain')
	const keychainPassword = requireValue(config.keychainPassword, 'keychainPassword')
	const p12Path = requireValue(config.p12Path, 'p12Path')
	const p12Password = requireValue(config.p12Password, 'p12Password')
	const expectedIdentity = requireValue(config.expectedIdentity, 'expectedIdentity')
	const statePath = requireValue(config.statePath, 'statePath')
	const originalSearch = parseKeychains(await runSecurity(['list-keychains', '-d', 'user']))
	const originalDefault = parseKeychains(await runSecurity(['default-keychain', '-d', 'user']))[0] ?? null

	await writeFile(statePath, `${JSON.stringify({ originalDefault, originalSearch })}\n`, { mode: 0o600 })
	await chmod(statePath, 0o600)
	await runSecurity(['create-keychain', '-p', keychainPassword, keychain])
	await runSecurity(['unlock-keychain', '-p', keychainPassword, keychain])
	await runSecurity(['set-keychain-settings', '-lut', '21600', keychain])
	await runSecurity([
		'import',
		p12Path,
		'-k',
		keychain,
		'-T',
		'/usr/bin/codesign',
		'-T',
		'/usr/bin/productbuild',
		'-P',
		p12Password,
	])
	await runSecurity([
		'set-key-partition-list',
		'-S',
		'apple-tool:,apple:,codesign:',
		'-s',
		'-k',
		keychainPassword,
		keychain,
	])
	const searchList = [keychain, ...originalSearch.filter(path => path !== keychain)]
	await runSecurity(['list-keychains', '-d', 'user', '-s', ...searchList])
	await runSecurity(['default-keychain', '-d', 'user', '-s', keychain])
	await runSecurity(['unlock-keychain', '-p', keychainPassword, keychain])

	const identities = await runSecurity(['find-identity', '-v', '-p', 'codesigning', keychain])
	const matches = identities
		.split(/\r?\n/)
		.filter(line => line.includes(`"${expectedIdentity}"`))
	if (matches.length !== 1) {
		throw new Error(`Expected one valid ${expectedIdentity} identity, found ${matches.length}`)
	}
}

export const cleanupSigningKeychain = async (config, dependencies = {}) => {
	const runSecurity = dependencies.runSecurity ?? runSecurityCommand
	const keychain = requireValue(config.keychain, 'keychain')
	const statePath = requireValue(config.statePath, 'statePath')
	let state = null
	try {
		state = JSON.parse(await readFile(statePath, 'utf8'))
	} catch (error) {
		if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
			throw error
		}
	}

	const errors = []
	if (state?.originalDefault) {
		try {
			await runSecurity(['default-keychain', '-d', 'user', '-s', state.originalDefault])
		} catch (error) {
			errors.push(error)
		}
	}
	if (state?.originalSearch?.length > 0) {
		try {
			await runSecurity(['list-keychains', '-d', 'user', '-s', ...state.originalSearch])
		} catch (error) {
			errors.push(error)
		}
	}
	try {
		await runSecurity(['delete-keychain', keychain])
	} catch {
		await rm(keychain, { force: true })
	}
	await rm(statePath, { force: true })
	try {
		await access(keychain)
		errors.push(new Error(`Could not remove temporary keychain ${keychain}`))
	} catch {
		// The keychain file is gone.
	}
	if (errors.length > 0) {
		throw new AggregateError(errors, 'Could not restore the user keychain state')
	}
}

const configFromEnvironment = () => ({
	keychain: process.env.CSC_KEYCHAIN,
	keychainPassword: process.env.CSC_KEYCHAIN_PASSWORD,
	p12Path: process.env.DEVELOPER_ID_P12,
	p12Password: process.env.DEVELOPER_ID_PASSWORD,
	expectedIdentity: process.env.EXPECTED_IDENTITY,
	statePath: process.env.CSC_KEYCHAIN_STATE,
})

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	const [command] = process.argv.slice(2)
	const config = configFromEnvironment()
	if (command === 'prepare') {
		await prepareSigningKeychain(config)
	} else if (command === 'cleanup') {
		await cleanupSigningKeychain(config)
	} else {
		throw new Error('Usage: node scripts/macos-signing-keychain.mjs <prepare|cleanup>')
	}
}
