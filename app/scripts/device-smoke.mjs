// Exercise the four primary app surfaces on one attached physical device.
// This deliberately avoids searches, accounts and notification prompts: the
// smoke test proves navigation and rendering without touching DB APIs or user
// data. Artifacts go to the repository's ignored tmp/ directory.

import { execFileSync } from 'node:child_process'
import {
	copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
	bottomTabRef, isRetryableAndroidSnapshotFailure, latestRunnerScreenshot, topFlowStepRef,
	uniqueNodeRef, versionAtLeast,
} from './device-smoke-helpers.mjs'
import { installAndroidLocal } from './android-local.mjs'
import { buildIosAgentRunner } from './ios-agent-runner.mjs'
import { installIosLocal } from './ios-local.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(APP, '..')

const valueAfter = name => {
	const direct = process.argv.find(argument => argument.startsWith(`${name}=`))
	if (direct) return direct.slice(name.length + 1)
	const index = process.argv.indexOf(name)
	return index === -1 ? null : process.argv[index + 1]
}

const platform = valueAfter('--platform')
const requestedDevice = valueAfter('--device')
const requestedOut = valueAfter('--out')
const requestedXctestrun = valueAfter('--ios-xctestrun-file')
const target = valueAfter('--target') || 'de.bahnsparer.app'
const workflows = process.argv.includes('--workflows')
const buildIosRunner = process.argv.includes('--ios-runner')
const installCurrentIos = process.argv.includes('--ios-local')
const installCurrentAndroid = process.argv.includes('--android-local')
// The interactive iPad wrapper and the physical iOS smoke must share one
// daemon/state directory. Separate daemons cannot reuse the runner lease that
// agent-device intentionally keeps warm after close and would report the iPad
// as owned by a different live session until the idle timeout elapsed.
const session = platform === 'ios' ? 'bahnsparer-ipad' : `bahnsparer-${platform || 'unknown'}-smoke`
const agentDeviceStateDirectory = process.env.AGENT_DEVICE_STATE_DIR || (platform === 'ios'
	? resolve(homedir(), 'Library', 'Caches', 'Bahnsparer', 'agent-device-state')
	: resolve(ROOT, 'tmp', 'agent-device-state'))

if (!['android', 'ios'].includes(platform)) {
	console.error('Usage: npm run device:smoke -- --platform android|ios [--device <name-or-id>] [--target <bundle-id>] [--out <directory>] [--workflows] [--android-local|--ios-local] [--ios-runner|--ios-xctestrun-file <path>]')
	process.exit(2)
}

if (platform !== 'ios' && (buildIosRunner || requestedXctestrun)) {
	console.error('--ios-runner and --ios-xctestrun-file only apply to iOS.')
	process.exit(2)
}

if (platform !== 'ios' && installCurrentIos) {
	console.error('--ios-local only applies to iOS.')
	process.exit(2)
}

if (platform !== 'android' && installCurrentAndroid) {
	console.error('--android-local only applies to Android.')
	process.exit(2)
}

if (installCurrentAndroid && target !== 'de.bahnsparer.app.dev') {
	console.error('--android-local builds de.bahnsparer.app.dev; pass that package as --target.')
	process.exit(2)
}

if (installCurrentIos && target !== 'de.bahnsparer.app') {
	console.error('--ios-local builds de.bahnsparer.app and cannot be combined with another --target.')
	process.exit(2)
}

if (buildIosRunner && requestedXctestrun) {
	console.error('Use --ios-runner or --ios-xctestrun-file, not both.')
	process.exit(2)
}

if (platform === 'ios') {
	const agentDeviceVersion = execFileSync('agent-device', ['--version'], { encoding: 'utf8' }).trim()
	if (!versionAtLeast(agentDeviceVersion, '0.20.10')) {
		console.error(`agent-device ${agentDeviceVersion} cannot reliably export physical iOS screenshots. Install 0.20.10 or newer.`)
		process.exit(1)
	}
}

if (workflows && !target.endsWith('.dev')) {
	console.error('--workflows is limited to a side-by-side .dev install so personal app state is never used as a test fixture.')
	process.exit(2)
}

