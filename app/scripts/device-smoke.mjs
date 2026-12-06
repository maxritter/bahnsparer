// Exercise the four primary app surfaces on one attached physical device.
// This deliberately avoids searches, accounts and notification prompts: the
// smoke test proves navigation and rendering without touching DB APIs or user
// data. Artifacts go to the repository's ignored tmp/ directory.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bottomTabRef, versionAtLeast } from './device-smoke-helpers.mjs'
import { readSmokeOptions, smokeOptionsError, workflowsTargetError } from './device-smoke-options.mjs'
import { createAgentDevice, createSmokeActions } from './device-smoke-session.mjs'
import { installAndroidLocal } from './android-local.mjs'
import { buildIosAgentRunner } from './ios-agent-runner.mjs'
import { installIosLocal } from './ios-local.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(APP, '..')
// Found through PATH, like every other Android tool these scripts call.
const ADB = 'adb'

const options = readSmokeOptions(process.argv)
const {
	platform, requestedDevice, requestedOut, requestedXctestrun, target, workflows,
	buildIosRunner, installCurrentIos, installCurrentAndroid,
} = options
const isIos = platform === 'ios'
const isAndroid = platform === 'android'
// The interactive iPad wrapper and the physical iOS smoke must share one
// daemon/state directory. Separate daemons cannot reuse the runner lease that
// agent-device intentionally keeps warm after close and would report the iPad
// as owned by a different live session until the idle timeout elapsed.
const session = isIos ? 'bahnsparer-ipad' : `bahnsparer-${platform || 'unknown'}-smoke`
const defaultStateDirectory = isIos
	? resolve(homedir(), 'Library', 'Caches', 'Bahnsparer', 'agent-device-state')
	: resolve(ROOT, 'tmp', 'agent-device-state')
const agentDeviceStateDirectory = process.env.AGENT_DEVICE_STATE_DIR || defaultStateDirectory

const optionsError = smokeOptionsError(options)
if (optionsError) {
	console.error(optionsError)
	process.exit(2)
}

if (isIos) {
	const agentDeviceVersion = execFileSync('agent-device', ['--version'], { encoding: 'utf8' }).trim()
	if (!versionAtLeast(agentDeviceVersion, '0.20.10')) {
		console.error(`agent-device ${agentDeviceVersion} cannot reliably export physical iOS screenshots. Install 0.20.10 or newer.`)
		process.exit(1)
	}
}

const workflowsError = workflowsTargetError(options)
if (workflowsError) {
	console.error(workflowsError)
	process.exit(2)
}

const PRICES_HEADING = 'Preisalarme'
const ADD_JOURNEY = 'Fahrt hinzufügen'
const agent = createAgentDevice({ session, stateDirectory: agentDeviceStateDirectory, isIos })
const { run, close } = agent

const selectDevice = physical => {
	if (requestedDevice) {
		return physical.find(candidate => candidate.id === requestedDevice || candidate.name === requestedDevice)
	}
	return physical.length === 1 ? physical[0] : null
}

const discovery = JSON.parse(run(['devices', '--json'], { quiet: true }))
const available = discovery.data?.devices ?? discovery.devices ?? discovery
const physical = available.filter(device => device.platform === platform && device.kind === 'device' && device.booted)
const device = selectDevice(physical)

if (!device) {
	const names = physical.map(candidate => `${candidate.name} (${candidate.id})`).join('\n  ')
	const reason = requestedDevice ? `No booted physical ${platform} device matches ${requestedDevice}.` : `Expected exactly one booted physical ${platform} device.`
	console.error(`${reason}\nAvailable:\n  ${names || 'none'}`)
	process.exit(1)
}

const installArtifact = () => {
	if (isAndroid && installCurrentAndroid) {
		return installAndroidLocal({ requestedDevice: device.id })
	}
	if (isIos && installCurrentIos) {
		return installIosLocal({ device })
	}
	if (isIos) {
		console.warn('Evidence note: this smoke test opens the app already installed on the iOS device. It does not prove the current working tree. Use --ios-local for current-tree proof.')
	} else {
		console.warn('Evidence note: this smoke test opens the app already installed on Android. Use --android-local to build, hash-verify, install, and prove the current working tree in one run.')
	}
	return null
}

const artifact = installArtifact()

const iosXctestrun = () => {
	if (buildIosRunner) {
		return buildIosAgentRunner()
	}
	return requestedXctestrun ? resolve(requestedXctestrun) : null
}

if (isIos) {
	const xctestrun = iosXctestrun()
	if (xctestrun && !existsSync(xctestrun)) {
		console.error(`iOS XCTest runner not found: ${xctestrun}`)
		process.exit(1)
	}
	if (xctestrun) {
		agent.setRunnerArgs(['--ios-xctestrun-file', xctestrun])
	}
}

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z')
const out = resolve(requestedOut || resolve(ROOT, 'tmp', 'device-smoke', `${platform}-${stamp}`))
mkdirSync(out, { recursive: true })

