// Build the current working tree with the existing Bahnsparer development
// signing setup, install it on one attached physical iOS device, and prove
// that the installed version is the bundle that was just built.

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(APP, '..')
const IOS = resolve(APP, 'ios', 'App')
const BUNDLE_ID = 'de.bahnsparer.app'
const DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer'

const run = (file, args, options = {}) => execFileSync(file, args, {
	cwd: options.cwd || APP,
	encoding: 'utf8',
	stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
	env: {
		...process.env,
		DEVELOPER_DIR: process.env.DEVELOPER_DIR || DEVELOPER_DIR,
	},
	timeout: options.timeout || 300_000,
})

const valueAfter = (name, argv = process.argv) => {
	const direct = argv.find(argument => argument.startsWith(`${name}=`))
	if (direct) {
		return direct.slice(name.length + 1)
	}
	const index = argv.indexOf(name)
	return index === -1 ? null : argv[index + 1]
}

export const iosAppBuildArgs = ({ deviceId, derivedDataPath }) => [
	'-quiet',
	'-workspace', 'App.xcworkspace',
	'-scheme', 'App',
	'-configuration', 'Debug',
	'-destination', `id=${deviceId}`,
	'-derivedDataPath', derivedDataPath,
	'build',
]

export const selectPhysicalIosDevice = (devices, requestedDevice = null) => {
	const physical = devices.filter(device => device.platform === 'ios' && device.kind === 'device' && device.booted)
	if (requestedDevice) {
		const selected = physical.find(device => device.id === requestedDevice || device.name === requestedDevice)
		if (selected) {
			return selected
		}
		throw new Error(`No booted physical iOS device matches ${requestedDevice}. Found: ${physical.map(device => `${device.name} (${device.id})`).join(', ') || 'none'}`)
	}
	if (physical.length === 1) {
		return physical[0]
	}
	throw new Error(`Expected exactly one booted physical iOS device. Found: ${physical.map(device => `${device.name} (${device.id})`).join(', ') || 'none'}`)
}

const plistValue = (appPath, key) => run('plutil', ['-extract', key, 'raw', '-o', '-', resolve(appPath, 'Info.plist')], { capture: true }).trim()

const filesBelow = directory => {
	const files = []
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = resolve(directory, entry.name)
		if (entry.isDirectory()) {
			files.push(...filesBelow(path))
		} else if (entry.isFile()) {
			files.push(path)
		}
	}
	return files.sort()
}

export const directorySha256 = directory => {
	const hash = createHash('sha256')
	for (const file of filesBelow(directory)) {
		hash.update(relative(directory, file))
		hash.update('\0')
		hash.update(readFileSync(file))
		hash.update('\0')
	}
	return hash.digest('hex')
}

export const installedAppEvidence = (payload, expected) => {
	const apps = payload.result?.apps || []
	const installed = apps.find(app => app.bundleIdentifier === expected.bundleId)
	if (!installed) {
		throw new Error(`${expected.bundleId} was not found on the device after installation.`)
	}
	if (installed.version !== expected.version || installed.bundleVersion !== expected.build) {
		throw new Error(
			`Installed app does not match the built bundle: built ${expected.version} (${expected.build}), ` +
			`installed ${installed.version} (${installed.bundleVersion}).`,
		)
	}
	return {
		bundleId: installed.bundleIdentifier,
		version: installed.version,
		build: installed.bundleVersion,
		url: installed.url,
	}
}

const discoverDevices = () => {
	const payload = JSON.parse(run('agent-device', ['devices', '--json'], { capture: true, timeout: 45_000 }))
	return payload.data?.devices || payload.devices || payload
}

export const installIosLocal = ({
	device: suppliedDevice,
	requestedDevice = null,
	derivedDataPath = resolve(ROOT, 'tmp', 'ios-local-app'),
	sync = true,
} = {}) => {
	const device = suppliedDevice || selectPhysicalIosDevice(discoverDevices(), requestedDevice)
	const artifactDirectory = resolve(ROOT, 'tmp', 'device-artifacts')
	mkdirSync(artifactDirectory, { recursive: true })

	if (sync) {
		run('npm', ['run', 'sync:ios'], { timeout: 300_000 })
	}
	run('xcodebuild', iosAppBuildArgs({ deviceId: device.id, derivedDataPath }), {
		cwd: IOS,
		timeout: 300_000,
	})

	const appPath = resolve(derivedDataPath, 'Build', 'Products', 'Debug-iphoneos', 'App.app')
	if (!existsSync(appPath) || !statSync(appPath).isDirectory()) {
		throw new Error(`xcodebuild succeeded but no app bundle exists at ${appPath}`)
	}

	const built = {
		bundleId: plistValue(appPath, 'CFBundleIdentifier'),
		version: plistValue(appPath, 'CFBundleShortVersionString'),
		build: plistValue(appPath, 'CFBundleVersion'),
	}
	if (built.bundleId !== BUNDLE_ID) {
		throw new Error(`Expected ${BUNDLE_ID}, built ${built.bundleId}.`)
	}

	run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device.id, appPath], { timeout: 120_000 })
	const safeDevice = device.id.replaceAll(/[^a-zA-Z0-9.-]/g, '-')
	const installedJson = resolve(artifactDirectory, `ios-${safeDevice}-installed.json`)
	run('xcrun', [
		'devicectl', 'device', 'info', 'apps',
		'--device', device.id,
		'--bundle-id', built.bundleId,
		'--json-output', installedJson,
	], { timeout: 60_000 })
	const installed = installedAppEvidence(JSON.parse(readFileSync(installedJson, 'utf8')), built)

	const sourceRevision = run('git', ['rev-parse', 'HEAD'], { capture: true }).trim()
	const sourceDirty = run('git', ['status', '--porcelain', '--untracked-files=normal'], { capture: true }).trim().length > 0
	const manifestPath = resolve(artifactDirectory, `ios-${safeDevice}.json`)
	const manifest = {
		kind: 'local-current-tree',
		platform: 'ios',
		device: { id: device.id, name: device.name },
		sourceRevision,
		sourceDirty,
		webDistSha256: directorySha256(resolve(APP, 'dist')),
		appBundleSha256: directorySha256(appPath),
		appPath,
		built,
		installed,
		completedAt: new Date().toISOString(),
	}
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
	return { ...manifest, manifestPath }
}

if (process.argv[1]?.endsWith('ios-local.mjs')) {
	try {
		const manifest = installIosLocal({
			requestedDevice: valueAfter('--device'),
			sync: !process.argv.includes('--skip-sync'),
		})
		console.log(`Installed current local app: ${manifest.built.version} (${manifest.built.build})`)
		console.log(`Artifact evidence: ${manifest.manifestPath}`)
	} catch (error) {
		console.error(`\n${error.message}`)
		process.exit(1)
	}
}
