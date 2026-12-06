import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
	buildMaestroArgs,
	destructiveReusableFlows,
	destructiveRunViolation,
	flowArtifactPaths,
	isRunnableFlowFile,
	parseArgs,
	parseFlow,
	selectFlows,
	validatePlatformTarget,
} from '../../scripts/e2e.mjs'

const flow = (name: string, tags: string[], destructive = false) => ({
	name,
	path: `/flows/${name}`,
	tags,
	destructive,
})

describe('Maestro E2E runner', () => {
	it('targets the side-by-side debug package on an Android emulator', () => {
		const args = parseArgs([])

		expect(args).toMatchObject({
			platform: 'android',
			target: 'emulator',
			set: 'offline',
			appId: 'de.bahnsparer.app.dev',
			appFile: null,
			analyze: false,
		})
	})

	it('keeps the production package default away from Android emulators', () => {
		expect(parseArgs(['--target', 'device']).appId).toBe('de.bahnsparer.app')
		expect(parseArgs(['--platform', 'ios']).appId).toBe('de.bahnsparer.app')
	})

	it('parses the explicit iOS simulator and artifact options', () => {
		const cwd = '/workspace/app'
		const args = parseArgs([
			'--platform', 'ios',
			'--target=simulator',
			'--device', 'SIM-UDID',
			'--app-id=de.bahnsparer.preview',
			'--app-file', 'build/Bahnsparer.app',
			'--out=tmp/native-e2e',
			'--analyze',
		], cwd)

		expect(args).toMatchObject({
			platform: 'ios',
			target: 'simulator',
			device: 'SIM-UDID',
			appId: 'de.bahnsparer.preview',
			appFile: resolve(cwd, 'build/Bahnsparer.app'),
			out: resolve(cwd, 'tmp/native-e2e'),
			analyze: true,
		})
	})

	it('validates platform-specific target types', () => {
		expect(parseArgs(['--platform', 'ios']).target).toBe('simulator')
		expect(() => validatePlatformTarget('ios', 'device')).toThrow('--target for ios')
		expect(() => validatePlatformTarget('android', 'simulator')).toThrow('--target for android')
		expect(() => validatePlatformTarget('web', 'emulator')).toThrow('--platform')
		expect(() => validatePlatformTarget('ios', 'simulator')).not.toThrow()
	})

	it('refuses exact artifact installation on a physical Android device', () => {
		expect(() => parseArgs([
			'--platform', 'android',
			'--target', 'device',
			'--app-file', '/tmp/app.apk',
		])).toThrow('disposable virtual targets')
		expect(() => parseArgs([
			'--platform', 'ios',
			'--app-file', '/tmp/app.apk',
		])).toThrow('must be a .app artifact')
	})

	it('selects tagged flows in their original serial order', () => {
		const flows = [
			flow('01.yaml', ['offline'], true),
			flow('02.yaml', ['network'], true),
			flow('03.yaml', ['offline'], true),
		]

		expect(selectFlows(flows, 'offline').map(selected => selected.name)).toEqual(['01.yaml', '03.yaml'])
		expect(selectFlows(flows, 'network').map(selected => selected.name)).toEqual(['02.yaml'])
		expect(selectFlows(flows, 'all')).toEqual(flows)
	})

	it('detects destructive commands from flow text', () => {
		const parsed = parseFlow('fresh.yaml', '/flows/fresh.yaml', `appId: \${APP_ID}\ntags:\n  - offline\n---\n- clearKeychain\n`)

		expect(parsed.tags).toEqual(['offline'])
		expect(parsed.destructive).toBe(true)
	})

	it('detects destructive commands and tags whose list value sits on the next line', () => {
		const parsed = parseFlow('wrapped.yaml', '/flows/wrapped.yaml', `appId: \${APP_ID}\ntags:\n  -\n    offline\n---\n-\n  clearState\n`)

		expect(parsed.tags).toEqual(['offline'])
		expect(parsed.destructive).toBe(true)
		expect(destructiveReusableFlows([
			{ name: 'subflows/wrapped.yaml', text: '-\n  clearKeychain\n' },
		])).toEqual(['subflows/wrapped.yaml'])
	})

	it('refuses reusable subflows that hide destructive state changes', () => {
		expect(destructiveReusableFlows([
			{ name: 'subflows/setup.yaml', text: '- tapOn: "Weiter"\n' },
			{ name: 'subflows/reset.yaml', text: '- clearState\n' },
		])).toEqual(['subflows/reset.yaml'])
	})

	it('excludes workspace config and nested subflow paths from top-level flow discovery', () => {
		expect(isRunnableFlowFile('01-onboarding.yaml')).toBe(true)
		expect(isRunnableFlowFile('config.yaml')).toBe(false)
		expect(isRunnableFlowFile('CONFIG.YML')).toBe(false)
		expect(isRunnableFlowFile('subflows/setup.yaml')).toBe(false)
		expect(isRunnableFlowFile('notes.md')).toBe(false)
	})

	it('builds deterministic per-flow report and debug paths', () => {
		expect(flowArtifactPaths('/tmp/maestro', '01 onboarding.yaml')).toEqual({
			root: join('/tmp/maestro', '01-onboarding'),
			junit: join('/tmp/maestro', '01-onboarding', 'junit.xml'),
			artifacts: join('/tmp/maestro', '01-onboarding', 'artifacts'),
			debug: join('/tmp/maestro', '01-onboarding', 'debug'),
		})
	})

	it('constructs one JUnit-producing Maestro command with AI off by default', () => {
		const artifacts = flowArtifactPaths('/tmp/maestro', '01.yaml')
		const command = buildMaestroArgs({
			platform: 'android',
			device: 'emulator-5554',
			appId: 'de.bahnsparer.app.dev',
			flowPath: '/flows/01.yaml',
			artifacts,
		})

		expect(command).toContain('JUNIT')
		expect(command).toContain(artifacts.junit)
		expect(command).toContain(artifacts.artifacts)
		expect(command).toContain(artifacts.debug)
		expect(command).toContain('APP_ID=de.bahnsparer.app.dev')
		expect(command).not.toContain('--analyze')
		expect(buildMaestroArgs({
			platform: 'ios',
			device: 'SIM-UDID',
			appId: 'de.bahnsparer.app',
			flowPath: '/flows/01.yaml',
			artifacts,
			analyze: true,
		})).toContain('--analyze')
	})

	it('keeps destructive non-disposable runs opt-in', () => {
		const flows = [flow('fresh.yaml', ['offline'], true)]
		const base = { platform: 'android', target: 'device', flows }

		expect(destructiveRunViolation({ ...base, allowClearState: false })).toContain('PHYSICAL device')
		expect(destructiveRunViolation({ ...base, allowClearState: true })).toBeNull()
		expect(destructiveRunViolation({
			platform: 'android',
			target: 'emulator',
			allowClearState: false,
			flows,
		})).toBeNull()
		expect(destructiveRunViolation({
			platform: 'ios',
			target: 'simulator',
			allowClearState: false,
			flows,
		})).toContain('dedicated disposable simulator')
		expect(destructiveRunViolation({
			platform: 'ios',
			target: 'simulator',
			allowClearState: true,
			flows,
		})).toBeNull()
	})
})
