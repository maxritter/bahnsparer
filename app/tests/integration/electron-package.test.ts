import { FuseState, FuseV1Options } from '@electron/fuses'
import { describe, expect, it } from 'vitest'
import { inspectFuseWire, inspectPackageEntries, inspectUpdateConfig } from '../../scripts/check-electron-package.mjs'

describe('packaged Electron protection', () => {
	it('accepts only compiled application roots', () => {
		expect(inspectPackageEntries([
			'/assets',
			'/assets/icon.png',
			'/desktop-dist/main.cjs',
			'/dist/assets/app.js',
			'/dist/index.html',
			'/package.json',
		])).toEqual({ files: 6 })
	})

	it('normalizes Windows ASAR entry separators before checking roots', () => {
		expect(inspectPackageEntries([
			'\\assets',
			'\\assets\\icon.png',
			'\\desktop-dist\\main.cjs',
			'\\dist\\index.html',
			'\\package.json',
		])).toEqual({ files: 5 })
	})

	it('rejects dependencies and source trees from the archive', () => {
		expect(() => inspectPackageEntries([
			'/dist/index.html',
			'/node_modules/@capacitor/android/build.gradle',
			'/src/App.tsx',
		])).toThrow(/node_modules/)
	})

	it('requires every Electron 43 fuse to have the hardened state', () => {
		const wire = {
			version: '1',
			[FuseV1Options.RunAsNode]: FuseState.DISABLE,
			[FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
			[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
			[FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
			[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
			[FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
			[FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: FuseState.DISABLE,
			[FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.DISABLE,
			[FuseV1Options.WasmTrapHandlers]: FuseState.ENABLE,
		}

		expect(inspectFuseWire(wire)).toEqual({ fuses: 9 })
		wire[FuseV1Options.EnableNodeCliInspectArguments] = FuseState.ENABLE
		expect(() => inspectFuseWire(wire)).toThrow(/EnableNodeCliInspectArguments/)
	})

	it('pins the public update repository without embedding a token', () => {
		expect(inspectUpdateConfig([
			'provider: github',
			'owner: maxritter',
			'repo: bahnsparer-releases',
			'updaterCacheDirName: bahnsparer-updater',
		].join('\n'))).toEqual({ updater: 'maxritter/bahnsparer-releases' })
	})

	it('rejects a package pointed at another update repository', () => {
		expect(() => inspectUpdateConfig([
			'provider: github',
			'owner: maxritter',
			'repo: another-repository',
			'updaterCacheDirName: bahnsparer-updater',
		].join('\n'))).toThrow(/repo: bahnsparer-releases/)
	})
})
