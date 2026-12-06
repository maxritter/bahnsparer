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

import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parseArgs } from './e2e-args.mjs'
import {
	ANDROID_HOME, chooseTarget, fail, findJdk21, listAndroidTargets, listIosTargets, prepareAndroidTarget,
	prepareIosTarget,
} from './e2e-targets.mjs'
import {
	buildMaestroArgs, destructiveReusableFlows, destructiveRunViolation, flowArtifactPaths,
	readFlows, readReusableFlows, selectFlows,
} from './e2e-flows.mjs'

export { parseArgs, validatePlatformTarget } from './e2e-args.mjs'
export {
	buildMaestroArgs, destructiveReusableFlows, destructiveRunViolation, flowArtifactPaths,
	hasDestructiveCommand, isRunnableFlowFile, parseFlow, readFlows, selectFlows,
} from './e2e-flows.mjs'

const MAESTRO = process.env.MAESTRO_BIN ?? join(process.env.HOME ?? '', '.maestro/bin/maestro')

const resetArtifacts = (artifacts) => {
	rmSync(artifacts.junit, { force: true })
	rmSync(artifacts.artifacts, { force: true, recursive: true })
	rmSync(artifacts.debug, { force: true, recursive: true })
	mkdirSync(artifacts.artifacts, { recursive: true })
	mkdirSync(artifacts.debug, { recursive: true })
}

const parseOrFail = argv => {
	try {
		return parseArgs(argv)
	} catch (error) {
		fail(error.message)
	}
}

const printFlowList = flows => {
	for (const flow of flows) {
		const marks = [flow.tags.join(',') || 'untagged', flow.destructive ? 'DESTRUCTIVE' : 'read-only']
		console.log(`${flow.name.padEnd(30)} ${marks.join('  ')}`)
	}
}

/** The flows of the requested set, refused when the set is empty or unsafe for the target. */
const selectSafeFlows = (flows, args) => {
	const selected = selectFlows(flows, args.set)
	if (selected.length === 0) {
		fail(`No flow carries the tag "${args.set}". Run --list.`)
	}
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
	if (violation) {
		fail(violation)
	}
	return selected
}

const printPlan = (chosen, args, selected) => {
	const physical = args.platform === 'android' && !chosen.emulator ? ' (PHYSICAL)' : ''
	console.log(`Target : ${chosen.name} (${chosen.id})${physical}`)
	console.log(`App ID : ${args.appId}`)
	console.log(`Flows  : ${selected.map(flow => flow.name).join(', ')}`)
	console.log(`Output : ${args.out}`)
	if (selected.some(flow => flow.tags.includes('network'))) {
		console.log('Note   : the selected set reaches the real DB API and spends fare requests.')
	}
	if (args.analyze) {
		console.warn('! AI analysis uploads screenshots/test metadata, may add latency, and must not be used as a release oracle.')
	}
}

const runFlow = (flow, chosen, args, jdk) => {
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
	if (result.error) {
		fail(`Could not run maestro at ${MAESTRO}: ${result.error.message}`)
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1)
	}
}

export const main = (argv = process.argv.slice(2)) => {
	const args = parseOrFail(argv)
	const flows = readFlows()
	const unsafeSubflows = destructiveReusableFlows(readReusableFlows())
	if (unsafeSubflows.length > 0) {
		fail(`Reusable subflows may not clear app state because the physical-device guard cannot attribute that deletion: ${unsafeSubflows.join(', ')}`)
	}

	if (args.list) {
		printFlowList(flows)
		return
	}

	const selected = selectSafeFlows(flows, args)
	const isAndroid = args.platform === 'android'
	const targets = isAndroid ? listAndroidTargets() : listIosTargets()
	const chosen = chooseTarget(targets, args)
	printPlan(chosen, args, selected)
	if (isAndroid) {
		console.log('Handoff: close any agent-device session that owns this exact target before Maestro starts.')
		prepareAndroidTarget(chosen, args)
	} else {
		prepareIosTarget(chosen, args)
	}

	const jdk = findJdk21()
	if (!jdk) {
		fail('No JDK 21 found. brew install openjdk@21')
	}

	// A directory argument makes Maestro run flows concurrently. Invoke each
	// exact path instead so every reset and every JUnit file belongs to one flow.
	for (const flow of selected) {
		runFlow(flow, chosen, args, jdk)
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	main()
}
