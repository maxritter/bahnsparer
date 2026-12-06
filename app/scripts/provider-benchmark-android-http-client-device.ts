import { execFile } from 'node:child_process'
import { resolve } from 'node:path'

export const DEV_PACKAGE = 'de.bahnsparer.app.dev'
export const SAFE_SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SAFE_COMPONENT = /^de[.]bahnsparer[.]app[.]dev\/[A-Za-z0-9._$]+$/
const MAX_ADB_OUTPUT_BYTES = 1024 * 1024
export const POLL_INTERVAL_MS = 250
export const DEFAULT_POLL_ATTEMPTS = 20
const ADB_TIMEOUT_MS = 15_000
const LAUNCH_TIMEOUT_MS = 30_000

export const delay = (milliseconds: number): Promise<void> =>
	new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds))

export const plainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export const sdkAdbPath = (): string => {
	const sdkRoot = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME
	if (!sdkRoot) {
		throw new Error('Android SDK path is not configured')
	}
	return resolve(sdkRoot, 'platform-tools', 'adb')
}

export const runAdb = (
	adbPath: string,
	serial: string,
	args: readonly string[],
	timeoutMs = ADB_TIMEOUT_MS,
): Promise<string> => new Promise((resolveOutput, reject) => {
	execFile(adbPath, ['-s', serial, ...args], {
		encoding: 'utf8',
		maxBuffer: MAX_ADB_OUTPUT_BYTES,
		timeout: timeoutMs,
	}, (error, stdout) => {
		if (error) {
			reject(new Error(`Android device command failed: ${args[0] ?? 'unknown'}`))
			return
		}
		resolveOutput(stdout.replaceAll('\r', ''))
	})
})

export const removeForward = (adbPath: string, serial: string, port: number): Promise<unknown> =>
	runAdb(adbPath, serial, ['forward', '--remove', `tcp:${port}`]).catch(() => undefined)

const outputLines = (output: string): string[] => output.trim().split('\n').filter(Boolean)

const assertDevPackageInstalled = async (adbPath: string, serial: string): Promise<void> => {
	const packages = outputLines(await runAdb(adbPath, serial, [
		'shell', 'pm', 'list', 'packages', '--user', '0', DEV_PACKAGE,
	]))
	if (packages.length !== 1 || packages[0] !== `package:${DEV_PACKAGE}`) {
		throw new Error('Bahnsparer development package is not installed')
	}
}

const launcherComponent = async (adbPath: string, serial: string): Promise<string> => {
	const activityLines = (await runAdb(adbPath, serial, [
		'shell', 'cmd', 'package', 'resolve-activity', '--brief',
		'-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', DEV_PACKAGE,
	])).trim().split('\n').filter(line => line.startsWith(`${DEV_PACKAGE}/`))
	const component = activityLines.length === 1 ? activityLines[0] : undefined
	if (component === undefined || !SAFE_COMPONENT.test(component)) {
		throw new Error('Bahnsparer development launcher activity is ambiguous')
	}
	return component
}

const devProcessId = async (adbPath: string, serial: string): Promise<number> => {
	for (let attempt = 0; attempt < DEFAULT_POLL_ATTEMPTS; attempt += 1) {
		const values = (await runAdb(adbPath, serial, ['shell', 'pidof', DEV_PACKAGE]))
			.trim().split(/\s+/).filter(Boolean)
		const pid = values.length === 1 ? values[0] : undefined
		if (pid !== undefined && /^[1-9]\d{0,9}$/.test(pid)) {
			return Number(pid)
		}
		await delay(POLL_INTERVAL_MS)
	}
	throw new Error('Bahnsparer development process is not running')
}

/** Launch the side-by-side development app on the chosen device and return its process id. */
export const launchDevPackage = async (adbPath: string, serial: string): Promise<number> => {
	if (await runAdb(adbPath, serial, ['get-state']) !== 'device\n') {
		throw new Error(`Android device ${serial} is not ready`)
	}
	await assertDevPackageInstalled(adbPath, serial)
	const component = await launcherComponent(adbPath, serial)
	const launched = await runAdb(adbPath, serial, [
		'shell', 'am', 'start', '-W', '-n', component,
	], LAUNCH_TIMEOUT_MS)
	if (!/^Status: ok$/m.test(launched) || !launched.includes(`Activity: ${component}`)) {
		throw new Error('Bahnsparer development package did not launch')
	}
	return devProcessId(adbPath, serial)
}

export const webViewSocket = async (adbPath: string, serial: string, pid: number): Promise<string> => {
	const expected = `webview_devtools_remote_${pid}`
	for (let attempt = 0; attempt < DEFAULT_POLL_ATTEMPTS; attempt += 1) {
		const sockets = (await runAdb(adbPath, serial, ['shell', 'cat', '/proc/net/unix']))
			.split('\n').flatMap(line => line.includes(`@${expected}`) ? [expected] : [])
		if (sockets.length === 1) {
			return expected
		}
		if (sockets.length > 1) {
			throw new Error('Bahnsparer development WebView socket is ambiguous')
		}
		await delay(POLL_INTERVAL_MS)
	}
	throw new Error('Bahnsparer development WebView debugger is unavailable')
}

export const forwardWebView = async (adbPath: string, serial: string, socket: string): Promise<number> => {
	const output = (await runAdb(adbPath, serial, [
		'forward', 'tcp:0', `localabstract:${socket}`,
	])).trim()
	if (!/^[1-9]\d{3,4}$/.test(output)) {
		throw new Error('Android WebView forward did not return a port')
	}
	const port = Number(output)
	if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
		throw new Error('Android WebView forward returned an invalid port')
	}
	return port
}
