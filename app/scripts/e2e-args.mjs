// Command-line parsing for e2e.mjs. Pure: it touches no device or file.

import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_APP_ID = 'de.bahnsparer.app'
const DEV_APP_ID = 'de.bahnsparer.app.dev'
const DEFAULT_OUTPUT = join(APP, '..', 'tmp', 'maestro')
const ANDROID = 'android'
const IOS = 'ios'
const EMULATOR = 'emulator'

const PLATFORM_TARGETS = {
	[ANDROID]: [EMULATOR, 'device'],
	[IOS]: ['simulator'],
}
const SETS = new Set(['offline', 'network', 'all'])

/** Boolean switches and the parsed key each one sets. */
const FLAGS = {
	'--list': 'list',
	'--allow-clear-state': 'allowClearState',
	'--analyze': 'analyze',
}

/** Options that take a value, and whether the value is a path relative to cwd. */
const VALUE_OPTIONS = {
	'--platform': { key: 'platform' },
	'--target': { key: 'target' },
	'--set': { key: 'set' },
	'--device': { key: 'device' },
	'--app-id': { key: 'appId' },
	'--app-file': { key: 'appFile', path: true },
	'--out': { key: 'out', path: true },
}

const optionValue = (argv, index, name) => {
	const value = argv[index + 1]
	if (!value || value.startsWith('--')) {
		throw new Error(`${name} needs a value.`)
	}
	return value
}

/** Validate that a platform/target pair represents one supported lane. */
export const validatePlatformTarget = (platform, target) => {
	if (!Object.hasOwn(PLATFORM_TARGETS, platform)) {
		throw new Error(`--platform must be "android" or "ios", got "${platform}"`)
	}
	const allowed = PLATFORM_TARGETS[platform]
	if (!allowed.includes(target)) {
		const choices = allowed.map(value => `"${value}"`).join(' or ')
		throw new Error(`--target for ${platform} must be ${choices}, got "${target}"`)
	}
}

/** `--name=value` split at the first `=`, or null when the argument is not a known option. */
const inlineOption = arg => {
	const separator = arg.indexOf('=')
	if (separator === -1) {
		return null
	}
	const name = arg.slice(0, separator)
	return Object.hasOwn(VALUE_OPTIONS, name) ? { name, value: arg.slice(separator + 1) } : null
}

const defaultAppId = parsed => parsed.platform === ANDROID && parsed.target === EMULATOR
	? DEV_APP_ID
	: DEFAULT_APP_ID

const validateAppFile = parsed => {
	if (!parsed.appFile) {
		return
	}
	if (parsed.platform === ANDROID && parsed.target === 'device') {
		throw new Error('--app-file installs only on disposable virtual targets; it is refused for a physical Android device.')
	}
	const wantedExtension = parsed.platform === ANDROID ? '.apk' : '.app'
	if (extname(parsed.appFile).toLowerCase() !== wantedExtension) {
		throw new Error(`--app-file for ${parsed.platform} must be a ${wantedExtension} artifact.`)
	}
}

/** Parse runner arguments without touching devices or the filesystem. */
export const parseArgs = (argv, cwd = process.cwd()) => {
	const parsed = {
		platform: ANDROID,
		target: null,
		set: 'offline',
		device: null,
		appId: DEFAULT_APP_ID,
		appFile: null,
		out: DEFAULT_OUTPUT,
		allowClearState: false,
		analyze: false,
		list: false,
	}
	const explicit = new Set()
	const assign = (name, value) => {
		const { key, path } = VALUE_OPTIONS[name]
		parsed[key] = path ? resolve(cwd, value) : value
		explicit.add(key)
	}

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i]
		const inline = inlineOption(arg)
		if (Object.hasOwn(FLAGS, arg)) {
			parsed[FLAGS[arg]] = true
		} else if (Object.hasOwn(VALUE_OPTIONS, arg)) {
			assign(arg, optionValue(argv, i++, arg))
		} else if (inline) {
			assign(inline.name, inline.value)
		} else {
			throw new Error(`Unknown argument: ${arg}`)
		}
	}

	parsed.target ??= parsed.platform === IOS ? 'simulator' : EMULATOR
	validatePlatformTarget(parsed.platform, parsed.target)
	if (!explicit.has('appId')) {
		parsed.appId = defaultAppId(parsed)
	}
	if (!SETS.has(parsed.set)) {
		throw new Error(`--set must be "offline", "network" or "all", got "${parsed.set}"`)
	}
	if (!parsed.appId.trim()) {
		throw new Error('--app-id must not be empty.')
	}
	validateAppFile(parsed)

	return parsed
}
