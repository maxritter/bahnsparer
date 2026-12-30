// Pure parsers for verify-android-release.mjs: tool output, process lists and
// ELF headers. Re-exported by verify-android-release.mjs.

import { setTimeout as wait } from 'node:timers/promises'

export const PACKAGE_NAME = 'de.bahnsparer.app'
export const PLAY_REVIEW_PLUGIN_CLASSPATH = 'com.getcapacitor.community.inappreview.InAppReviewPlugin'
const RUNTIME_PREFIXES = [
	'com.capacitorjs.plugins.',
	'com.getcapacitor.',
	'de.bahnsparer.app.',
	'io.ionic.',
]
const FORBIDDEN_DIRECT_APK_PREFIXES = [
	'com.google.android.gms.',
	'com.google.android.play.',
	'com.getcapacitor.community.inappreview.',
]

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
		output
			.split('\n')
			.map((line) => line.trimStart().match(/^Class descriptor\s+: 'L([^']+);'$/)?.[1])
			.filter(Boolean)
			.map((descriptor) => descriptor.replaceAll('/', '.')),
	)
}

/** Return the package PID from Android's toolbox/toybox `ps` output. */
export function parseProcessPid(output, packageName = PACKAGE_NAME) {
	const lines = output
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
	if (lines.length < 2) {
		return ''
	}

	const header = lines[0].split(/\s+/)
	const pidIndex = header.indexOf('PID')
	if (pidIndex < 0) {
		return ''
	}

	const columns = lines
		.slice(1)
		.map((line) => line.split(/\s+/))
		.find((row) => row.at(-1) === packageName)
	return columns?.[pidIndex] ?? ''
}

/**
 * Android 7's software-rendered CI emulator can return `Status: timeout` after
 * it has already completed the requested MainActivity launch. Treat that as a
 * completed launch only when ActivityManager names the exact activity and
 * prints its terminal `Complete` marker. The following PID and crash-buffer
 * checks remain authoritative, so an app that actually died still fails.
 */
export function hasCompletedActivityStart(output, packageName = PACKAGE_NAME) {
	if (/^Status: ok$/m.test(output)) {
		return true
	}
	if (!/^Status: timeout$/m.test(output)) {
		return false
	}
	const escapedPackage = packageName.replaceAll('.', String.raw`\.`)
	return (
		new RegExp(String.raw`^Activity: ${escapedPackage}/\.MainActivity$`, 'm').test(output) &&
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
		/reason=[456] \((CRASH|APP CRASH|ANR)/.test(exitInfo) ||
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
			if (attempt === attempts) {
				throw error
			}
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

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46]
const ELF_VARIANTS = new Set([1, 2])

/** Throws unless the buffer is at least `minimumLength` bytes and starts with the ELF magic. */
const assertElfHeader = (binary, minimumLength) => {
	const hasMagic = ELF_MAGIC.every((byte, index) => binary[index] === byte)
	if (binary.length < minimumLength || !hasMagic) {
		throw new Error('Native library is not a valid ELF file')
	}
}

const unsupportedFormat = () => new Error('Native library has an unsupported ELF format')

/** Read the ELF class and e_machine architecture identifier. */
export function readElfIdentity(binary) {
	assertElfHeader(binary, 20)
	const dataEncoding = binary[5]
	if (!ELF_VARIANTS.has(dataEncoding)) {
		throw unsupportedFormat()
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

/** Return Google Play Services, Play Core or Play Review classes found in a direct APK. */
export function findForbiddenDirectApkClasses(classes) {
	return [...classes]
		.filter((className) =>
			FORBIDDEN_DIRECT_APK_PREFIXES.some((prefix) => className.startsWith(prefix)),
		)
		.sort()
}

/**
 * True when a Play Store artifact retains the native In-App Review plugin and
 * Play Review runtime bridge. R8 obfuscates `com.google.android.play.core.review.*`
 * in release AABs while keeping `PlayCoreDialogWrapperActivity` from the merged manifest.
 */
export function hasPlayReviewSupport(classes) {
	return (
		classes.has(PLAY_REVIEW_PLUGIN_CLASSPATH) &&
		[...classes].some(
			(className) =>
				className.startsWith('com.google.android.play.core.review.') ||
				className === 'com.google.android.play.core.common.PlayCoreDialogWrapperActivity',
		)
	)
}

/**
 * Where the program header table is described, per ELF class (1 = 32-bit,
 * 2 = 64-bit), and where p_align sits inside one entry.
 */
const PROGRAM_HEADER_LAYOUT = new Map([
	[1, { tableOffsetAt: 28, entrySizeAt: 42, countAt: 44, alignmentOffset: 28, minimumEntrySize: 32 }],
	[2, { tableOffsetAt: 32, entrySizeAt: 54, countAt: 56, alignmentOffset: 48, minimumEntrySize: 56 }],
])

/** Fixed-width readers in the binary's byte order; `readWord` is the class's address size. */
const elfReader = (binary, littleEndian, is64Bit) => {
	const readUInt32 = (offset) =>
		littleEndian ? binary.readUInt32LE(offset) : binary.readUInt32BE(offset)
	const readUInt64 = (offset) =>
		Number(littleEndian ? binary.readBigUInt64LE(offset) : binary.readBigUInt64BE(offset))
	return {
		readUInt16: (offset) =>
			littleEndian ? binary.readUInt16LE(offset) : binary.readUInt16BE(offset),
		readUInt32,
		readWord: is64Bit ? readUInt64 : readUInt32,
	}
}

/** Read PT_LOAD alignment values from a little- or big-endian ELF binary. */
export function readElfLoadAlignments(binary) {
	assertElfHeader(binary, 52)

	const elfClass = binary[4]
	const dataEncoding = binary[5]
	if (!ELF_VARIANTS.has(elfClass) || !ELF_VARIANTS.has(dataEncoding)) {
		throw unsupportedFormat()
	}

	const layout = PROGRAM_HEADER_LAYOUT.get(elfClass)
	const { readUInt16, readUInt32, readWord } = elfReader(binary, dataEncoding === 1, elfClass === 2)
	const programHeaderOffset = readWord(layout.tableOffsetAt)
	const programHeaderEntrySize = readUInt16(layout.entrySizeAt)
	const programHeaderCount = readUInt16(layout.countAt)

	if (programHeaderEntrySize < layout.minimumEntrySize) {
		throw new Error('Native library has a truncated ELF program header')
	}

	const alignments = []
	for (let index = 0; index < programHeaderCount; index += 1) {
		const entryOffset = programHeaderOffset + index * programHeaderEntrySize
		if (entryOffset + programHeaderEntrySize > binary.length) {
			throw new Error('Native library has a program header outside the ELF file')
		}
		if (readUInt32(entryOffset) === 1) {
			alignments.push(readWord(entryOffset + layout.alignmentOffset))
		}
	}

	if (alignments.length === 0) {
		throw new Error('Native library has no PT_LOAD segments')
	}
	return alignments
}
