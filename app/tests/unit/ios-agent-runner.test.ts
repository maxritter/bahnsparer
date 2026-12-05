import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
	agentDeviceRoots, defaultIosRunnerCache, findAgentRunnerProject, findXctestrun, runnerBuildArgs,
} from '../../scripts/ios-agent-runner.mjs'

describe('iOS agent-device runner', () => {
	it('uses the dedicated wildcard profile with manual signing', () => {
		const args = runnerBuildArgs({
			project: '/agent/AgentDeviceRunner.xcodeproj',
			derivedDataPath: '/tmp/runner',
			teamId: 'TEAM123',
			bundleId: 'de.example.agentdevice.runner',
			profile: 'Example Runner Development',
			signingIdentity: 'Apple Development: Example',
		})

		expect(args).toContain('CODE_SIGN_STYLE=Manual')
		expect(args).toContain('-quiet')
		expect(args).toContain('DEVELOPMENT_TEAM=TEAM123')
		expect(args).toContain('PROVISIONING_PROFILE_SPECIFIER=Example Runner Development')
		expect(args).toContain('AGENT_DEVICE_IOS_RUNNER_APP_BUNDLE_ID=de.example.agentdevice.runner')
		expect(args).toContain('AGENT_DEVICE_IOS_RUNNER_TEST_BUNDLE_ID=de.example.agentdevice.runner.uitests')
	})

	it('ignores a stale noop descriptor and selects the signed device test run', () => {
		const root = mkdtempSync(join(tmpdir(), 'bahnsparer-agent-runner-'))
		try {
			const nested = join(root, 'Debug-iphoneos')
			mkdirSync(nested)
			writeFileSync(join(root, 'AgentDeviceRunner-noop.xctestrun'), '')
			writeFileSync(join(root, 'AgentDeviceRunner.env.session-device-owner.xctestrun'), '')
			const signed = join(nested, 'AgentDeviceRunner_AgentDeviceRunnerUITests_iphoneos-arm64.xctestrun')
			writeFileSync(signed, '')

			expect(findXctestrun(root)).toBe(signed)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	it('keeps reusable runner products outside the repository tmp directory', () => {
		expect(defaultIosRunnerCache()).toContain('/Library/Caches/Bahnsparer/agent-device-ios-runner')
		expect(defaultIosRunnerCache()).not.toContain('/repos/bahnsparer/tmp/')
	})

})

/*
 * Where the runner project is looked for. `npm root -g` answers only for the
 * CURRENT node, so under nvm it points at one version-specific directory and
 * misses a Homebrew install completely - which on 2026-08-20 made the iPad gate
 * refuse to run on a machine that had `agent-device` installed and on PATH.
 */
describe('finding the agent-device runner project', () => {
	const RUNNER = 'dist/apple/runner/AgentDeviceRunner/AgentDeviceRunner.xcodeproj'

	it('resolves the copy on PATH, through its symlink', () => {
		const roots = agentDeviceRoots({
			which: () => '/opt/homebrew/bin/agent-device',
			npmRoot: () => '/nvm/lib/node_modules',
			realpath: () => '/opt/homebrew/lib/node_modules/agent-device/bin/agent-device.mjs',
		})

		expect(roots[0]).toBe('/opt/homebrew/lib/node_modules/agent-device')
	})

	it('finds a Homebrew install that npm root -g does not know about', () => {
		const project = findAgentRunnerProject({
			which: () => '/opt/homebrew/bin/agent-device',
			npmRoot: () => '/nvm/lib/node_modules',
			realpath: () => '/opt/homebrew/lib/node_modules/agent-device/bin/agent-device.mjs',
			exists: path => path === `/opt/homebrew/lib/node_modules/agent-device/${RUNNER}`,
		})

		expect(project).toBe(`/opt/homebrew/lib/node_modules/agent-device/${RUNNER}`)
	})

	it('still finds an npm global install when nothing is on PATH', () => {
		const project = findAgentRunnerProject({
			which: () => { throw new Error('not found') },
			npmRoot: () => '/nvm/lib/node_modules',
			realpath: () => { throw new Error('unused') },
			exists: path => path === `/nvm/lib/node_modules/agent-device/${RUNNER}`,
		})

		expect(project).toBe(`/nvm/lib/node_modules/agent-device/${RUNNER}`)
	})

	/*
	 * A missing runner is an open iOS gate, not an app failure - so the message
	 * has to say where it looked, or the next person re-diagnoses it from scratch.
	 */
	it('names every path it tried when the runner really is missing', () => {
		expect(() => findAgentRunnerProject({
			which: () => '/opt/homebrew/bin/agent-device',
			npmRoot: () => '/nvm/lib/node_modules',
			realpath: () => '/opt/homebrew/lib/node_modules/agent-device/bin/agent-device.mjs',
			exists: () => false,
		})).toThrow(/opt\/homebrew[\s\S]*nvm/)
	})

	it('survives a machine with neither agent-device nor npm', () => {
		expect(() => findAgentRunnerProject({
			which: () => { throw new Error('no agent-device') },
			npmRoot: () => { throw new Error('no npm') },
			exists: () => false,
		})).toThrow(/not found/)
	})
})