const { screenshot, settledNodes, pressFreshLabel, showSearchForm } = createSmokeActions({
	agent, isIos, isAndroid, out, deviceId: device.id,
})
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
	const nodes = settledNodes()
	run(['click', bottomTabRef(nodes, label), '--settle'])
	run(['wait', 'text', expected])
	capture(captureName)
}
const openSearchForm = captureName => {
	showSearchForm()
	if (captureName) {
		capture(captureName)
	}
}

const wakeAndroidDevice = () => {
	execFileSync(ADB, ['-s', device.id, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
	execFileSync(ADB, ['-s', device.id, 'shell', 'wm', 'dismiss-keyguard'])
	const windowState = execFileSync(ADB, ['-s', device.id, 'shell', 'dumpsys', 'window'], { encoding: 'utf8' })
	if (/mDreamingLockscreen=true/.test(windowState)) {
		console.error(`${device.name} is locked. Unlock it before the smoke test; otherwise the accessibility tree belongs to the keyguard.`)
		process.exit(1)
	}
}

const skipOnboarding = () => {
	if (!target.endsWith('.dev')) {
		return
	}
	try {
		run(['press', 'label="Überspringen"', '--settle'])
	} catch {
		// A previously exercised device-test install has already completed it.
	}
}

const runWorkflows = () => {
	pressTab('Preise', PRICES_HEADING)
	run(['press', 'label="Preisalarm hinzufügen"', '--settle'])
	run(['wait', 'text', 'Reisetage'])
	capture('preise-dialog')
	pressFreshLabel('Schließen')
	run(['wait', 'text', PRICES_HEADING])

	pressTab('Fahrten', ADD_JOURNEY)
	run(['press', `label="${ADD_JOURNEY}"`, '--settle'])
	run(['wait', 'text', 'Buchungs-Link einfügen'])
	capture('fahrten-dialog')
	pressFreshLabel('Schließen')
	run(['wait', 'text', ADD_JOURNEY])

	openSearchForm()
	// The mode switch is one segmented control now, and each side is proved by
	// the action it produces: a fixed day lands straight on the connections,
	// a range asks for its days first.
	run(['press', 'label="Fester Tag"', '--settle'])
	run(['wait', 'text', 'Verbindungen am Reisetag zeigen'])
	run(['press', 'label="Zeitraum"', '--settle'])
	run(['wait', 'text', 'Preise für'])
	pressTab('Preise', PRICES_HEADING)
	pressTab('Fahrten', ADD_JOURNEY)
	openSearchForm()
	run(['scroll', 'down', '--settle'])
	run(['find', 'label', 'Preise für', 'click'])
	run(['wait', 'text', 'Bitte Start- und Zielbahnhof aus der Liste auswählen.'])
	capture('suche-validierung')
}

const artifactSummary = () => {
	if (!artifact) {
		return {
			kind: 'installed-app-only',
			currentTreeProven: false,
		}
	}
	return {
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
	}
}

const writeResult = () => {
	writeFileSync(resolve(out, 'result.json'), `${JSON.stringify({
		platform,
		device: { id: device.id, name: device.name },
		target,
		workflows,
		xctestrun: agent.runnerArgs().at(-1) || null,
		artifact: artifactSummary(),
		screens,
		completedAt: new Date().toISOString(),
	}, null, 2)}\n`)
}

/** Explains a known failure; returns true when it is reported rather than rethrown. */
const reportFailure = error => {
	const detail = `${error.stderr || ''}\n${error.message}`
	if (/DEVICE_IN_USE|already in use/i.test(detail)) {
		console.error(
			'Another named agent-device session currently owns this physical device. ' +
			'Close only that session, then rerun this smoke test; this script will not interrupt another test.',
		)
	}
	if (isIos && /No Accounts|provision|profile|team/i.test(detail)) {
		console.error(
			'Physical iOS launch reached the device, but the agent-device XCTest runner is not signed. ' +
			'Run again with --ios-runner to build the dedicated manually signed runner profile.',
		)
		process.exitCode = 1
		return true
	}
	return false
}

if (isAndroid) {
	wakeAndroidDevice()
}

close()
try {
	console.log(`Physical device: ${device.name} (${device.id})`)
	const deviceSelector = isAndroid ? ['--serial', device.id] : ['--udid', device.id]
	if (isIos && agent.runnerArgs().length > 0) {
		run([
			'prepare', 'ios-runner', '--platform', 'ios',
			...deviceSelector, '--timeout', '180000',
		], { timeout: 210_000 })
	}
	run(
		['open', target, '--platform', platform, ...deviceSelector, '--foreground', '--relaunch'],
		{ timeout: isIos ? 120_000 : 45_000 },
	)
	run(['wait', 'stable', '500', '10000'])
	skipOnboarding()
	openSearchForm('suche')
	pressTab('Preise', PRICES_HEADING)
	pressTab('Fahrten', ADD_JOURNEY)
	pressTab('Profil', 'Darstellung')
	openSearchForm('suche-zurueck')

	if (workflows) {
		runWorkflows()
	}

	writeResult()
	console.log(`Smoke test passed. Screenshots: ${out}`)
} catch (error) {
	if (!reportFailure(error)) {
		throw error
	}
} finally {
	close()
}
