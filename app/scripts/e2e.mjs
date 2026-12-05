// Runs selected Maestro flows serially against one explicit virtual or physical
// target. The native layer is intentionally opt-in: normal development relies
// on the fast browser suite, while Maestro checks the packaged app boundary.
//
//   node scripts/e2e.mjs --target emulator --device emulator-5554
//   node scripts/e2e.mjs --platform ios --target simulator --device <udid> --allow-clear-state
//   node scripts/e2e.mjs --target emulator --set all  # adds DB-API flows
//   node scripts/e2e.mjs --target device --set offline --allow-clear-state
//   node scripts/e2e.mjs --list
//
// WHY THIS EXISTS
//
// Three separate things went wrong the first time these flows were run against
// real hardware, and every one of them reads as a product bug rather than as a
// harness problem:
//
// 1. `clearState` WIPES THE APP. A physical Android phone is the one place
//    where that is somebody's watch list and journey history. Every adb call is
//    pinned with `-s`, and a destructive flow on a physical device needs
//    `--allow-clear-state` typed out.
//
// 2. The emulator LOCKS. Maestro then dumps the lock screen's hierarchy and
//    reports healthy app assertions as failures. The runner changes lock-screen
//    settings only on disposable Android emulators.
//
// 3. Maestro and agent-device cannot both hold Android's UiAutomation. This
//    runner never closes the default agent-device session because it may own a
//    different target.
//
// `offline` flows never reach the DB API. `network` flows spend real fare
// requests and remain an explicit local/release diagnostic, not shared CI work.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const FLOW_DIR = join(APP, '.maestro')
const DEFAULT_APP_ID = 'de.bahnsparer.app'
const DEFAULT_OUTPUT = join(APP, '..', 'tmp', 'maestro')
const DEBUG_APK = join(APP, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')

const ANDROID_HOME = process.env.ANDROID_HOME ?? join(process.env.HOME ?? '', 'Library/Android/sdk')
const ADB = join(ANDROID_HOME, 'platform-tools', 'adb')
const XCRUN = process.env.XCRUN_BIN ?? '/usr/bin/xcrun'
const MAESTRO = process.env.MAESTRO_BIN ?? join(process.env.HOME ?? '', '.maestro/bin/maestro')

/** Gradle here wants JDK 21 exactly; the same list android-local.mjs uses. */
const JDK_CANDIDATES = [
	'/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
	'/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home',
]

const fail = (message) => {
	console.error(`\n\u2716 ${message}\n`)
	process.exit(1)
}

const optionValue = (argv, index, name) => {
	const value = argv[index + 1]
	if (!value || value.startsWith('--')) throw new Error(`${name} needs a value.`)
	return value
}

/** Validate that a platform/target pair represents one supported lane. */
export const validatePlatformTarget = (platform, target) => {
	if (!['android', 'ios'].includes(platform)) {
		throw new Error(`--platform must be "android" or "ios", got "${platform}"`)
	}
	const allowed = platform === 'android' ? ['emulator', 'device'] : ['simulator']
	if (!allowed.includes(target)) {
		throw new Error(`--target for ${platform} must be ${allowed.map(value => `"${value}"`).join(' or ')}, got "${target}"`)
	}
}

/** Parse runner arguments without touching devices or the filesystem. */
export const parseArgs = (argv, cwd = process.cwd()) => {
	let appIdExplicit = false
	const parsed = {
		platform: 'android',
		target: null,
		set: 'offline',
		device: null,
		appId: DEFAULT_APP_ID,
		appFile: null,
		out: DEFAULT_OUTPUT,
		allowClearState: false,
		analyze: false,
		list: false,
	}

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i]
		if (arg === '--list') parsed.list = true
		else if (arg === '--allow-clear-state') parsed.allowClearState = true
		else if (arg === '--analyze') parsed.analyze = true
		else if (arg === '--platform') parsed.platform = optionValue(argv, i++, '--platform')
		else if (arg === '--target') parsed.target = optionValue(argv, i++, '--target')
		else if (arg === '--set') parsed.set = optionValue(argv, i++, '--set')
		else if (arg === '--device') parsed.device = optionValue(argv, i++, '--device')
		else if (arg === '--app-id') {
			parsed.appId = optionValue(argv, i++, '--app-id')
			appIdExplicit = true
		}
		else if (arg === '--app-file') parsed.appFile = resolve(cwd, optionValue(argv, i++, '--app-file'))
		else if (arg === '--out') parsed.out = resolve(cwd, optionValue(argv, i++, '--out'))
		else if (arg.startsWith('--platform=')) parsed.platform = arg.slice(11)
		else if (arg.startsWith('--target=')) parsed.target = arg.slice(9)
		else if (arg.startsWith('--set=')) parsed.set = arg.slice(6)
		else if (arg.startsWith('--device=')) parsed.device = arg.slice(9)
		else if (arg.startsWith('--app-id=')) {
			parsed.appId = arg.slice(9)
			appIdExplicit = true
		}
		else if (arg.startsWith('--app-file=')) parsed.appFile = resolve(cwd, arg.slice(11))
		else if (arg.startsWith('--out=')) parsed.out = resolve(cwd, arg.slice(6))
		else throw new Error(`Unknown argument: ${arg}`)
	}

	parsed.target ??= parsed.platform === 'ios' ? 'simulator' : 'emulator'
	validatePlatformTarget(parsed.platform, parsed.target)
	if (!appIdExplicit) {
		parsed.appId = parsed.platform === 'android' && parsed.target === 'emulator'
			? 'de.bahnsparer.app.dev'
			: DEFAULT_APP_ID
	}
	if (!['offline', 'network', 'all'].includes(parsed.set)) {
		throw new Error(`--set must be "offline", "network" or "all", got "${parsed.set}"`)
	}
	if (!parsed.appId.trim()) throw new Error('--app-id must not be empty.')
	if (parsed.appFile && parsed.platform === 'android' && parsed.target === 'device') {
		throw new Error('--app-file installs only on disposable virtual targets; it is refused for a physical Android device.')
	}
	if (parsed.appFile) {
		const wantedExtension = parsed.platform === 'android' ? '.apk' : '.app'
		if (extname(parsed.appFile).toLowerCase() !== wantedExtension) {
			throw new Error(`--app-file for ${parsed.platform} must be a ${wantedExtension} artifact.`)
		}
	}

	return parsed
}

