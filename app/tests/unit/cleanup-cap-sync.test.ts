import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { cleanupCapSync } from '../../scripts/cleanup-cap-sync.mjs'

const GENERATED_ENTRY = "\t\tdirs '../../node_modules/@capacitor/background-runner/android/src/main/libs', 'libs'\n"
const TRACKED_ENTRY = "        dirs '../../node_modules/@capacitor/background-runner/android/src/main/libs', 'libs'\n"
const roots: string[] = []
const silentLogger = { log: () => undefined }

const fixture = async (generatedEntries: number, trackedEntries = 1) => {
	const appRoot = await mkdtemp(join(tmpdir(), 'bahnsparer-cap-sync-'))
	roots.push(appRoot)
	const buildGradle = join(appRoot, 'android', 'app', 'build.gradle')
	await mkdir(dirname(buildGradle), { recursive: true })
	await writeFile(buildGradle, `repositories {\n${GENERATED_ENTRY.repeat(generatedEntries)}${TRACKED_ENTRY.repeat(trackedEntries)}}\n`)
	return { appRoot, buildGradle }
}

afterEach(async () => {
	await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('Capacitor sync cleanup', () => {
	it('removes only the duplicate Background Runner repository', async () => {
		const { appRoot, buildGradle } = await fixture(1)

		await cleanupCapSync({ appRoot, logger: silentLogger })
		const source = await readFile(buildGradle, 'utf8')
		expect(source).not.toContain(GENERATED_ENTRY)
		expect(source.split(TRACKED_ENTRY)).toHaveLength(2)
	})

	it('leaves the tracked repository unchanged', async () => {
		const { appRoot, buildGradle } = await fixture(0)
		const before = await readFile(buildGradle, 'utf8')

		await cleanupCapSync({ appRoot, logger: silentLogger })
		expect(await readFile(buildGradle, 'utf8')).toBe(before)
	})

	it('fails closed when the generated contract disappears', async () => {
		const { appRoot } = await fixture(0, 0)

		await expect(cleanupCapSync({ appRoot, logger: silentLogger })).rejects.toThrow('found 0 tracked')
	})
})
