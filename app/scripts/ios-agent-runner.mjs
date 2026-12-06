// Build agent-device's XCTest host for the attached Bahnsparer iPad without
// requiring an Apple ID to be signed into Xcode. The dedicated development
// profile is separate from the profile used to build de.bahnsparer.app.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(APP, '..')

export const runnerBuildArgs = ({
	project,
	derivedDataPath,
	teamId,
	bundleId,
	profile,
	signingIdentity,
}) => [
	'build-for-testing',
	'-quiet',
	'-project', project,
	'-scheme', 'AgentDeviceRunner',
	'-parallel-testing-enabled', 'NO',
	'-maximum-concurrent-test-device-destinations', '1',
	'-destination', 'generic/platform=iOS',
	'-derivedDataPath', derivedDataPath,
	'COMPILER_INDEX_STORE_ENABLE=NO',
	'ENABLE_CODE_COVERAGE=NO',
	'ONLY_ACTIVE_ARCH=YES',
	'ENABLE_PREVIEWS=NO',
	'ENABLE_DEBUG_DYLIB=NO',
	'-IDEPackageSupportDisableManifestSandbox=1',
	'-IDEPackageSupportDisablePluginExecutionSandbox=1',
	'ENABLE_USER_SCRIPT_SANDBOXING=NO',
	'OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox',
	`AGENT_DEVICE_IOS_RUNNER_APP_BUNDLE_ID=${bundleId}`,
	`AGENT_DEVICE_IOS_RUNNER_TEST_BUNDLE_ID=${bundleId}.uitests`,
	'CODE_SIGN_STYLE=Manual',
	`DEVELOPMENT_TEAM=${teamId}`,
	`CODE_SIGN_IDENTITY=${signingIdentity}`,
	`PROVISIONING_PROFILE_SPECIFIER=${profile}`,
]

export const findXctestrun = directory => {
	const candidates = []
	const collect = current => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const path = resolve(current, entry.name)
			if (entry.isDirectory()) {
				collect(path)
			} else if (entry.isFile() && entry.name.endsWith('.xctestrun')) {
				candidates.push(path)
			}
		}
	}
	collect(directory)
	return candidates
		// Runtime session descriptors point at one already-running process and go
		// stale as soon as that session closes. Only the canonical build product
		// is reusable for another iPad session.
		.filter(path => !/-noop[.]xctestrun$/i.test(path))
		.filter(path => !/[.]env[.]session-/i.test(basename(path)))
		.filter(path => /AgentDeviceRunner_AgentDeviceRunnerUITests_iphoneos/i.test(basename(path)))
		.sort()[0] ?? null
}

export const defaultIosRunnerCache = () =>
	process.env.AGENT_DEVICE_IOS_RUNNER_CACHE ||
	resolve(homedir(), 'Library', 'Caches', 'Bahnsparer', 'agent-device-ios-runner')

/** Where an `agent-device` install keeps its XCTest host, relative to its root. */
const RUNNER_PROJECT = ['dist', 'apple', 'runner', 'AgentDeviceRunner', 'AgentDeviceRunner.xcodeproj']

/**
 * Every place `agent-device` is actually installed on a Mac, not just one.
 *
 * `npm root -g` answers for the CURRENT node, which under nvm is a
 * version-specific directory - so it misses a Homebrew install entirely, and it
 * also misses an install made under a different node version. Both are ordinary
 * ways to have the tool, and the iPad gate is unrunnable when the lookup finds
 * neither: measured 2026-08-20 on a machine with `agent-device` on PATH from
 * Homebrew, where this threw "Install agent-device globally first" about a tool
 * that was installed.
 *
 * The binary on PATH is the authoritative answer, because it is the copy that
 * would actually run; `npm root -g` stays as the fallback for a PATH-less
 * environment.
 */
export const agentDeviceRoots = ({
	which = () => execFileSync('which', ['agent-device'], { encoding: 'utf8' }).trim(),
	npmRoot = () => execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(),
	realpath = target => realpathSync(target),
} = {}) => {
	const roots = []
	try {
		const binary = which()
		if (binary) {
			// `.../lib/node_modules/agent-device/bin/agent-device.mjs` resolved through
			// the symlink Homebrew and npm both leave in `bin`.
			roots.push(resolve(dirname(realpath(binary)), '..'))
		}
	} catch {
		// Not on PATH is not an error here; the npm root below may still have it.
	}
	try {
		const root = npmRoot()
		if (root) {
			roots.push(resolve(root, 'agent-device'))
		}
	} catch {
		// Same: a missing npm is only fatal if nothing else answered.
	}
	return roots
}

/** The runner project, or a message naming every place that was looked in. */
export const findAgentRunnerProject = (options = {}) => {
	const exists = options.exists ?? existsSync
	const tried = []
	for (const root of agentDeviceRoots(options)) {
		const project = resolve(root, ...RUNNER_PROJECT)
		tried.push(project)
		if (exists(project)) {
			return project
		}
	}
	throw new Error(
		`agent-device XCTest project not found. Looked in:\n  ${tried.join('\n  ') || '(nowhere - agent-device is not on PATH and npm root -g failed)'}\n` +
		'Install agent-device (npm i -g agent-device, or brew install agent-device) and retry.',
	)
}

export const buildIosAgentRunner = ({
	derivedDataPath = defaultIosRunnerCache(),
	teamId = process.env.AGENT_DEVICE_IOS_TEAM_ID || 'T9RHL46525',
	bundleId = process.env.AGENT_DEVICE_IOS_BUNDLE_ID || 'de.bahnsparer.agentdevice.runner',
	profile = process.env.AGENT_DEVICE_IOS_PROVISIONING_PROFILE || 'Bahnsparer Agent Device Development 2026-08-18',
	signingIdentity = process.env.AGENT_DEVICE_IOS_SIGNING_IDENTITY || 'Apple Development: Created via API (T7JHZ484B6)',
} = {}) => {
	const project = findAgentRunnerProject()

	execFileSync('xcodebuild', runnerBuildArgs({
		project,
		derivedDataPath,
		teamId,
		bundleId,
		profile,
		signingIdentity,
	}), {
		cwd: ROOT,
		stdio: 'inherit',
		timeout: 180_000,
		env: {
			...process.env,
			DEVELOPER_DIR: process.env.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer',
		},
	})

	const xctestrun = findXctestrun(resolve(derivedDataPath, 'Build', 'Products'))
	if (!xctestrun) {
		throw new Error(`xcodebuild succeeded but no .xctestrun file exists under ${derivedDataPath}`)
	}
	return xctestrun
}

if (process.argv[1]?.endsWith('ios-agent-runner.mjs')) {
	console.log(`XCTest runner: ${buildIosAgentRunner()}`)
}
