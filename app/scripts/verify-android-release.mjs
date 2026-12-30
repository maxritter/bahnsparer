#!/usr/bin/env node

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { archiveEntries, archiveEntry, run } from './verify-android-release-archive.mjs'
import { nativeLibrariesFromRuntimeAar, verifyNativeLibraries } from './verify-android-release-native.mjs'
import {
	PACKAGE_NAME,
	PLAY_REVIEW_PLUGIN_CLASSPATH,
	findForbiddenDirectApkClasses,
	findMissingRuntimeClasses,
	hasCompletedActivityStart,
	hasPlayReviewSupport,
	hasStartupFailure,
	parseDefinedClasses,
	parseDexdumpClasses,
	parseJarClasses,
	parseKernelPageSize,
	parseProcessPid,
	retryTransientCommand,
	supportsExitInfoClear,
} from './verify-android-release-parse.mjs'

export {
	PLAY_REVIEW_PLUGIN_CLASSPATH,
	findForbiddenDirectApkClasses,
	findMissingRuntimeClasses,
	findNativeClassReferences,
	hasCompletedActivityStart,
	hasPlayReviewSupport,
	hasStartupFailure,
	parseDefinedClasses,
	parseDexdumpClasses,
	parseJarClasses,
	parseJavaNativeSymbols,
	parseKernelPageSize,
	parseNeededLibraries,
	parseProcessPid,
	readElfIdentity,
	readElfLoadAlignments,
	retryTransientCommand,
	supportsExitInfoClear,
} from './verify-android-release-parse.mjs'

const RELEASE_APK = 'Release APK'
const RELEASE_AAB = 'Release AAB'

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
	if (!value) {
		throw new Error(`Missing --${name}`)
	}
	return value
}

function classesFromApk(apkanalyzer, apkPath) {
	return parseDefinedClasses(run(apkanalyzer, ['dex', 'packages', '--defined-only', apkPath]))
}

function classesFromAab(dexdump, aabPath) {
	const dexEntries = archiveEntries(aabPath).filter((entry) => /^base\/dex\/classes\d*\.dex$/.test(entry))
	if (dexEntries.length === 0) {
		throw new Error(`${RELEASE_AAB} contains no base DEX files`)
	}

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
		if (classes.size === 0) {
			throw new Error('Runtime AAR classes.jar contains no classes')
		}
		return classes
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
}

/** The Capacitor plugin classpaths the artifact declares in capacitor.plugins.json. */
function declaredPluginClasspaths(archivePath, isAab) {
	const path = isAab ? 'base/assets/capacitor.plugins.json' : 'assets/capacitor.plugins.json'
	const plugins = JSON.parse(archiveEntry(archivePath, path).toString('utf8'))
	if (!Array.isArray(plugins) || plugins.length === 0) {
		throw new Error(`${path} is not a plugin array`)
	}
	if (plugins.some((plugin) => typeof plugin.classpath !== 'string' || !plugin.classpath)) {
		throw new Error(`${path} contains a plugin without a classpath`)
	}
	return plugins.map((plugin) => plugin.classpath)
}

function verifyDeclaredPluginClasspaths(archivePath, classes, artifactName, isAab) {
	const declared = declaredPluginClasspaths(archivePath, isAab)
	const missing = declared.filter((classpath) => !classes.has(classpath))
	if (missing.length > 0) {
		throw new Error(`${artifactName} declares missing Capacitor plugins:\n${missing.join('\n')}`)
	}
	return declared
}

