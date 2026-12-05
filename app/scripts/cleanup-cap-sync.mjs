import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const GENERATED_RUNNER_FLAT_DIR = "\t\tdirs '../../node_modules/@capacitor/background-runner/android/src/main/libs', 'libs'\n"
const TRACKED_RUNNER_FLAT_DIR = "        dirs '../../node_modules/@capacitor/background-runner/android/src/main/libs', 'libs'\n"

export const cleanupCapSync = async ({ appRoot = APP, logger = console } = {}) => {
	const buildGradle = join(appRoot, 'android', 'app', 'build.gradle')
	const source = await readFile(buildGradle, 'utf8')
	const trackedOccurrences = source.split(TRACKED_RUNNER_FLAT_DIR).length - 1
	const generatedOccurrences = source.split(GENERATED_RUNNER_FLAT_DIR).length - 1
	if (trackedOccurrences !== 1 || generatedOccurrences > 1) {
		throw new Error(`Expected one tracked and at most one generated Background Runner flatDir entry, found ${trackedOccurrences} tracked and ${generatedOccurrences} generated`)
	}
	if (generatedOccurrences === 0) {
		logger.log('  pass  cap sync kept the tracked Background Runner repository')
		return
	}
	await writeFile(buildGradle, source.replace(GENERATED_RUNNER_FLAT_DIR, ''))
	logger.log('  cleaned duplicate Background Runner repository added by cap sync')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		await cleanupCapSync()
	} catch (error) {
		console.error(`  FAIL  ${error instanceof Error ? error.message : String(error)}`)
		process.exitCode = 1
	}
}
