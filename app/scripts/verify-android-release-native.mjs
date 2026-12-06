// Native-library checks for verify-android-release.mjs: the ABI set, ELF
// identity and 16 KB alignment, dependencies and JNI bridge parity.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { archiveEntries, archiveEntry, run } from './verify-android-release-archive.mjs'
import {
	findNativeClassReferences,
	parseJavaNativeSymbols,
	parseNeededLibraries,
	readElfIdentity,
	readElfLoadAlignments,
} from './verify-android-release-parse.mjs'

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

/** Groups `items` by the key `keyOf` returns, skipping items it returns no key for. */
function groupBy(items, keyOf) {
	const groups = new Map()
	for (const item of items) {
		const key = keyOf(item)
		if (key !== undefined) {
			groups.set(key, [...(groups.get(key) ?? []), item])
		}
	}
	return groups
}

function assertExpectedAbis(abis, label) {
	const actualAbis = [...abis].sort()
	const expectedAbis = [...EXPECTED_ABI_ALIGNMENTS.keys()].sort()
	if (actualAbis.join('\n') !== expectedAbis.join('\n')) {
		throw new Error(
			`${label} ABI set changed: expected ${expectedAbis.join(', ')}, found ${actualAbis.join(', ')}`,
		)
	}
}

export function nativeLibrariesFromRuntimeAar(aarPath) {
	const matches = archiveEntries(aarPath)
		.map((entry) => entry.match(/^jni\/([^/]+)\/([^/]+\.so)$/))
		.filter(Boolean)
	const libraries = new Map(
		[...groupBy(matches, (match) => match[1])].map(([abi, abiMatches]) => [
			abi,
			new Set(abiMatches.map((match) => match[2])),
		]),
	)
	assertExpectedAbis(libraries.keys(), 'Runtime AAR')
	return libraries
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

function assertElfFitsAbi(binary, abi, minimumAlignment, artifactName, entry) {
	const identity = readElfIdentity(binary)
	const expectedIdentity = EXPECTED_ABI_IDENTITIES.get(abi)
	const sameArchitecture =
		identity.elfClass === expectedIdentity.elfClass && identity.machine === expectedIdentity.machine
	if (!sameArchitecture) {
		throw new Error(
			`${artifactName} contains the wrong ELF architecture in ${entry}: class ${identity.elfClass}, machine ${identity.machine}`,
		)
	}
	const alignments = readElfLoadAlignments(binary)
	if (alignments.some((alignment) => alignment < minimumAlignment)) {
		throw new Error(
			`${artifactName} contains unsafe ELF alignment in ${entry}: ${alignments.join(', ')}`,
		)
	}
}

function assertDependenciesPresent({ binary, libraryPath, actualNames, objdump, artifactName, entry }) {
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

function verifyAbiLibraries({ archivePath, artifactName, abi, entries, requiredNames, objdump, extractionRoot }) {
	const actualNames = new Set(entries.map((entry) => basename(entry)))
	const missingNames = [...requiredNames].filter((name) => !actualNames.has(name))
	if (missingNames.length > 0) {
		throw new Error(
			`${artifactName} is missing ${abi} runtime libraries: ${missingNames.join(', ')}`,
		)
	}
	const minimumAlignment = EXPECTED_ABI_ALIGNMENTS.get(abi)
	for (const entry of entries) {
		const binary = archiveEntry(archivePath, entry)
		assertElfFitsAbi(binary, abi, minimumAlignment, artifactName, entry)
		const libraryPath = join(extractionRoot, `${abi}-${basename(entry)}`)
		assertDependenciesPresent({ binary, libraryPath, actualNames, objdump, artifactName, entry })
	}
}

export function verifyNativeLibraries(archivePath, artifactName, requiredLibraries, objdump) {
	const libraryEntries = archiveEntries(archivePath).filter((entry) =>
		/^(?:base\/)?lib\/[^/]+\/[^/]+\.so$/.test(entry),
	)
	const byAbi = groupBy(libraryEntries, (entry) => entry.match(/^(?:base\/)?lib\/([^/]+)\//)?.[1])
	assertExpectedAbis(byAbi.keys(), artifactName)

	const extractionRoot = mkdtempSync(join(tmpdir(), 'bahnsparer-native-libraries-'))
	try {
		for (const abi of EXPECTED_ABI_ALIGNMENTS.keys()) {
			verifyAbiLibraries({
				archivePath,
				artifactName,
				abi,
				entries: byAbi.get(abi),
				requiredNames: requiredLibraries.get(abi) ?? [],
				objdump,
				extractionRoot,
			})
		}
	} finally {
		rmSync(extractionRoot, { recursive: true, force: true })
	}
	verifyNativeBridgeParity(archivePath, artifactName, byAbi, objdump)
}