/** Return true only for a runnable top-level Flow, never Maestro config files. */
export const isRunnableFlowFile = (name) => {
	const normalized = name.toLowerCase()
	return !normalized.includes('/') && !normalized.includes('\\') &&
		(normalized.endsWith('.yaml') || normalized.endsWith('.yml')) &&
		normalized !== 'config.yaml' && normalized !== 'config.yml'
}

/** Read tags and destructive commands from one Flow's text. */
export const parseFlow = (name, path, text) => {
	const [config = ''] = text.split(/^---$/m)
	const tags = [...config.matchAll(/^\s*-\s*(\w[\w-]*)\s*$/gm)].map(match => match[1])
	return {
		name,
		path,
		tags,
		destructive: hasDestructiveCommand(text),
	}
}

/** Detect state-wiping commands even when they appear in a reusable subflow. */
export const hasDestructiveCommand = text =>
	/^\s*-\s*clearState\b/m.test(text) || /^\s*-\s*clearKeychain\b/m.test(text)

/** Reusable subflows may never hide state deletion from the physical-device guard. */
export const destructiveReusableFlows = flows =>
	flows.filter(flow => hasDestructiveCommand(flow.text)).map(flow => flow.name)

const readReusableFlows = (flowDir = FLOW_DIR) => {
	const reusable = []
	const visit = (directory, prefix = '') => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name
			const path = join(directory, entry.name)
			if (entry.isDirectory()) visit(path, relative)
			else if ((entry.name.endsWith('.yaml') || entry.name.endsWith('.yml')) && relative.includes('/')) {
				reusable.push({ name: relative, text: readFileSync(path, 'utf8') })
			}
		}
	}
	visit(flowDir)
	return reusable
}

/** Read all runnable root Flows; nested YAML files are reusable subflows. */
export const readFlows = (flowDir = FLOW_DIR) => readdirSync(flowDir, { withFileTypes: true })
	.filter(entry => entry.isFile() && isRunnableFlowFile(entry.name))
	.map(entry => entry.name)
	.sort()
	.map(name => {
		const path = join(flowDir, name)
		return parseFlow(name, path, readFileSync(path, 'utf8'))
	})

/** Select the requested offline/network test layer without reordering Flows. */
export const selectFlows = (flows, set) => set === 'all'
	? flows
	: flows.filter(flow => flow.tags.includes(set))

