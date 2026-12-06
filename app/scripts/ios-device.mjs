// Durable front door for interactive Bahnsparer testing on the physical iPad.
// It owns the signed XCTest runner cache and the named agent-device state, so a
// later agent never has to recover a generated path from repository tmp files.

import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

import { buildIosAgentRunner } from './ios-agent-runner.mjs'

const valueAfter = (args, name) => {
	const direct = args.find(argument => argument.startsWith(`${name}=`))
	if (direct) {
		return direct.slice(name.length + 1)
	}
	const index = args.indexOf(name)
	return index === -1 ? null : args[index + 1]
}

const removeOption = (args, name) => {
	const next = []
	for (let index = 0; index < args.length; index++) {
		const argument = args[index]
		if (argument === name) {
			index += 1
			continue
		}
		if (argument.startsWith(`${name}=`)) {
			continue
		}
		next.push(argument)
	}
	return next
}

const args = process.argv.slice(2)
const command = args[0]
if (!command) {
	console.error('Usage: npm run device:ipad -- open|snapshot|press|click|fill|scroll|screenshot|close [agent-device arguments]')
	process.exit(2)
}

const session = valueAfter(args, '--session') || 'bahnsparer-ipad'
const stateDirectory = process.env.AGENT_DEVICE_STATE_DIR ||
	resolve(homedir(), 'Library', 'Caches', 'Bahnsparer', 'agent-device-state')
const environment = {
	...process.env,
	AGENT_DEVICE_SESSION: session,
	AGENT_DEVICE_STATE_DIR: stateDirectory,
	AGENT_DEVICE_IOS_BUNDLE_ID: process.env.AGENT_DEVICE_IOS_BUNDLE_ID ||
		'de.bahnsparer.agentdevice.runner',
}

const run = (commandArgs, timeout = 60_000) => execFileSync('agent-device', commandArgs, {
	stdio: 'inherit',
	timeout,
	env: environment,
})

if (command !== 'open') {
	run(removeOption(args, '--session'))
	process.exit(0)
}

const requestedDevice = valueAfter(args, '--device') || 'iPad von Max'
const target = valueAfter(args, '--target') || 'de.bahnsparer.app'
const discovery = JSON.parse(execFileSync('agent-device', ['devices', '--json'], {
	encoding: 'utf8',
	timeout: 30_000,
	env: environment,
}))
const devices = discovery.data?.devices ?? discovery.devices ?? discovery
const device = devices.find(candidate =>
	candidate.platform === 'ios' && candidate.kind === 'device' && candidate.booted &&
	(candidate.name === requestedDevice || candidate.id === requestedDevice))
if (!device) {
	console.error(`No connected physical iOS device matches ${requestedDevice}.`)
	process.exit(1)
}

const xctestrun = buildIosAgentRunner()
run([
	'prepare', 'ios-runner', '--platform', 'ios', '--udid', device.id,
	'--timeout', '180000', '--ios-xctestrun-file', xctestrun,
], 210_000)

const passthrough = removeOption(removeOption(removeOption(args.slice(1), '--session'), '--device'), '--target')
run([
	'open', target, '--platform', 'ios', '--udid', device.id,
	'--ios-xctestrun-file', xctestrun, '--foreground', ...passthrough,
], 120_000)