function verifyDirectApkFreeOfPlayServices(archivePath, classes, declaredClasspaths, apkanalyzer) {
	const forbiddenClasses = findForbiddenDirectApkClasses(classes)
	if (forbiddenClasses.length > 0) {
		throw new Error(
			`${RELEASE_APK} must not bundle Google Play Services or Play Review classes:\n${forbiddenClasses.join('\n')}`,
		)
	}
	if (declaredClasspaths.includes(PLAY_REVIEW_PLUGIN_CLASSPATH)) {
		throw new Error(
			`${RELEASE_APK} capacitor.plugins.json must not declare ${PLAY_REVIEW_PLUGIN_CLASSPATH}`,
		)
	}
	const manifestXml = run(apkanalyzer, ['manifest', 'print', archivePath])
	if (/com\.google\.android\.(?:gms|play)\b/.test(manifestXml)) {
		throw new Error(
			`${RELEASE_APK} AndroidManifest.xml must not reference com.google.android.gms or com.google.android.play`,
		)
	}
}

function verifyPlayAabIncludesReview(classes, declaredClasspaths) {
	if (!declaredClasspaths.includes(PLAY_REVIEW_PLUGIN_CLASSPATH)) {
		throw new Error(
			`${RELEASE_AAB} capacitor.plugins.json is missing ${PLAY_REVIEW_PLUGIN_CLASSPATH}`,
		)
	}
	if (!hasPlayReviewSupport(classes)) {
		throw new Error(
			`${RELEASE_AAB} is missing Play In-App Review classes (${PLAY_REVIEW_PLUGIN_CLASSPATH} / com.google.android.play.core.*)`,
		)
	}
}

function verifyRuntimeClassParity(referenceClasses, releaseClasses, artifactName) {
	const missing = findMissingRuntimeClasses(referenceClasses, releaseClasses)
	if (missing.length > 0) {
		throw new Error(`${artifactName} stripped runtime classes:\n${missing.join('\n')}`)
	}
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
	if (!Number.isInteger(attempts) || attempts < 1) {
		throw new Error('--attempts must be a positive integer')
	}

	if (apkPath) {
		adb(serial, ['install', apkPath])
	}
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
		await wait(2000)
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
	const expectPlayReview = options.get('expect-play-review') === 'true'
	const releaseApk = requiredOption(options, 'release-apk')
	const releaseAab = requiredOption(options, 'release-aab')
	const runtimeClasses = classesFromRuntimeAar(runtimeAar)
	const referenceClasses = referenceApk
		? new Set([...classesFromApk(apkanalyzer, referenceApk), ...runtimeClasses])
		: runtimeClasses
	const releaseApkClasses = classesFromApk(apkanalyzer, releaseApk)
	const releaseAabClasses = classesFromAab(dexdump, releaseAab)
	const requiredLibraries = nativeLibrariesFromRuntimeAar(runtimeAar)

	verifyRuntimeClassParity(referenceClasses, releaseApkClasses, RELEASE_APK)
	verifyRuntimeClassParity(referenceClasses, releaseAabClasses, RELEASE_AAB)
	const apkDeclaredPlugins = verifyDeclaredPluginClasspaths(
		releaseApk,
		releaseApkClasses,
		RELEASE_APK,
		false,
	)
	const aabDeclaredPlugins = verifyDeclaredPluginClasspaths(
		releaseAab,
		releaseAabClasses,
		RELEASE_AAB,
		true,
	)
	verifyDirectApkFreeOfPlayServices(releaseApk, releaseApkClasses, apkDeclaredPlugins, apkanalyzer)
	if (expectPlayReview) {
		verifyPlayAabIncludesReview(releaseAabClasses, aabDeclaredPlugins)
	}
	verifyNativeLibraries(releaseApk, RELEASE_APK, requiredLibraries, objdump)
	verifyNativeLibraries(releaseAab, RELEASE_AAB, requiredLibraries, objdump)
	const classMode = referenceApk ? 'debug runtime parity' : 'runtime AAR contract'
	const playReviewSummary = expectPlayReview ? '; Play Review present in AAB' : ''
	process.stdout.write(
		`${classMode} ok: ${referenceClasses.size} reference classes; declared plugins present; direct APK GMS/Play-free${playReviewSummary}; all four ABIs aligned in APK and AAB\n`,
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
	try {
		await main()
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
		process.exitCode = 1
	}
}