/** Explain a destructive physical-device refusal, or return null when safe. */
export const destructiveRunViolation = ({ platform, target, allowClearState, flows }) => {
	const destructive = flows.filter(flow => flow.destructive)
	if (allowClearState || destructive.length === 0) return null
	if (platform === 'ios' && target === 'simulator') {
		return [
			`${destructive.length} of the ${flows.length} selected flows clear app state on an iOS simulator.`,
			'',
			`  ${destructive.map(flow => flow.name).join('\n  ')}`,
			'',
			'The runner cannot know whether that simulator contains developer data.',
			'Use a dedicated disposable simulator and confirm with --allow-clear-state.',
		].join('\n')
	}
	if (platform !== 'android' || target !== 'device') return null
	return [
		`${destructive.length} of the ${flows.length} selected flows call clearState, and the target is a PHYSICAL device.`,
		'',
		`  ${destructive.map(flow => flow.name).join('\n  ')}`,
		'',
		'That wipes the watches and journeys on it, and the app has no export.',
		'Run them on an emulator, or accept the loss with --allow-clear-state.',
	].join('\n')
}

/** Stable artifact paths for one independently reported Flow. */
export const flowArtifactPaths = (outputRoot, flowName) => {
	const slug = basename(flowName, extname(flowName)).replace(/[^a-zA-Z0-9._-]/g, '-')
	const root = join(outputRoot, slug)
	return {
		root,
		junit: join(root, 'junit.xml'),
		artifacts: join(root, 'artifacts'),
		debug: join(root, 'debug'),
	}
}

/** Build one serial Maestro invocation with deterministic reports and artifacts. */
export const buildMaestroArgs = ({ platform, device, appId, flowPath, artifacts, analyze = false }) => [
	'test',
	'--platform', platform,
	'--device', device,
	'--format', 'JUNIT',
	'--output', artifacts.junit,
	'--test-output-dir', artifacts.artifacts,
	'--debug-output', artifacts.debug,
	'--flatten-debug-output',
	...(analyze ? ['--analyze'] : []),
	'-e', `APP_ID=${appId}`,
	flowPath,
]

/** Every attached Android target, split into emulators and physical devices. */
const listAndroidTargets = () => {
	if (!existsSync(ADB)) fail(`adb not found at ${ADB}. Set ANDROID_HOME.`)
	const out = execFileSync(ADB, ['devices'], { encoding: 'utf8' })
	return out.split('\n').slice(1)
		.map(line => line.trim().split(/\s+/))
		.filter(parts => parts.length >= 2 && parts[1] === 'device')
		.map(parts => ({ id: parts[0], name: parts[0], emulator: parts[0].startsWith('emulator-') }))
}

/** Booted simulators only: installation and Maestro both need a live target. */
const listIosTargets = () => {
	if (!existsSync(XCRUN)) fail(`xcrun not found at ${XCRUN}. Install/select Xcode.`)
	const out = execFileSync(XCRUN, ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' })
	const parsed = JSON.parse(out)
	return Object.values(parsed.devices ?? {}).flat()
		.filter(device => device.state === 'Booted' && device.isAvailable !== false)
		.map(device => ({ id: device.udid, name: device.name, emulator: true }))
}

const chooseTarget = (targets, args) => {
	const wanted = args.platform === 'android'
		? targets.filter(target => args.target === 'emulator' ? target.emulator : !target.emulator)
		: targets
	if (wanted.length === 0) {
		fail(args.platform === 'ios'
			? 'No booted iOS simulator. Boot one in Simulator.app and run again.'
			: args.target === 'emulator'
				? 'No emulator attached. Start one: $ANDROID_HOME/emulator/emulator -avd bahnsparer_pixel7a'
				: 'No physical device attached. Plug the phone in and confirm the USB-debugging prompt.')
	}

	if (args.device) {
		const matches = wanted.filter(target => target.id === args.device || target.name === args.device)
		if (matches.length === 0) fail(`--device ${args.device} is not among: ${wanted.map(target => `${target.name} (${target.id})`).join(', ')}`)
		if (matches.length > 1) fail(`--device ${args.device} is ambiguous. Use one UDID: ${matches.map(target => target.id).join(', ')}`)
		return matches[0]
	}
	if (wanted.length > 1) {
		fail(`More than one ${args.target} is ready (${wanted.map(target => `${target.name} (${target.id})`).join(', ')}). Name one with --device.`)
	}
	return wanted[0]
}

const adb = (serial, ...rest) => execFileSync(ADB, ['-s', serial, ...rest], { encoding: 'utf8' })
const simctl = (...rest) => execFileSync(XCRUN, ['simctl', ...rest], { encoding: 'utf8' })

/** Return a JDK 21, or null. */
const findJdk21 = () => {
	const current = process.env.JAVA_HOME
	if (current && existsSync(join(current, 'bin', 'java'))) {
		const probe = spawnSync(join(current, 'bin', 'java'), ['-version'], { encoding: 'utf8' })
		if (/version "21[.".]/.test(`${probe.stderr ?? ''}${probe.stdout ?? ''}`)) return current
	}
	for (const path of JDK_CANDIDATES) if (existsSync(path)) return path
	return null
}

