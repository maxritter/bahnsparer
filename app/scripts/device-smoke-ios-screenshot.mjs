// CoreDevice fallback for device-smoke.mjs physical iOS screenshots.

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { latestRunnerScreenshot } from './device-smoke-helpers.mjs'

// xcrun ships with macOS at this fixed path; Xcode selection happens behind it.
const XCRUN = '/usr/bin/xcrun'

export const DEFAULT_IOS_RUNNER_BUNDLE_ID = 'de.bahnsparer.agentdevice.runner'

/**
 * agent-device 0.20.10 writes the physical-device PNG correctly, but Xcode
 * 26 can reject its absolute app-container copy path. Copy the runner's tmp
 * directory through the same documented CoreDevice domain and take only the
 * PNG created inside this capture window. No target-app or personal data is read.
 */
export const copyRunnerScreenshot = ({ deviceId, destination, startedAt }) => {
	const temporary = mkdtempSync(join(tmpdir(), 'bahnsparer-ios-runner-screenshot-'))
	const copiedTmp = join(temporary, 'tmp')
	const runnerContainer = process.env.AGENT_DEVICE_IOS_RUNNER_CONTAINER_BUNDLE_ID ||
		`${process.env.AGENT_DEVICE_IOS_BUNDLE_ID || DEFAULT_IOS_RUNNER_BUNDLE_ID}.uitests.xctrunner`
	try {
		execFileSync(XCRUN, [
			'devicectl', 'device', 'copy', 'from', '--device', deviceId,
			'--source', 'tmp', '--destination', copiedTmp,
			'--domain-type', 'appDataContainer', '--domain-identifier', runnerContainer,
		], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 })
		const file = latestRunnerScreenshot(readdirSync(copiedTmp), startedAt - 2000, Date.now() + 2000)
		if (!file) {
			throw new Error('The iOS runner did not expose a screenshot from this capture window.')
		}
		copyFileSync(join(copiedTmp, file), destination)
		console.log(`${destination} (CoreDevice runner-container fallback)`)
	} finally {
		rmSync(temporary, { recursive: true, force: true })
	}
}
