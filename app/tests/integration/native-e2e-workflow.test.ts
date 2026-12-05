import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const workflowPath = resolve(process.cwd(), '../.github/workflows/native-e2e.yml')
const deviceSmokePath = resolve(process.cwd(), 'scripts/device-smoke.mjs')
const addDialogFlowPath = resolve(process.cwd(), '.maestro/04-add-dialog-validation.yaml')
const navigationSmokePath = resolve(
	process.cwd(),
	'android/app/src/androidTest/java/de/bahnsparer/app/NavigationSmokeTest.java',
)

const jobBlock = (workflow: string, name: 'android' | 'ios') => {
	const start = workflow.indexOf(`  ${name}:`)
	const bodyStart = workflow.indexOf('\n', start) + 1
	const nextJobMatch = /^ {2}[a-z][\w-]*:\s*$/m.exec(workflow.slice(bodyStart))
	const nextJob = nextJobMatch ? bodyStart + nextJobMatch.index : -1

	expect(start).toBeGreaterThan(-1)
	return workflow.slice(start, nextJob === -1 ? undefined : nextJob)
}

describe('Native E2E workflow handoffs', () => {
	it('waits for the resumed WebView instead of a flaky headless accessibility root', async () => {
		const source = await readFile(navigationSmokePath, 'utf8')
		const start = source.slice(
			source.indexOf('private static void ensureAppIsRunning()'),
			source.indexOf('@Test'),
		)

		expect(start).toContain('context.startActivity(intent)')
		expect(start).toContain('waitForResumedWebView()')
		expect(start).not.toContain('Until.hasObject')
		expect(start).not.toContain('By.pkg')
		expect(start.indexOf('context.startActivity(intent)')).toBeLessThan(
			start.indexOf('waitForResumedWebView()'),
		)
	})

	it('waits for the final native paint before recording each smoke screenshot', async () => {
		const script = await readFile(deviceSmokePath, 'utf8')
		const capture = script.slice(
			script.indexOf('const capture = name => {'),
			script.indexOf('const pressTab ='),
		)

		expect(capture).toContain("run(['wait', 'stable', '1000', '10000'])")
		expect(capture.indexOf("run(['wait', 'stable'"))
			.toBeLessThan(capture.indexOf('screenshot(name)'))
	})

	it('prewarms the physical iOS XCTest runner before opening the app', async () => {
		const script = await readFile(deviceSmokePath, 'utf8')
		const runStart = script.indexOf('close()\ntry {')
		const physicalRun = script.slice(
			runStart,
			script.indexOf("run(['wait', 'stable', '500', '10000'])", runStart),
		)

		expect(physicalRun).toContain("'prepare', 'ios-runner'")
		expect(physicalRun).toContain("'--timeout', '180000'")
		expect(physicalRun.indexOf("'prepare', 'ios-runner'"))
			.toBeLessThan(physicalRun.indexOf("run(\n\t\t['open'"))
	})

	it('runs automatically when the isolated runner or its native dependency changes', async () => {
		const workflow = await readFile(workflowPath, 'utf8')

		expect(workflow).toContain('pull_request:')
		expect(workflow).toContain('branches: [main]')
		for (const path of [
			"- 'app/package-lock.json'",
			"- 'app/src/runner/**'",
			"- 'app/scripts/patch-background-runner.mjs'",
			"- 'app/vite.runner.config.ts'",
		]) {
			expect(workflow).toContain(path)
		}
	})

	it('reinstalls and tests one explicit Android debug identity after instrumentation', async () => {
		const workflow = await readFile(workflowPath, 'utf8')
		const android = jobBlock(workflow, 'android')
		const emulator = android.slice(
			android.indexOf('uses: ReactiveCircus/android-emulator-runner@'),
			android.indexOf('name: Upload Android failure evidence'),
		)
		const script = emulator.match(/^ {10}script: ([^\n]+)$/m)?.[1] ?? ''
		const apk = '$GITHUB_WORKSPACE/app/android/app/build/outputs/apk/debug/app-debug.apk'

		expect(script).toContain(':app:connectedDebugAndroidTest')
		expect(script).toContain(`--app-file "${apk}"`)
		expect(script).toContain('--app-id de.bahnsparer.app')
		expect(script.match(/app-debug\.apk/g)).toHaveLength(1)
		expect(script.match(/--app-id/g)).toHaveLength(1)
		expect(script).not.toContain('adb ')
		expect(android).not.toContain('de.bahnsparer.app.dev')
		expect(script.indexOf(':app:connectedDebugAndroidTest')).toBeLessThan(
			script.indexOf('node scripts/e2e.mjs'),
		)
	})

	it('gives the API 36 emulator enough memory for instrumentation and Maestro', async () => {
		const workflow = await readFile(workflowPath, 'utf8')
		const android = jobBlock(workflow, 'android')

		expect(android).toContain('ram-size: 4096M')
	})

	it('does not depend on a platform-specific price-limit accessibility shape', async () => {
		const flow = await readFile(addDialogFlowPath, 'utf8')

		expect(flow).toContain('element: "Reisetage"')
		expect(flow).toContain('assertVisible: "Preisalarm anlegen"')
		expect(flow).not.toContain('element: "Ohne Limit"')
		expect(flow).not.toContain('element: "Preislimit.*optional"')
		expect(flow).not.toContain('element: "Preislimit in Euro, optional"')
	})

	it('retries only an iOS Maestro driver-start timeout on its disposable simulator', async () => {
		const workflow = await readFile(workflowPath, 'utf8')
		const ios = jobBlock(workflow, 'ios')
		const run = ios.slice(
			ios.indexOf('name: Run the offline packaged-app flows'),
			ios.indexOf('name: Upload iOS failure evidence'),
		)

		expect(run).toContain("MAESTRO_DRIVER_STARTUP_TIMEOUT: '180000'")
		expect(run).toContain('for ATTEMPT in 1 2; do')
		expect(run).toContain('STATUS=${PIPESTATUS[0]}')
		expect(run).toContain('IOSDriverTimeoutException|iOS driver not ready in time|Maestro iOS driver did not start up in time')
		expect(run).toContain('if [ "$ATTEMPT" -eq 2 ] || ! grep -Eq')
		expect(run).toContain('xcrun simctl shutdown "$DEVICE" || true')
		expect(run).toContain('xcrun simctl boot "$DEVICE"')
		expect(run).toContain('xcrun simctl bootstatus "$DEVICE" -b')
		expect(run).toContain('--allow-clear-state --out "$GITHUB_WORKSPACE/tmp/maestro/ios"')
		expect(run).not.toContain('xcrun simctl erase "$DEVICE"')
		expect(run).not.toMatch(/simctl (?:shutdown|erase|delete) (?:all|booted)/)
	})

	it('always deletes only the simulator created by this job', async () => {
		const workflow = await readFile(workflowPath, 'utf8')
		const ios = jobBlock(workflow, 'ios')
		const cleanup = ios.slice(ios.indexOf('name: Delete the disposable simulator'))

		expect(cleanup).toContain("if: always() && steps.simulator.outputs.device != ''")
		expect(cleanup).toContain('DEVICE: ${{ steps.simulator.outputs.device }}')
		expect(cleanup).toContain('xcrun simctl shutdown "$DEVICE" || true')
		expect(cleanup).toContain('xcrun simctl delete "$DEVICE" || true')
		expect(cleanup).not.toMatch(/simctl (?:shutdown|erase|delete) (?:all|booted)/)
	})
})