const prepareAndroidTarget = (chosen, args) => {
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

const prepareIosTarget = (chosen, args) => {
	if (args.appFile) {
		if (!existsSync(args.appFile)) fail(`iOS .app not found at ${args.appFile}.`)
		console.log(`App    : ${args.appFile}`)
		simctl('install', chosen.id, args.appFile)
	}
	try {
		simctl('get_app_container', chosen.id, args.appId, 'app')
	} catch {
		fail(`${args.appId} is not installed on ${chosen.name} (${chosen.id}). Pass --app-file /exact/path/Bahnsparer.app.`)
	}
}

const resetArtifacts = (artifacts) => {
	rmSync(artifacts.junit, { force: true })
	rmSync(artifacts.artifacts, { force: true, recursive: true })
	rmSync(artifacts.debug, { force: true, recursive: true })
	mkdirSync(artifacts.artifacts, { recursive: true })
	mkdirSync(artifacts.debug, { recursive: true })
}

export const main = (argv = process.argv.slice(2)) => {
	let args
	try {
		args = parseArgs(argv)
	} catch (error) {
		fail(error.message)
	}
	const flows = readFlows()
	const unsafeSubflows = destructiveReusableFlows(readReusableFlows())
	if (unsafeSubflows.length > 0) {
		fail(`Reusable subflows may not clear app state because the physical-device guard cannot attribute that deletion: ${unsafeSubflows.join(', ')}`)
	}

	if (args.list) {
		for (const flow of flows) {
			const marks = [flow.tags.join(',') || 'untagged', flow.destructive ? 'DESTRUCTIVE' : 'read-only']
			console.log(`${flow.name.padEnd(30)} ${marks.join('  ')}`)
		}
		return
	}

	const selected = selectFlows(flows, args.set)
	if (selected.length === 0) fail(`No flow carries the tag "${args.set}". Run --list.`)
	const untagged = flows.filter(flow => flow.tags.length === 0)
	if (untagged.length > 0 && args.set !== 'all') {
		console.warn(`! Untagged flow(s), never selected by --set ${args.set}: ${untagged.map(flow => flow.name).join(', ')}`)
	}

	const violation = destructiveRunViolation({
		platform: args.platform,
		target: args.target,
		allowClearState: args.allowClearState,
		flows: selected,
	})
	if (violation) fail(violation)

	const targets = args.platform === 'android' ? listAndroidTargets() : listIosTargets()
	const chosen = chooseTarget(targets, args)

	console.log(`Target : ${chosen.name} (${chosen.id})${args.platform === 'android' && !chosen.emulator ? ' (PHYSICAL)' : ''}`)
	console.log(`App ID : ${args.appId}`)
	console.log(`Flows  : ${selected.map(flow => flow.name).join(', ')}`)
	console.log(`Output : ${args.out}`)
	if (selected.some(flow => flow.tags.includes('network'))) {
		console.log('Note   : the selected set reaches the real DB API and spends fare requests.')
	}
	if (args.analyze) {
		console.warn('! AI analysis uploads screenshots/test metadata, may add latency, and must not be used as a release oracle.')
	}
	if (args.platform === 'android') {
		console.log('Handoff: close any agent-device session that owns this exact target before Maestro starts.')
		prepareAndroidTarget(chosen, args)
	} else {
		prepareIosTarget(chosen, args)
	}

	const jdk = findJdk21()
	if (!jdk) fail('No JDK 21 found. brew install openjdk@21')

	// A directory argument makes Maestro run flows concurrently. Invoke each
	// exact path instead so every reset and every JUnit file belongs to one flow.
	for (const flow of selected) {
		const artifacts = flowArtifactPaths(args.out, flow.name)
		resetArtifacts(artifacts)
		console.log(`\nFlow   : ${flow.name}`)
		console.log(`JUnit  : ${artifacts.junit}`)
		const result = spawnSync(MAESTRO, buildMaestroArgs({
			platform: args.platform,
			device: chosen.id,
			appId: args.appId,
			flowPath: flow.path,
			artifacts,
			analyze: args.analyze,
		}), {
			stdio: 'inherit',
			env: { ...process.env, JAVA_HOME: jdk, ANDROID_HOME },
		})
		if (result.error) fail(`Could not run maestro at ${MAESTRO}: ${result.error.message}`)
		if (result.status !== 0) process.exit(result.status ?? 1)
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
