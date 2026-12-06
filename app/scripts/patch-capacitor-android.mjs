import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyVendorPatches, runPatchCli, sourceLines } from './patch-capacitor-android-apply.mjs'

// Android 10 lost the whole page behind a grey band whenever the keyboard
// opened (Sony Xperia XZ2 Compact, 2026-09-21; reproduced on an API 29
// emulator). SystemBars pads the WebView's parent by the IME height once the
// WebView is 140+ and the page asks for viewport-fit=cover. Below API 30 the
// window has already been resized for the keyboard and AndroidX's compat ime()
// inset still reports its full height, so the WebView shrank twice. Upstream:
// https://github.com/ionic-team/capacitor/issues/8601 (open, same diff).
// Remove this patch once a Capacitor release carries the fix.

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_NAME = '@capacitor/android'
const PACKAGE_VERSION = '8.5.2'

const targetsFor = appRoot => [
	{
		file: join(appRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'src', 'main',
			'java', 'com', 'getcapacitor', 'plugin', 'SystemBars.java'),
		before: sourceLines(
			'            if (shouldPassthroughInsets) {',
			'                // We need to correct for a possible shown IME',
			'                v.setPadding(0, 0, 0, keyboardVisible ? imeInsets.bottom : 0);',
		),
		after: sourceLines(
			'            if (shouldPassthroughInsets) {',
			'                // Bahnsparer patch (ionic-team/capacitor#8601): below API 30 the window is',
			'                // already resized for the IME and compat ime() still reports the keyboard,',
			'                // so padding here shrank the WebView twice. Pad only where ime() is real.',
			'                boolean padForIme = keyboardVisible && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R;',
			'                v.setPadding(0, 0, 0, padForIme ? imeInsets.bottom : 0);',
		),
	},
]

export const patchCapacitorAndroid = async ({
	appRoot = APP,
	checkOnly = false,
	logger = console,
} = {}) => applyVendorPatches({
	appRoot,
	packagePath: ['@capacitor', 'android'],
	packageName: PACKAGE_NAME,
	packageVersion: PACKAGE_VERSION,
	targets: targetsFor(appRoot),
	checkOnly,
	logger,
})

await runPatchCli(import.meta.url, patchCapacitorAndroid)
