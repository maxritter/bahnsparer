import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { patchInAppReview } from '../../scripts/patch-in-app-review.mjs'

const packageRoot = (appRoot: string) =>
	join(appRoot, 'node_modules', '@capacitor-community', 'in-app-review')

const buildGradleFile = (appRoot: string) =>
	join(packageRoot(appRoot), 'android', 'build.gradle')

const CLEAN_GRADLE = [
	'android {',
	'    buildTypes {',
	'        release {',
	'            minifyEnabled false',
	"            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'",
	'        }',
	'    }',
	'}',
	'',
].join('\n')

const silentLogger = { log: () => undefined, error: () => undefined }
const tempRoots: string[] = []

const fixture = async (version = '8.0.0') => {
	const appRoot = await mkdtemp(join(tmpdir(), 'bahnsparer-inappreview-patch-'))
	tempRoots.push(appRoot)
	await mkdir(join(packageRoot(appRoot), 'android'), { recursive: true })
	await writeFile(join(packageRoot(appRoot), 'package.json'), JSON.stringify({
		name: '@capacitor-community/in-app-review',
		version,
	}))
	await writeFile(buildGradleFile(appRoot), CLEAN_GRADLE)
	return appRoot
}

afterEach(async () => {
	while (tempRoots.length > 0) {
		const root = tempRoots.pop()
		if (root) {
			await rm(root, { force: true, recursive: true })
		}
	}
})

describe('in-app-review AGP 9 patch', () => {
	it('switches proguard-android.txt to proguard-android-optimize.txt and passes check mode', async () => {
		const appRoot = await fixture()
		await patchInAppReview({ appRoot, logger: silentLogger })
		const patched = await readFile(buildGradleFile(appRoot), 'utf8')
		expect(patched).toContain("getDefaultProguardFile('proguard-android-optimize.txt')")
		expect(patched).not.toContain("getDefaultProguardFile('proguard-android.txt')")
		await patchInAppReview({ appRoot, checkOnly: true, logger: silentLogger })
	})

	it('fails fast on an unverified version', async () => {
		const appRoot = await fixture('9.0.0')
		await expect(patchInAppReview({ appRoot, logger: silentLogger }))
			.rejects.toThrow('Expected @capacitor-community/in-app-review 8.0.0')
	})
})
