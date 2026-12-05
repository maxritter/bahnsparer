#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const MAX_COMMAND_OUTPUT = 256 * 1024 * 1024
const PACKAGE_NAME = 'de.bahnsparer.app'
const RUNTIME_PREFIXES = [
	'com.capacitorjs.plugins.',
	'com.getcapacitor.',
	'de.bahnsparer.app.',
	'io.ionic.',
]
const EXPECTED_ABI_ALIGNMENTS = new Map([
	['arm64-v8a', 16 * 1024],
	['armeabi-v7a', 4 * 1024],
	['x86', 4 * 1024],
	['x86_64', 16 * 1024],
])
const EXPECTED_ABI_IDENTITIES = new Map([
	['arm64-v8a', { elfClass: 2, machine: 183 }],
	['armeabi-v7a', { elfClass: 1, machine: 40 }],
	['x86', { elfClass: 1, machine: 3 }],
	['x86_64', { elfClass: 2, machine: 62 }],
])
const ANDROID_SYSTEM_LIBRARIES = new Set([
	'libandroid.so',
	'libc.so',
	'libdl.so',
	'liblog.so',
	'libm.so',
])

/** Parse class names from `apkanalyzer dex packages --defined-only`. */
export function parseDefinedClasses(output) {
	return new Set(
		output
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => line.startsWith('C '))
			.map((line) => line.split(/\s+/).at(-1))
			.filter(Boolean),
	)
}

/** Parse class descriptors from `dexdump -l plain`. */
export function parseDexdumpClasses(output) {
	return new Set(
		[...output.matchAll(/^\s*Class descriptor\s+: 'L([^']+);'$/gm)].map((match) =>
			match[1].replaceAll('/', '.'),
		),
	)
}

/** Return the package PID from Android's toolbox/toybox `ps` output. */
export function parseProcessPid(output, packageName = PACKAGE_NAME) {
	const lines = output
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
	if (lines.length < 2) return ''

	const header = lines[0].split(/\s+/)
	const pidIndex = header.indexOf('PID')
	if (pidIndex < 0) return ''

	for (const line of lines.slice(1)) {
		const columns = line.split(/\s+/)
		if (columns.at(-1) === packageName) return columns[pidIndex] ?? ''
	}
	return ''
}

/**
 * Android 7's software-rendered CI emulator can return `Status: timeout` after
 * it has already completed the requested MainActivity launch. Treat that as a
 * completed launch only when ActivityManager names the exact activity and
 * prints its terminal `Complete` marker. The following PID and crash-buffer
 * checks remain authoritative, so an app that actually died still fails.
 */
export function hasCompletedActivityStart(output, packageName = PACKAGE_NAME) {
	if (/^Status: ok$/m.test(output)) return true
	if (!/^Status: timeout$/m.test(output)) return false
	return (
		new RegExp(`^Activity: ${packageName.replaceAll('.', '\\.')}/\\.MainActivity$`, 'm').test(output) &&
		/^Complete$/m.test(output)
	)
}

/** Convert JAR class entries to Java binary names. */
export function parseJarClasses(entries) {
	return new Set(
		entries
			.filter((entry) => entry.endsWith('.class'))
			.map((entry) => entry.slice(0, -'.class'.length).replaceAll('/', '.')),
	)
}

/** Detect fatal startup evidence even if Android restarted the process. */
export function hasStartupFailure({ crashLog, exitInfo, startupLog }, packageName = PACKAGE_NAME) {
	return (
		crashLog.includes(packageName) ||
		/reason=(4|5|6) \((CRASH|APP CRASH|ANR)/.test(exitInfo) ||
		/(Error loading plugins|Unable to load plugin instance|PluginLoadException)/.test(startupLog)
	)
}

/** ApplicationExitInfo exists from Android 11 and persists across package replacement. */
export function supportsExitInfoClear(apiLevel) {
	const parsed = Number(apiLevel)
	return Number.isInteger(parsed) && parsed >= 30
}

/** Retry a transient evidence read, but preserve the final failure verbatim. */
export async function retryTransientCommand({
	runCommand,
	attempts = 3,
	delayMs = 250,
	pause = wait,
}) {
	if (!Number.isInteger(attempts) || attempts < 1) {
		throw new Error('retry attempts must be a positive integer')
	}
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			return await runCommand()
		} catch (error) {
			if (attempt === attempts) throw error
			await pause(delayMs)
		}
	}
}