let iosRunnerArgs = []

const run = (args, options = {}) => {
	const { quiet = false, ...execOptions } = options
	const output = execFileSync('agent-device', [...args, ...iosRunnerArgs], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 45_000,
		env: {
			...process.env,
			AGENT_DEVICE_SESSION: session,
			AGENT_DEVICE_STATE_DIR: agentDeviceStateDirectory,
			...(platform === 'ios' ? {
				AGENT_DEVICE_IOS_BUNDLE_ID: process.env.AGENT_DEVICE_IOS_BUNDLE_ID || 'de.bahnsparer.agentdevice.runner',
			} : {}),
		},
		...execOptions,
	})
	if (!quiet && output.trim()) console.log(output.trim())
	return output
}

const close = () => {
	try {
		run(['close'], { timeout: 10_000 })
	} catch {
		// There may be no active session. Opening below is the real precondition.
	}
}

const discovery = JSON.parse(run(['devices', '--json'], { quiet: true }))
const available = discovery.data?.devices ?? discovery.devices ?? discovery
const physical = available.filter(device => device.platform === platform && device.kind === 'device' && device.booted)
const device = requestedDevice
	? physical.find(candidate => candidate.id === requestedDevice || candidate.name === requestedDevice)
	: physical.length === 1 ? physical[0] : null

if (!device) {
	const names = physical.map(candidate => `${candidate.name} (${candidate.id})`).join('\n  ')
	const reason = requestedDevice ? `No booted physical ${platform} device matches ${requestedDevice}.` : `Expected exactly one booted physical ${platform} device.`
	console.error(`${reason}\nAvailable:\n  ${names || 'none'}`)
	process.exit(1)
}

let artifact = null
if (platform === 'android' && installCurrentAndroid) {
	artifact = installAndroidLocal({ requestedDevice: device.id })
} else if (platform === 'ios' && installCurrentIos) {
	artifact = installIosLocal({ device })
} else if (platform === 'ios') {
	console.warn('Evidence note: this smoke test opens the app already installed on the iOS device. It does not prove the current working tree. Use --ios-local for current-tree proof.')
} else {
	console.warn('Evidence note: this smoke test opens the app already installed on Android. Use --android-local to build, hash-verify, install, and prove the current working tree in one run.')
}

if (platform === 'ios') {
	const xctestrun = buildIosRunner ? buildIosAgentRunner() : requestedXctestrun ? resolve(requestedXctestrun) : null
	if (xctestrun && !existsSync(xctestrun)) {
		console.error(`iOS XCTest runner not found: ${xctestrun}`)
		process.exit(1)
	}
	if (xctestrun) iosRunnerArgs = ['--ios-xctestrun-file', xctestrun]
}

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z')
const out = resolve(requestedOut || resolve(ROOT, 'tmp', 'device-smoke', `${platform}-${stamp}`))
mkdirSync(out, { recursive: true })

