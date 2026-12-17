import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyVendorPatches, runPatchCli, sourceLines } from './patch-capacitor-android-apply.mjs'

// AGP 9 (required by Capacitor 9) removed getDefaultProguardFile('proguard-android.txt').
// @capacitor-community/in-app-review 8.0.0 is the latest release and still references it;
// switch to proguard-android-optimize.txt until a Capacitor 9 release of the plugin ships.
const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_NAME = '@capacitor-community/in-app-review'
const PACKAGE_VERSION = '8.0.0'
const PACKAGE_PATH = ['@capacitor-community', 'in-app-review']

const targetsFor = appRoot => [
	{
		file: join(appRoot, 'node_modules', ...PACKAGE_PATH, 'android', 'build.gradle'),
		before: sourceLines(
			"            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'",
		),
		after: sourceLines(
			"            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'",
		),
	},
]

export const patchInAppReview = async ({
	appRoot = APP,
	checkOnly = false,
	logger = console,
} = {}) => applyVendorPatches({
	appRoot,
	packagePath: PACKAGE_PATH,
	packageName: PACKAGE_NAME,
	packageVersion: PACKAGE_VERSION,
	targets: targetsFor(appRoot),
	checkOnly,
	logger,
})

await runPatchCli(import.meta.url, patchInAppReview)