/** Convert Linux smaps page-size metadata to bytes for pre-getconf Android. */
export function parseKernelPageSize(output) {
	const match = output.match(/^KernelPageSize:\s+(\d+)\s+kB$/m)
	return match ? String(Number(match[1]) * 1024) : ''
}

/** Parse Java JNI entry points from `objdump -T`. */
export function parseJavaNativeSymbols(output) {
	return new Set(
		output
			.split('\n')
			.map((line) => line.trim().split(/\s+/).at(-1))
			.filter((symbol) => symbol?.startsWith('Java_')),
	)
}

/** Parse shared-library dependencies from `objdump -p`. */
export function parseNeededLibraries(output) {
	return new Set(
		output
			.split('\n')
			.map((line) => line.match(/^\s*NEEDED\s+(\S+)\s*$/)?.[1])
			.filter(Boolean),
	)
}

/** Find Java class paths passed by the native bridge to JNI FindClass. */
export function findNativeClassReferences(binary) {
	return new Set(
		binary
			.toString('latin1')
			.match(/(?:io\/ionic\/android_js_engine|capacitor_api)\/[A-Za-z0-9_$/]+/g) ?? [],
	)
}

/** Read the ELF class and e_machine architecture identifier. */
export function readElfIdentity(binary) {
	if (
		binary.length < 20 ||
		binary[0] !== 0x7f ||
		binary[1] !== 0x45 ||
		binary[2] !== 0x4c ||
		binary[3] !== 0x46
	) {
		throw new Error('Native library is not a valid ELF file')
	}
	const dataEncoding = binary[5]
	if (![1, 2].includes(dataEncoding)) {
		throw new Error('Native library has an unsupported ELF format')
	}
	return {
		elfClass: binary[4],
		machine: dataEncoding === 1 ? binary.readUInt16LE(18) : binary.readUInt16BE(18),
	}
}

/** Return app and Capacitor runtime classes absent from a release artifact. */
export function findMissingRuntimeClasses(referenceClasses, releaseClasses) {
	return [...referenceClasses]
		.filter((className) => RUNTIME_PREFIXES.some((prefix) => className.startsWith(prefix)))
		.filter((className) => !releaseClasses.has(className))
		.sort()
}

/** Read PT_LOAD alignment values from a little- or big-endian ELF binary. */
export function readElfLoadAlignments(binary) {
	if (
		binary.length < 52 ||
		binary[0] !== 0x7f ||
		binary[1] !== 0x45 ||
		binary[2] !== 0x4c ||
		binary[3] !== 0x46
	) {
		throw new Error('Native library is not a valid ELF file')
	}

	const elfClass = binary[4]
	const dataEncoding = binary[5]
	if (![1, 2].includes(elfClass) || ![1, 2].includes(dataEncoding)) {
		throw new Error('Native library has an unsupported ELF format')
	}

	const littleEndian = dataEncoding === 1
	const readUInt16 = (offset) =>
		littleEndian ? binary.readUInt16LE(offset) : binary.readUInt16BE(offset)
	const readUInt32 = (offset) =>
		littleEndian ? binary.readUInt32LE(offset) : binary.readUInt32BE(offset)
	const readUInt64 = (offset) =>
		Number(littleEndian ? binary.readBigUInt64LE(offset) : binary.readBigUInt64BE(offset))

	const is64Bit = elfClass === 2
	const programHeaderOffset = is64Bit ? readUInt64(32) : readUInt32(28)
	const programHeaderEntrySize = readUInt16(is64Bit ? 54 : 42)
	const programHeaderCount = readUInt16(is64Bit ? 56 : 44)
	const alignmentOffset = is64Bit ? 48 : 28
	const minimumEntrySize = is64Bit ? 56 : 32

	if (programHeaderEntrySize < minimumEntrySize) {
		throw new Error('Native library has a truncated ELF program header')
	}

	const alignments = []
	for (let index = 0; index < programHeaderCount; index += 1) {
		const entryOffset = programHeaderOffset + index * programHeaderEntrySize
		if (entryOffset + programHeaderEntrySize > binary.length) {
			throw new Error('Native library has a program header outside the ELF file')
		}
		if (readUInt32(entryOffset) !== 1) continue
		alignments.push(
			is64Bit ? readUInt64(entryOffset + alignmentOffset) : readUInt32(entryOffset + alignmentOffset),
		)
	}

	if (alignments.length === 0) {
		throw new Error('Native library has no PT_LOAD segments')
	}
	return alignments
}

