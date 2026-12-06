// Command and archive helpers shared by verify-android-release.mjs and its
// native-library checks.

import { execFileSync } from 'node:child_process'

const MAX_COMMAND_OUTPUT = 256 * 1024 * 1024

export function run(command, args, options = {}) {
	return execFileSync(command, args, {
		encoding: options.binary ? null : 'utf8',
		maxBuffer: MAX_COMMAND_OUTPUT,
		stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
	})
}

export function archiveEntries(archivePath) {
	return run('unzip', ['-Z1', archivePath])
		.split('\n')
		.map((entry) => entry.trim())
		.filter(Boolean)
}

export function archiveEntry(archivePath, entry) {
	return run('unzip', ['-p', archivePath, entry], { binary: true })
}