const screenshot = name => {
	const destination = resolve(out, `${name}.png`)
	const startedAt = Date.now()
	try {
		run(['screenshot', destination])
		return
	} catch (error) {
		const detail = `${error.stderr || ''}\n${error.message}`
		if (platform !== 'ios' || !/ContainerLookupErrorDomain/.test(detail)) throw error
	}

	// agent-device 0.20.10 writes the physical-device PNG correctly, but Xcode
	// 26 can reject its absolute app-container copy path. Copy the runner's tmp
	// directory through the same documented CoreDevice domain and take only the
	// PNG created inside this capture window. No target-app or personal data is read.
	const temporary = mkdtempSync(join(tmpdir(), 'bahnsparer-ios-runner-screenshot-'))
	const copiedTmp = join(temporary, 'tmp')
	const runnerContainer = process.env.AGENT_DEVICE_IOS_RUNNER_CONTAINER_BUNDLE_ID ||
		`${process.env.AGENT_DEVICE_IOS_BUNDLE_ID || 'de.bahnsparer.agentdevice.runner'}.uitests.xctrunner`
	try {
		execFileSync('xcrun', [
			'devicectl', 'device', 'copy', 'from', '--device', device.id,
			'--source', 'tmp', '--destination', copiedTmp,
			'--domain-type', 'appDataContainer', '--domain-identifier', runnerContainer,
		], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 })
		const file = latestRunnerScreenshot(readdirSync(copiedTmp), startedAt - 2_000, Date.now() + 2_000)
		if (!file) throw new Error('The iOS runner did not expose a screenshot from this capture window.')
		copyFileSync(join(copiedTmp, file), destination)
		console.log(`${destination} (CoreDevice runner-container fallback)`)
	} finally {
		rmSync(temporary, { recursive: true, force: true })
	}
}
const interactiveSnapshot = () => {
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			return JSON.parse(run(['snapshot', '-i', '--json'], { quiet: true }))
		} catch (error) {
			const detail = `${error.stdout || ''}\n${error.stderr || ''}\n${error.message}`
			if (platform !== 'android' || attempt === 3 || !isRetryableAndroidSnapshotFailure(detail)) throw error
			// The helper owns Android's single UiAutomation slot only briefly. Its
			// own error explicitly asks for a retry after retirement completes.
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000)
		}
	}
	throw new Error('Android snapshot retries ended without a result.')
}
const screens = []
const capture = name => {
	run(['wait', 'stable', '1000', '10000'])
	screenshot(name)
	screens.push(`${name}.png`)
}
const pressTab = (label, expected, captureName = label.toLowerCase()) => {
	// Settle BEFORE snapshotting. Refs are positions in the tree that snapshot
	// returned, and the first seconds after launch still add nodes - the watch
	// count turns "Preise" into "Preise, 1" once the stored alerts load. A ref
	// taken mid-render then addresses a different tab by the time it is clicked,
	// which is how a tap meant for Preise landed on Profil.
	run(['wait', 'stable', '500', '10000'])
	const snapshot = interactiveSnapshot()
	run(['click', bottomTabRef(snapshot.data?.nodes || [], label), '--settle'])
	run(['wait', 'text', expected])
	capture(captureName)
}
const pressFreshLabel = label => {
	// Same race as pressTab: a sheet animating in keeps adding nodes.
	run(['wait', 'stable', '500', '10000'])
	const snapshot = interactiveSnapshot()
	run(['press', uniqueNodeRef(snapshot.data?.nodes || [], label), '--settle'])
}
const openSearchForm = captureName => {
	run(['wait', 'stable', '500', '10000'])
	let snapshot = interactiveSnapshot()
	let nodes = snapshot.data?.nodes || []
	const formVisible = () => nodes.some(node => node.label === 'Fester Tag') &&
		nodes.some(node => node.label === 'Zeitraum')
	if (!formVisible()) {
		let topSearchRef = null
		try {
			topSearchRef = topFlowStepRef(nodes, 'Suche')
		} catch {
			// A different primary tab has no top search-flow rail yet.
		}
		if (topSearchRef) {
			run(['click', topSearchRef, '--settle'])
		} else {
			run(['click', bottomTabRef(nodes, 'Suche'), '--settle'])
			run(['wait', 'stable', '500', '10000'])
			snapshot = interactiveSnapshot()
			nodes = snapshot.data?.nodes || []
			if (!formVisible()) run(['click', topFlowStepRef(nodes, 'Suche'), '--settle'])
		}
	}
	run(['wait', 'text', 'Fester Tag'])
	run(['wait', 'text', 'Zeitraum'])
	if (captureName) capture(captureName)
}

