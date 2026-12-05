import { listPackage } from '@electron/asar'
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses'
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ALLOWED_ROOTS = new Set(['/assets', '/desktop-dist', '/dist', '/package.json'])
const EXPECTED_FUSES = new Map([
	[FuseV1Options.RunAsNode, FuseState.DISABLE],
	[FuseV1Options.EnableCookieEncryption, FuseState.ENABLE],
	[FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
	[FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
	[FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE],
	[FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
	[FuseV1Options.LoadBrowserProcessSpecificV8Snapshot, FuseState.DISABLE],
	[FuseV1Options.GrantFileProtocolExtraPrivileges, FuseState.DISABLE],
	[FuseV1Options.WasmTrapHandlers, FuseState.ENABLE],
])

export const inspectPackageEntries = entries => {
	const violations = entries.filter(entry => {
		const normalized = entry.replaceAll('\\', '/')
		const root = `/${normalized.replace(/^\/+/, '').split('/')[0]}`
		return !ALLOWED_ROOTS.has(root)
	})
	if (violations.length > 0) {
		throw new Error(`Electron package contains unexpected files:\n- ${violations.join('\n- ')}`)
	}
	return { files: entries.length }
}

export const inspectFuseWire = wire => {
	const fuseIndexes = Object.keys(wire).filter(key => /^\d+$/.test(key)).map(Number)
	if (fuseIndexes.length !== EXPECTED_FUSES.size) {
		throw new Error(`Electron binary has ${fuseIndexes.length} fuses; expected ${EXPECTED_FUSES.size}`)
	}
	for (const [fuse, expected] of EXPECTED_FUSES) {
		if (wire[fuse] !== expected) {
			throw new Error(`Electron fuse ${FuseV1Options[fuse]} has state ${wire[fuse]}; expected ${expected}`)
		}
	}
	return { fuses: fuseIndexes.length }
}

export const inspectUpdateConfig = source => {
	for (const expected of [
		'provider: github',
		'owner: maxritter',
		'repo: bahnsparer-releases',
		'updaterCacheDirName: bahnsparer-updater',
	]) {
		if (!source.includes(expected)) throw new Error(`Electron update config is missing ${expected}`)
	}
	return { updater: 'maxritter/bahnsparer-releases' }
}

export const inspectElectronPackage = async value => {
	const binary = resolve(value)
	const binaryDirectory = dirname(binary)
	const asar = basename(binaryDirectory) === 'MacOS'
		? resolve(binaryDirectory, '..', 'Resources', 'app.asar')
		: join(binaryDirectory, 'resources', 'app.asar')
	const resources = dirname(asar)
	const entries = listPackage(asar, { isPack: false })
	const files = inspectPackageEntries(entries)
	const fuses = inspectFuseWire(await getCurrentFuseWire(binary))
	const updater = inspectUpdateConfig(readFileSync(join(resources, 'app-update.yml'), 'utf8'))
	return { ...files, ...fuses, ...updater, asar }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	const [binary] = process.argv.slice(2)
	if (!binary) throw new Error('Usage: node scripts/check-electron-package.mjs <electron-binary>')
	const result = await inspectElectronPackage(binary)
	console.log(`${result.asar}: ${result.files} entries, ${result.fuses} hardened fuses, updater ${result.updater}`)
}
