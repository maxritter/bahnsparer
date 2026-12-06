// Target discovery and preparation for e2e.mjs: Android emulators and devices
// over adb, booted iOS simulators over simctl, and the JDK Maestro needs.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEBUG_APK = join(APP, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')

export const ANDROID_HOME = process.env.ANDROID_HOME ?? join(process.env.HOME ?? '', 'Library/Android/sdk')
const ADB = join(ANDROID_HOME, 'platform-tools', 'adb')
const XCRUN = process.env.XCRUN_BIN ?? '/usr/bin/xcrun'

/** Gradle here wants JDK 21 exactly; the same list android-local.mjs uses. */
const JDK_CANDIDATES = [
	'/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home',
]

export const fail = (message) => {
	console.error(`\n\u2716 ${message}\n`)
	process.exit(1)
}

/** Every attached Android target, split into emulators and physical devices. */
export const listAndroidTargets = () => {
	if (!existsSync(ADB)) {
		fail(`adb not found at ${ADB}. Set ANDROID_HOME.`)
	}
	const out = execFileSync(ADB, ['devices'], { encoding: 'utf8' })
	return out.split('\n').slice(1)
		.map(line => line.trim().split(/\s+/))
		.filter(parts => parts.length >= 2 && parts[1] === 'device')
		.map(parts => ({ id: parts[0], name: parts[0], emulator: parts[0].startsWith('emulator-') }))
}

/** Booted simulators only: installation and Maestro both need a live target. */
export const listIosTargets = () => {
	if (!existsSync(XCRUN)) {
		fail(`xcrun not found at ${XCRUN}. Install/select Xcode.`)
	}
	const out = execFileSync(XCRUN, ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' })
	const parsed = JSON.parse(out)
	return Object.values(parsed.devices ?? {}).flat()
		.filter(device => device.state === 'Booted' && device.isAvailable !== false)
		.map(device => ({ id: device.udid, name: device.name, emulator: true }))
}

/** What to do when no target of the requested kind is ready. */
const NO_TARGET_MESSAGES = {
	ios: 'No booted iOS simulator. Boot one in Simulator.app and run again.',
	emulator: 'No emulator attached. Start one: $ANDROID_HOME/emulator/emulator -avd bahnsparer_pixel7a',
	device: 'No physical device attached. Plug the phone in and confirm the USB-debugging prompt.',
}

const describeTargets = targets => targets.map(target => `${target.name} (${target.id})`).join(', ')

export const chooseTarget = (targets, args) => {
	const isAndroid = args.platform === 'android'
	const wantEmulator = args.target === 'emulator'
	const wanted = isAndroid ? targets.filter(target => target.emulator === wantEmulator) : targets
	if (wanted.length === 0) {
		fail(NO_TARGET_MESSAGES[isAndroid ? args.target : 'ios'])
	}

	if (args.device) {
		const matches = wanted.filter(target => target.id === args.device || target.name === args.device)
		if (matches.length === 0) {
			fail(`--device ${args.device} is not among: ${describeTargets(wanted)}`)
		}
		if (matches.length > 1) {
			fail(`--device ${args.device} is ambiguous. Use one UDID: ${matches.map(target => target.id).join(', ')}`)
		}
		return matches[0]
	}
	if (wanted.length > 1) {
		fail(`More than one ${args.target} is ready (${describeTargets(wanted)}). Name one with --device.`)
	}
	return wanted[0]
}

const adb = (serial, ...rest) => execFileSync(ADB, ['-s', serial, ...rest], { encoding: 'utf8' })
const simctl = (...rest) => execFileSync(XCRUN, ['simctl', ...rest], { encoding: 'utf8' })

/** Return a JDK 21, or null. */
export const findJdk21 = () => {
	const current = process.env.JAVA_HOME
	if (current && existsSync(join(current, 'bin', 'java'))) {
		const probe = spawnSync(join(current, 'bin', 'java'), ['-version'], { encoding: 'utf8' })
		if (/version "21[."]/.test(`${probe.stderr ?? ''}${probe.stdout ?? ''}`)) {
			return current
		}
	}
	for (const path of JDK_CANDIDATES) {
		if (existsSync(path)) {
			return path
		}
	}
	return null
}

export const prepareAndroidTarget = (chosen, args) => {
	try {
		if (chosen.emulator) {
			adb(chosen.id, 'shell', 'locksettings', 'set-disabled', 'true')
			adb(chosen.id, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', '1800000')
		}
		adb(chosen.id, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
		adb(chosen.id, 'shell', 'wm', 'dismiss-keyguard')
	} catch (error) {
		console.warn(`! Could not clear the keyguard: ${error.message.split('\n')[0]}`)
	}

	if (!chosen.emulator) {
		const screen = adb(chosen.id, 'shell', 'dumpsys', 'window')
		if (/mDreamingLockscreen=true/.test(screen)) {
			fail(`${chosen.id} is showing its lock screen. Unlock the phone and run again - assertions would otherwise target the lock screen.`)
		}
	}

	if (chosen.emulator) {
		const apk = args.appFile ?? DEBUG_APK
		if (!existsSync(apk)) {
			fail(`APK not found at ${apk}. Build it first or pass --app-file /exact/path/app.apk.`)
		}
		console.log(`App    : ${apk}`)
		adb(chosen.id, 'install', '-r', '-d', apk)
	}

	const installed = adb(chosen.id, 'shell', 'pm', 'list', 'packages', args.appId).trim()
	if (!installed.split('\n').includes(`package:${args.appId}`)) {
		fail(`${args.appId} is not installed on ${chosen.id}. Install it explicitly before testing a physical device.`)
	}
}

export const prepareIosTarget = (chosen, args) => {
	if (args.appFile) {
		if (!existsSync(args.appFile)) {
			fail(`iOS .app not found at ${args.appFile}.`)
		}
		console.log(`App    : ${args.appFile}`)
		simctl('install', chosen.id, args.appFile)
	}
	try {
		simctl('get_app_container', chosen.id, args.appId, 'app')
	} catch {
		fail(`${args.appId} is not installed on ${chosen.name} (${chosen.id}). Pass --app-file /exact/path/Bahnsparer.app.`)
	}
}