if (platform === 'android') {
	execFileSync('adb', ['-s', device.id, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
	execFileSync('adb', ['-s', device.id, 'shell', 'wm', 'dismiss-keyguard'])
	const windowState = execFileSync('adb', ['-s', device.id, 'shell', 'dumpsys', 'window'], { encoding: 'utf8' })
	if (/mDreamingLockscreen=true/.test(windowState)) {
		console.error(`${device.name} is locked. Unlock it before the smoke test; otherwise the accessibility tree belongs to the keyguard.`)
		process.exit(1)
	}
}

close()
try {
	console.log(`Physical device: ${device.name} (${device.id})`)
	const deviceSelector = platform === 'android' ? ['--serial', device.id] : ['--udid', device.id]
	if (platform === 'ios' && iosRunnerArgs.length > 0) {
		run([
			'prepare', 'ios-runner', '--platform', 'ios',
			...deviceSelector, '--timeout', '180000',
		], { timeout: 210_000 })
	}
	run(
		['open', target, '--platform', platform, ...deviceSelector, '--foreground', '--relaunch'],
		{ timeout: platform === 'ios' ? 120_000 : 45_000 },
	)
	run(['wait', 'stable', '500', '10000'])
	if (target.endsWith('.dev')) {
		try {
			run(['press', 'label="Überspringen"', '--settle'])
		} catch {
			// A previously exercised device-test install has already completed it.
		}
	}
	openSearchForm('suche')
	pressTab('Preise', 'Preisalarme')
	pressTab('Fahrten', 'Fahrt hinzufügen')
	pressTab('Profil', 'Darstellung')
	openSearchForm('suche-zurueck')

	if (workflows) {
		pressTab('Preise', 'Preisalarme')
		run(['press', 'label="Preisalarm hinzufügen"', '--settle'])
		run(['wait', 'text', 'Reisetage'])
		capture('preise-dialog')
		pressFreshLabel('Schließen')
		run(['wait', 'text', 'Preisalarme'])

		pressTab('Fahrten', 'Fahrt hinzufügen')
		run(['press', 'label="Fahrt hinzufügen"', '--settle'])
		run(['wait', 'text', 'Buchungs-Link einfügen'])
		capture('fahrten-dialog')
		pressFreshLabel('Schließen')
		run(['wait', 'text', 'Fahrt hinzufügen'])

		openSearchForm()
		// The mode switch is one segmented control now, and each side is proved by
		// the action it produces: a fixed day lands straight on the connections,
		// a range asks for its days first.
		run(['press', 'label="Fester Tag"', '--settle'])
		run(['wait', 'text', 'Verbindungen am Reisetag zeigen'])
		run(['press', 'label="Zeitraum"', '--settle'])
		run(['wait', 'text', 'Preise für'])
		pressTab('Preise', 'Preisalarme')
		pressTab('Fahrten', 'Fahrt hinzufügen')
		openSearchForm()
		run(['scroll', 'down', '--settle'])
		run(['find', 'label', 'Preise für', 'click'])
		run(['wait', 'text', 'Bitte Start- und Zielbahnhof aus der Liste auswählen.'])
		capture('suche-validierung')
	}

	writeFileSync(resolve(out, 'result.json'), `${JSON.stringify({
		platform,
		device: { id: device.id, name: device.name },
		target,
		workflows,
		xctestrun: iosRunnerArgs.at(-1) || null,
		artifact: artifact ? {
			kind: artifact.kind,
			manifestPath: artifact.manifestPath,
			sourceRevision: artifact.sourceRevision,
			sourceDirty: artifact.sourceDirty,
			webDistSha256: artifact.webDistSha256,
			appBundleSha256: artifact.appBundleSha256,
			apkSha256: artifact.apkSha256,
			versionCode: artifact.versionCode,
			versionName: artifact.versionName,
			built: artifact.built,
			installed: artifact.installed,
		} : {
			kind: 'installed-app-only',
			currentTreeProven: false,
		},
		screens,
		completedAt: new Date().toISOString(),
	}, null, 2)}\n`)
	console.log(`Smoke test passed. Screenshots: ${out}`)
} catch (error) {
	const detail = `${error.stderr || ''}\n${error.message}`
	if (/DEVICE_IN_USE|already in use/i.test(detail)) {
		console.error(
			'Another named agent-device session currently owns this physical device. ' +
			'Close only that session, then rerun this smoke test; this script will not interrupt another test.',
		)
	}
	if (platform === 'ios' && /No Accounts|provision|profile|team/i.test(detail)) {
		console.error(
			'Physical iOS launch reached the device, but the agent-device XCTest runner is not signed. ' +
			'Run again with --ios-runner to build the dedicated manually signed runner profile.',
		)
		process.exitCode = 1
	} else {
		throw error
	}
} finally {
	close()
}