function run(command, args, options = {}) {
	return execFileSync(command, args, {
		encoding: options.binary ? null : 'utf8',
		maxBuffer: MAX_COMMAND_OUTPUT,
		stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
	})
}

function parseArguments(argv) {
	const [command, ...tokens] = argv
	const options = new Map()
	for (let index = 0; index < tokens.length; index += 2) {
		const name = tokens[index]
		const value = tokens[index + 1]
		if (!name?.startsWith('--') || value === undefined) {
			throw new Error(`Invalid argument near ${name ?? '<end>'}`)
		}
		options.set(name.slice(2), value)
	}
	return { command, options }
}

function requiredOption(options, name) {
	const value = options.get(name)
	if (!value) throw new Error(`Missing --${name}`)
	return value
}

function archiveEntries(archivePath) {
	return run('unzip', ['-Z1', archivePath])
		.split('\n')
		.map((entry) => entry.trim())
		.filter(Boolean)
}

function archiveEntry(archivePath, entry) {
	return run('unzip', ['-p', archivePath, entry], { binary: true })
}

function classesFromApk(apkanalyzer, apkPath) {
	return parseDefinedClasses(run(apkanalyzer, ['dex', 'packages', '--defined-only', apkPath]))
}

function classesFromAab(dexdump, aabPath) {
	const dexEntries = archiveEntries(aabPath).filter((entry) => /^base\/dex\/classes\d*\.dex$/.test(entry))
	if (dexEntries.length === 0) throw new Error('Release AAB contains no base DEX files')

	const extractionRoot = mkdtempSync(join(tmpdir(), 'bahnsparer-aab-dex-'))
	try {
		const classes = new Set()
		for (const entry of dexEntries) {
			const dexPath = join(extractionRoot, basename(entry))
			writeFileSync(dexPath, archiveEntry(aabPath, entry))
			for (const className of parseDexdumpClasses(run(dexdump, ['-l', 'plain', dexPath]))) {
				classes.add(className)
			}
		}
		return classes
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
}

function classesFromRuntimeAar(aarPath) {
	const extractionRoot = mkdtempSync(join(tmpdir(), 'bahnsparer-runtime-aar-'))
	try {
		const jarPath = join(extractionRoot, 'classes.jar')
		writeFileSync(jarPath, archiveEntry(aarPath, 'classes.jar'))
		const classes = parseJarClasses(archiveEntries(jarPath))
		if (classes.size === 0) throw new Error('Runtime AAR classes.jar contains no classes')
		return classes
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
}

function nativeLibrariesFromRuntimeAar(aarPath) {
	const libraries = new Map()
	for (const entry of archiveEntries(aarPath)) {
		const match = entry.match(/^jni\/([^/]+)\/([^/]+\.so)$/)
		if (!match) continue
		const [, abi, name] = match
		if (!libraries.has(abi)) libraries.set(abi, new Set())
		libraries.get(abi).add(name)
	}
	const actualAbis = [...libraries.keys()].sort()
	const expectedAbis = [...EXPECTED_ABI_ALIGNMENTS.keys()].sort()
	if (actualAbis.join('\n') !== expectedAbis.join('\n')) {
		throw new Error(
			`Runtime AAR ABI set changed: expected ${expectedAbis.join(', ')}, found ${actualAbis.join(', ')}`,
		)
	}
	return libraries
}

function declaredPluginClasspaths(archivePath, isAab) {
	const path = isAab ? 'base/assets/capacitor.plugins.json' : 'assets/capacitor.plugins.json'
	const plugins = JSON.parse(archiveEntry(archivePath, path).toString('utf8'))
	if (!Array.isArray(plugins) || plugins.length === 0) throw new Error(`${path} is not a plugin array`)
	if (plugins.some((plugin) => typeof plugin.classpath !== 'string' || !plugin.classpath)) {
		throw new Error(`${path} contains a plugin without a classpath`)
	}
	return plugins.map((plugin) => plugin.classpath)
}

function verifyDeclaredPluginClasspaths(archivePath, classes, artifactName, isAab) {
	const missing = declaredPluginClasspaths(archivePath, isAab).filter(
		(classpath) => !classes.has(classpath),
	)
	if (missing.length > 0) {
		throw new Error(`${artifactName} declares missing Capacitor plugins:\n${missing.join('\n')}`)
	}
}

function verifyRuntimeClassParity(referenceClasses, releaseClasses, artifactName) {
	const missing = findMissingRuntimeClasses(referenceClasses, releaseClasses)
	if (missing.length > 0) {
		throw new Error(`${artifactName} stripped runtime classes:\n${missing.join('\n')}`)
	}
}

function equalSets(left, right) {
	return left.size === right.size && [...left].every((value) => right.has(value))
}

function verifyNativeBridgeParity(archivePath, artifactName, byAbi, objdump) {
	const extractionRoot = mkdtempSync(join(tmpdir(), 'bahnsparer-native-bridge-'))
	try {
		let referenceSymbols = null
		let referenceClasses = null
		for (const abi of EXPECTED_ABI_ALIGNMENTS.keys()) {
			const bridgeEntry = byAbi
				.get(abi)
				.find((entry) => basename(entry) === 'libandroid_js_engine.so')
			if (!bridgeEntry) {
				throw new Error(`${artifactName} is missing ${abi}/libandroid_js_engine.so`)
			}

			const binary = archiveEntry(archivePath, bridgeEntry)
			const libraryPath = join(extractionRoot, `${abi}-libandroid_js_engine.so`)
			writeFileSync(libraryPath, binary)
			const symbols = parseJavaNativeSymbols(run(objdump, ['-T', libraryPath]))
			const classes = findNativeClassReferences(binary)
			if (symbols.size === 0 || classes.size === 0) {
				throw new Error(`${artifactName} ${abi} native bridge exposes no JNI contract`)
			}

			if (referenceSymbols === null) {
				referenceSymbols = symbols
				referenceClasses = classes
				continue
			}
			if (!equalSets(referenceSymbols, symbols) || !equalSets(referenceClasses, classes)) {
				throw new Error(`${artifactName} ${abi} native bridge differs from the other ABIs`)
			}
		}
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
}

function verifyNativeLibraries(archivePath, artifactName, requiredLibraries, objdump) {
	const libraryEntries = archiveEntries(archivePath).filter((entry) =>
		/^(?:base\/)?lib\/[^/]+\/[^/]+\.so$/.test(entry),
	)
	const byAbi = new Map()

	for (const entry of libraryEntries) {
		const match = entry.match(/^(?:base\/)?lib\/([^/]+)\//)
		if (!match) continue
		const abi = match[1]
		if (!byAbi.has(abi)) byAbi.set(abi, [])
		byAbi.get(abi).push(entry)
	}

	const actualAbis = [...byAbi.keys()].sort()
	const expectedAbis = [...EXPECTED_ABI_ALIGNMENTS.keys()].sort()
	if (actualAbis.join('\n') !== expectedAbis.join('\n')) {
		throw new Error(
			`${artifactName} ABI set changed: expected ${expectedAbis.join(', ')}, found ${actualAbis.join(', ')}`,
		)
	}

	const extractionRoot = mkdtempSync(join(tmpdir(), 'bahnsparer-native-libraries-'))
	try {
		for (const [abi, minimumAlignment] of EXPECTED_ABI_ALIGNMENTS) {
			const actualNames = new Set(byAbi.get(abi).map((entry) => basename(entry)))
			const missingNames = [...(requiredLibraries.get(abi) ?? [])].filter(
				(name) => !actualNames.has(name),
			)
			if (missingNames.length > 0) {
				throw new Error(
					`${artifactName} is missing ${abi} runtime libraries: ${missingNames.join(', ')}`,
				)
			}
			for (const entry of byAbi.get(abi)) {
				const binary = archiveEntry(archivePath, entry)
				const identity = readElfIdentity(binary)
				const expectedIdentity = EXPECTED_ABI_IDENTITIES.get(abi)
				if (
					identity.elfClass !== expectedIdentity.elfClass ||
					identity.machine !== expectedIdentity.machine
				) {
					throw new Error(
						`${artifactName} contains the wrong ELF architecture in ${entry}: class ${identity.elfClass}, machine ${identity.machine}`,
					)
				}
				const alignments = readElfLoadAlignments(binary)
				const unsafe = alignments.filter((alignment) => alignment < minimumAlignment)
				if (unsafe.length > 0) {
					throw new Error(
						`${artifactName} contains unsafe ELF alignment in ${entry}: ${alignments.join(', ')}`,
					)
				}

				const libraryPath = join(extractionRoot, `${abi}-${basename(entry)}`)
				writeFileSync(libraryPath, binary)
				const missingDependencies = [...parseNeededLibraries(run(objdump, ['-p', libraryPath]))]
					.filter((name) => !ANDROID_SYSTEM_LIBRARIES.has(name))
					.filter((name) => !actualNames.has(name))
				if (missingDependencies.length > 0) {
					throw new Error(
						`${artifactName} ${entry} has missing native dependencies: ${missingDependencies.join(', ')}`,
					)
				}
			}
		}
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
	verifyNativeBridgeParity(archivePath, artifactName, byAbi, objdump)
}

function adb(serial, args) {
	return run('adb', ['-s', serial, ...args])
}

async function collectCrashEvidence(serial) {
	const readLogcat = (args) =>
		retryTransientCommand({ runCommand: () => adb(serial, ['logcat', ...args]) })
	const crashLog = await readLogcat(['-b', 'crash', '-d', '-v', 'threadtime'])
	const startupLog = await readLogcat([
		'-b',
		'main',
		'-b',
		'system',
		'-d',
		'-v',
		'threadtime',
	])
	let exitInfo = ''
	try {
		exitInfo = adb(serial, ['shell', 'dumpsys', 'activity', 'exit-info', PACKAGE_NAME])
	} catch {
		// `exit-info` was added after Android 7; the crash log remains authoritative there.
	}
	return { crashLog, exitInfo, startupLog }
}

async function assertNoCrash(serial) {
	const { crashLog, exitInfo, startupLog } = await collectCrashEvidence(serial)
	if (hasStartupFailure({ crashLog, exitInfo, startupLog })) {
		throw new Error(`Release startup failed:\n${crashLog}\n${exitInfo}\n${startupLog}`)
	}
}

function findPid(serial) {
	try {
		return adb(serial, ['shell', 'pidof', PACKAGE_NAME]).trim()
	} catch {
		return parseProcessPid(adb(serial, ['shell', 'ps']))
	}
}

function findPageSize(serial) {
	try {
		return adb(serial, ['shell', 'getconf', 'PAGE_SIZE']).trim()
	} catch {
		return parseKernelPageSize(adb(serial, ['shell', 'cat', '/proc/self/smaps']))
	}
}

async function verifyStartup(options) {
	const installMode = options.get('install') ?? 'apk'
	if (!['apk', 'existing'].includes(installMode)) {
		throw new Error('--install must be apk or existing')
	}
	const apkPath = installMode === 'apk' ? requiredOption(options, 'apk') : null
	const serial = requiredOption(options, 'serial')
	const expectedApi = requiredOption(options, 'expected-api')
	const expectedAbi = requiredOption(options, 'expected-abi')
	const expectedPageSize = requiredOption(options, 'expected-page-size')
	const attempts = Number(options.get('attempts') ?? '10')

	const actualApi = adb(serial, ['shell', 'getprop', 'ro.build.version.sdk']).trim()
	const actualAbi = adb(serial, ['shell', 'getprop', 'ro.product.cpu.abi']).trim()
	const actualPageSize = findPageSize(serial)
	if (actualApi !== expectedApi || actualAbi !== expectedAbi || actualPageSize !== expectedPageSize) {
		throw new Error(
			`Wrong emulator target: API ${actualApi}, ABI ${actualAbi}, page size ${actualPageSize}`,
		)
	}
	if (!Number.isInteger(attempts) || attempts < 1) throw new Error('--attempts must be a positive integer')

	if (apkPath) adb(serial, ['install', apkPath])
	// Unlike logcat, ApplicationExitInfo survives an in-place upgrade. Clear it
	// after the target APK is installed so a late crash from the previously
	// public build cannot be attributed to the release candidate.
	if (supportsExitInfoClear(actualApi)) {
		adb(serial, ['shell', 'cmd', 'activity', 'clear-exit-info', PACKAGE_NAME])
	}
	adb(serial, ['logcat', '-b', 'main', '-b', 'system', '-b', 'crash', '-c'])
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		adb(serial, ['shell', 'am', 'force-stop', PACKAGE_NAME])
		const start = adb(serial, ['shell', 'am', 'start', '-W', '-n', `${PACKAGE_NAME}/.MainActivity`])
		if (!hasCompletedActivityStart(start)) {
			throw new Error(`Cold start ${attempt} did not complete:\n${start}`)
		}
		await wait(2_000)
		const pid = findPid(serial)
		if (!pid) {
			const { crashLog, exitInfo, startupLog } = await collectCrashEvidence(serial)
			throw new Error(
				`Process died after cold start ${attempt}:\n${crashLog}\n${exitInfo}\n${startupLog}`,
			)
		}
		await assertNoCrash(serial)
		process.stdout.write(`cold start ${attempt}/${attempts} ok (pid ${pid})\n`)
	}
}

function verifyClasses(options) {
	const apkanalyzer = requiredOption(options, 'apkanalyzer')
	const dexdump = requiredOption(options, 'dexdump')
	const objdump = requiredOption(options, 'objdump')
	const runtimeAar = requiredOption(options, 'runtime-aar')
	const referenceApk = options.get('reference-apk')
	const releaseApk = requiredOption(options, 'release-apk')
	const releaseAab = requiredOption(options, 'release-aab')
	const runtimeClasses = classesFromRuntimeAar(runtimeAar)
	const referenceClasses = referenceApk
		? new Set([...classesFromApk(apkanalyzer, referenceApk), ...runtimeClasses])
		: runtimeClasses
	const releaseApkClasses = classesFromApk(apkanalyzer, releaseApk)
	const releaseAabClasses = classesFromAab(dexdump, releaseAab)
	const requiredLibraries = nativeLibrariesFromRuntimeAar(runtimeAar)

	verifyRuntimeClassParity(referenceClasses, releaseApkClasses, 'Release APK')
	verifyRuntimeClassParity(referenceClasses, releaseAabClasses, 'Release AAB')
	verifyDeclaredPluginClasspaths(releaseApk, releaseApkClasses, 'Release APK', false)
	verifyDeclaredPluginClasspaths(releaseAab, releaseAabClasses, 'Release AAB', true)
	verifyNativeLibraries(releaseApk, 'Release APK', requiredLibraries, objdump)
	verifyNativeLibraries(releaseAab, 'Release AAB', requiredLibraries, objdump)
	const classMode = referenceApk ? 'debug runtime parity' : 'runtime AAR contract'
	process.stdout.write(
		`${classMode} ok: ${referenceClasses.size} reference classes; declared plugins present; all four ABIs aligned in APK and AAB\n`,
	)
}

async function main() {
	const { command, options } = parseArguments(process.argv.slice(2))
	if (command === 'classes') {
		verifyClasses(options)
		return
	}
	if (command === 'startup') {
		await verifyStartup(options)
		return
	}
	throw new Error('Usage: verify-android-release.mjs classes|startup [options]')
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
	main().catch((error) => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
		process.exitCode = 1
	})
}
