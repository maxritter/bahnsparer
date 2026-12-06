// The agent-device session behind device-smoke.mjs: one named session that
// runs commands, and the settled taps and captures the smoke flow is made of.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import {
	bottomTabRef, isRetryableAndroidSnapshotFailure, topFlowStepRef, uniqueNodeRef,
} from './device-smoke-helpers.mjs'
import { DEFAULT_IOS_RUNNER_BUNDLE_ID, copyRunnerScreenshot } from './device-smoke-ios-screenshot.mjs'

export const STABLE_WAIT = ['wait', 'stable', '500', '10000']
const SEARCH = 'Suche'
const FIXED_DAY = 'Fester Tag'
const DATE_RANGE = 'Zeitraum'

/**
 * Runs agent-device in one named session and state directory. Runner arguments
 * (the iOS XCTest runner) are appended to every command once they are set.
 */
export const createAgentDevice = ({ session, stateDirectory, isIos }) => {
	let runnerArgs = []
	const iosRunnerEnvironment = isIos
		? { AGENT_DEVICE_IOS_BUNDLE_ID: process.env.AGENT_DEVICE_IOS_BUNDLE_ID || DEFAULT_IOS_RUNNER_BUNDLE_ID }
		: {}

	const run = (args, runOptions = {}) => {
		const { quiet = false, ...execOptions } = runOptions
		const output = execFileSync('agent-device', [...args, ...runnerArgs], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 45_000,
			env: {
				...process.env,
				AGENT_DEVICE_SESSION: session,
				AGENT_DEVICE_STATE_DIR: stateDirectory,
				...iosRunnerEnvironment,
			},
			...execOptions,
		})
		if (!quiet && output.trim()) {
			console.log(output.trim())
		}
		return output
	}

	const close = () => {
		try {
			run(['close'], { timeout: 10_000 })
		} catch {
			// There may be no active session. Opening below is the real precondition.
		}
	}

	return {
		run,
		close,
		runnerArgs: () => runnerArgs,
		setRunnerArgs: args => {
			runnerArgs = args
		},
	}
}

const searchFormVisible = nodes => nodes.some(node => node.label === FIXED_DAY) &&
	nodes.some(node => node.label === DATE_RANGE)

const topSearchRefOrNull = nodes => {
	try {
		return topFlowStepRef(nodes, SEARCH)
	} catch {
		// A different primary tab has no top search-flow rail yet.
		return null
	}
}

/** Screenshots, settled snapshots and the search-form navigation of the smoke flow. */
export const createSmokeActions = ({ agent, isIos, isAndroid, out, deviceId }) => {
	const { run } = agent

	const screenshot = name => {
		const destination = resolve(out, `${name}.png`)
		const startedAt = Date.now()
		try {
			run(['screenshot', destination])
			return
		} catch (error) {
			const detail = `${error.stderr || ''}\n${error.message}`
			if (!isIos || !/ContainerLookupErrorDomain/.test(detail)) {
				throw error
			}
		}
		copyRunnerScreenshot({ deviceId, destination, startedAt })
	}
	const interactiveSnapshot = () => {
		for (let attempt = 1; attempt <= 3; attempt += 1) {
			try {
				return JSON.parse(run(['snapshot', '-i', '--json'], { quiet: true }))
			} catch (error) {
				const detail = `${error.stdout || ''}\n${error.stderr || ''}\n${error.message}`
				if (!isAndroid || attempt === 3 || !isRetryableAndroidSnapshotFailure(detail)) {
					throw error
				}
				// The helper owns Android's single UiAutomation slot only briefly. Its
				// own error explicitly asks for a retry after retirement completes.
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
			}
		}
		throw new Error('Android snapshot retries ended without a result.')
	}
	const settledNodes = () => {
		run(STABLE_WAIT)
		return interactiveSnapshot().data?.nodes || []
	}
	const pressFreshLabel = label => {
		// Same race as pressTab: a sheet animating in keeps adding nodes.
		const nodes = settledNodes()
		run(['press', uniqueNodeRef(nodes, label), '--settle'])
	}
	const revealSearchForm = nodes => {
		const topSearchRef = topSearchRefOrNull(nodes)
		if (topSearchRef) {
			run(['click', topSearchRef, '--settle'])
			return
		}
		run(['click', bottomTabRef(nodes, SEARCH), '--settle'])
		const afterTab = settledNodes()
		if (!searchFormVisible(afterTab)) {
			run(['click', topFlowStepRef(afterTab, SEARCH), '--settle'])
		}
	}
	const showSearchForm = () => {
		const nodes = settledNodes()
		if (!searchFormVisible(nodes)) {
			revealSearchForm(nodes)
		}
		run(['wait', 'text', FIXED_DAY])
		run(['wait', 'text', DATE_RANGE])
	}

	return { screenshot, settledNodes, pressFreshLabel, showSearchForm }
}
