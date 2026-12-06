// Build this working tree and put it on the phone that is plugged in.
//
// The whole point is that it needs no shell setup: Gradle here wants JDK 21
// exactly (17 fails with "invalid source release: 21", 25 with "Unsupported
// class file major version 69"), and a VS Code task inherits whatever JAVA_HOME
// the GUI happens to have - which on a Mac is usually none. So the JDK is
// resolved here rather than assumed.
//
// The deviceTest variant has its own application id, so it installs beside the
// Play-signed app instead of requiring an uninstall that would erase watches.
// Its versionCode still matches an existing device-test install to avoid local
// downgrade failures without ever advancing the store build number.

import { createHash } from 'node:crypto'
import { execFileSync, execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { directorySha256 } from './ios-local.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const ROOT = resolve(APP, '..')
const ANDROID = join(APP, 'android')

const PACKAGE = 'de.bahnsparer.app.dev'
const ACTIVITY = `${PACKAGE}/de.bahnsparer.app.MainActivity`
const DEVICE_APK = join(ANDROID, 'app', 'build', 'outputs', 'apk', 'deviceTest', 'app-deviceTest.apk')

const requestedDeviceFrom = (argv = process.argv) => {
	const direct = argv.find(argument => argument.startsWith('--device='))
	if (direct) {
		return direct.slice('--device='.length)
	}
	const index = argv.indexOf('--device')
	return index === -1 ? null : argv[index + 1]
}

/** Where a JDK 21 usually is, newest first. Homebrew's is the documented one. */
const JDK_CANDIDATES = [
	'/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home',
]

const findJdk21 = () => {
	for (const path of JDK_CANDIDATES) {
		if (existsSync(path)) {
			return path
		}
	}
	// A JAVA_HOME already pointing at 21 is fine; anything else is not, and
	// saying which is more useful than Gradle's error two minutes later.
	const current = process.env.JAVA_HOME
	if (current && existsSync(current)) {
		try {
			const version = execFileSync(join(current, 'bin', 'java'), ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
			if (/"21\./.test(version)) {
				return current
			}
		} catch {
			// Falls through to the error below.
		}
	}
	const machines = '/Library/Java/JavaVirtualMachines'
	const installed = existsSync(machines) ? readdirSync(machines).join(', ') : 'none'
	throw new Error(
		`No JDK 21 found. Capacitor 8 compiles at 21 and nothing else works.\n` +
		`  Install one:  brew install openjdk@21\n` +
		`  Looked in:    ${JDK_CANDIDATES.join(', ')}\n` +
		`  Installed:    ${installed}`,
	)
}

const run = (command, options = {}) => {
	console.log(`\n> ${command}`)
	execSync(command, { stdio: 'inherit', ...options })
}

const runFile = (file, args, options = {}) => {
	console.log(`\n> ${[file, ...args].join(' ')}`)
	execFileSync(file, args, { stdio: 'inherit', ...options })
}

const devices = () => {
	const out = execSync('adb devices -l', { encoding: 'utf8' })
	return out.split('\n').slice(1).map(line => line.trim().split(/\s+/))
		.filter(parts => parts.length >= 2 && parts[1] === 'device').map(parts => ({
		serial: parts[0],
		emulator: parts[0].startsWith('emulator-'),
	}))
}

const selectDevice = (attached, requestedDevice = null) => {
	if (requestedDevice) {
		const selected = attached.find(device => device.serial === requestedDevice)
		if (!selected) {
			throw new Error(`Device ${requestedDevice} is not attached. Found: ${attached.map(device => device.serial).join(', ')}`)
		}
		return selected
	}
	const physical = attached.filter(device => !device.emulator)
	if (physical.length === 1) {
		return physical[0]
	}
	if (attached.length === 1) {
		return attached[0]
	}
	throw new Error(
		`More than one device is attached. Choose one explicitly:\n${attached.map(device => `  npm run android:local -- --device ${device.serial}`).join('\n')}`,
	)
}

/** The versionCode already on the device, or 0 when the app is not installed. */
const installedVersionCode = serial => {
	try {
		const out = execFileSync('adb', ['-s', serial, 'shell', 'dumpsys', 'package', PACKAGE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
		const found = out.match(/versionCode=(\d+)/)
		return found ? Number(found[1]) : 0
	} catch {
		return 0
	}
}

/**
 * A number the device will accept.
 *
 * Android refuses a downgrade with nothing but "App nicht installiert", so a
 * fixed 1 fails the moment anything higher has ever been installed - which is
 * what a hand-built APK or a previous run leaves behind. Matching whatever is
 * there is always accepted and never climbs on its own.
 *
 * This package id belongs only to device-test builds, so it can never be a Play
 * release. Matching the installed value is sufficient and preserves its data.
 */
const localVersionCode = serial => {
	const installed = installedVersionCode(serial)
	return Math.max(1, installed)
}

const sha256 = value => createHash('sha256').update(value).digest('hex')

const installedApkSha256 = serial => {
	const output = execFileSync('adb', ['-s', serial, 'shell', 'pm', 'path', PACKAGE], { encoding: 'utf8' }).trim()
	const path = output.split('\n').find(line => line.startsWith('package:'))?.slice('package:'.length)
	if (!path) {
		throw new Error(`${PACKAGE} has no installed APK path after installation.`)
	}
	const apk = execFileSync('adb', ['-s', serial, 'exec-out', 'cat', path], { maxBuffer: 128 * 1024 * 1024 })
	return sha256(apk)
}

/** Require an exact installed artifact while tolerating bounded transient adb reads. */
export const verifyInstalledApkSha256 = ({
	expectedSha256,
	readSha256,
	attempts = 3,
	waitBeforeRetry = () => {},
}) => {
	const observed = []
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			const installedSha256 = readSha256()
			observed.push(installedSha256)
			if (installedSha256 === expectedSha256) {
				return installedSha256
			}
		} catch (error) {
			observed.push(`read error: ${error instanceof Error ? error.message : String(error)}`)
		}
		if (attempt < attempts - 1) {
			waitBeforeRetry()
		}
	}
	throw new Error(
		`Installed APK hash differs from the built APK: expected ${expectedSha256}; ` +
		`observed ${observed.join(', ')}`,
	)
}

export const installAndroidLocal = ({ requestedDevice = null } = {}) => {
	const attached = devices()
	if (attached.length === 0) {
		// Checked FIRST: a build takes a minute and finding out afterwards that
		// nothing is plugged in is the most annoying way to learn it.
		console.error(
			'No device. Plug in a phone with USB debugging on, or start the emulator:\n' +
			'  "$ANDROID_HOME/emulator/emulator" -avd bahnsparer_pixel7a &',
		)
		throw new Error('No attached Android device is available.')
	}
	const device = selectDevice(attached, requestedDevice)
	console.log(`Device: ${device.serial}${device.emulator ? ' (emulator)' : ' (physical)'}`)

	const javaHome = findJdk21()
	console.log(`JDK 21: ${javaHome}`)

	// Both vite builds, because the second one produces the Background Runner
	// bundle - skipping it ships a stale or missing runner and the price checks
	// silently stop.
	run('npm run build', { cwd: APP })
	run('npx cap sync android', { cwd: APP })
	run('node scripts/cleanup-cap-sync.mjs', { cwd: APP })
	const code = localVersionCode(device.serial)
	console.log(`versionCode: ${code} (matches the device, so Android accepts it)`)
	run(`./gradlew assembleDeviceTest -PversionCode=${code} -PversionName=0.0.0-local`, {
		cwd: ANDROID,
		env: { ...process.env, JAVA_HOME: javaHome },
	})
	runFile('adb', ['-s', device.serial, 'install', '-r', '-d', DEVICE_APK])
	const localApkSha256 = sha256(readFileSync(DEVICE_APK))
	verifyInstalledApkSha256({
		expectedSha256: localApkSha256,
		readSha256: () => installedApkSha256(device.serial),
		attempts: 10,
		waitBeforeRetry: () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000),
	})
	runFile('adb', ['-s', device.serial, 'shell', 'am', 'start', '-n', ACTIVITY])

	const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: APP, encoding: 'utf8' }).trim()
	const sourceDirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: APP, encoding: 'utf8' }).trim().length > 0
	const artifactDirectory = resolve(ROOT, 'tmp', 'device-artifacts')
	mkdirSync(artifactDirectory, { recursive: true })
	const manifestPath = resolve(artifactDirectory, `android-${device.serial.replaceAll(/[^a-zA-Z0-9.-]/g, '-')}.json`)
	const manifest = {
		kind: 'local-current-tree',
		platform: 'android',
		device: { id: device.serial, name: device.serial },
		target: PACKAGE,
		sourceRevision,
		sourceDirty,
		webDistSha256: directorySha256(resolve(APP, 'dist')),
		apkSha256: localApkSha256,
		apkPath: DEVICE_APK,
		versionCode: code,
		versionName: '0.0.0-local',
		completedAt: new Date().toISOString(),
	}
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

	console.log('\nRunning. Useful next:')
	console.log(`  npm run device:smoke -- --platform android --device ${device.serial} --target ${PACKAGE} --workflows`)
	console.log(`  adb -s ${device.serial} logcat -d | grep -iE "\\[runner\\]|JS exception"`)
	console.log(`Artifact evidence: ${manifestPath}`)
	return { ...manifest, manifestPath }
}

if (process.argv[1]?.endsWith('android-local.mjs')) {
	try {
		installAndroidLocal({ requestedDevice: requestedDeviceFrom() })
	} catch (error) {
		console.error(`\n${error.message}`)
		process.exit(1)
	}
}
