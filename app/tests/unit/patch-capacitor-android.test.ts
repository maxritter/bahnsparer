import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { patchCapacitorAndroid } from '../../scripts/patch-capacitor-android.mjs'

const packageRoot = (appRoot: string) => join(appRoot, 'node_modules', '@capacitor', 'android')
const systemBarsPath = (appRoot: string) =>
	join(packageRoot(appRoot), 'capacitor', 'src', 'main', 'java', 'com', 'getcapacitor', 'plugin', 'SystemBars.java')

// The vendor Java source is space-indented and the patch matches it exactly,
// so the indentation lives inside the string literals.
const SYSTEM_BARS_SOURCE = `${[
	'public class SystemBars extends Plugin {',
	'    private void initWindowInsetsListener() {',
	'        ViewCompat.setOnApplyWindowInsetsListener((View) getBridge().getWebView().getParent(), (v, insets) -> {',
	'            if (shouldPassthroughInsets) {',
	'                // We need to correct for a possible shown IME',
	'                v.setPadding(0, 0, 0, keyboardVisible ? imeInsets.bottom : 0);',
	'',
	'                Insets safeAreaInsets = calcSafeAreaInsets(insets);',
	'            }',
	'        });',
	'    }',
	'}',
].join('\n')}\n`

const roots: string[] = []

const fixture = async (version = '8.5.2') => {
	const appRoot = await mkdtemp(join(tmpdir(), 'bahnsparer-capacitor-android-'))
	roots.push(appRoot)
	const files = [
		[join(packageRoot(appRoot), 'package.json'), JSON.stringify({ name: '@capacitor/android', version })],
		[systemBarsPath(appRoot), SYSTEM_BARS_SOURCE],
	] as const
	for (const [file, source] of files) {
		await mkdir(dirname(file), { recursive: true })
		await writeFile(file, source)
	}
	return appRoot
}

const silentLogger = { log: () => undefined }

afterEach(async () => {
	await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('Capacitor Android vendor patch', () => {
	it('pads for the keyboard only from API 30 on, and check mode accepts the result', async () => {
		const appRoot = await fixture()

		await patchCapacitorAndroid({ appRoot, logger: silentLogger })
		await expect(patchCapacitorAndroid({ appRoot, checkOnly: true, logger: silentLogger })).resolves.toBeUndefined()
		const patched = await readFile(systemBarsPath(appRoot), 'utf8')
		expect(patched).toContain('keyboardVisible && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R')
		expect(patched).not.toContain('keyboardVisible ? imeInsets.bottom : 0')
	})

	it('is idempotent', async () => {
		const appRoot = await fixture()

		await patchCapacitorAndroid({ appRoot, logger: silentLogger })
		const once = await readFile(systemBarsPath(appRoot), 'utf8')
		await patchCapacitorAndroid({ appRoot, logger: silentLogger })
		expect(await readFile(systemBarsPath(appRoot), 'utf8')).toBe(once)
	})

	it('fails closed when the installed Capacitor version changes', async () => {
		const appRoot = await fixture('8.5.3')

		await expect(patchCapacitorAndroid({ appRoot, logger: silentLogger })).rejects.toThrow('Expected @capacitor/android 8.5.2')
		expect(await readFile(systemBarsPath(appRoot), 'utf8')).toBe(SYSTEM_BARS_SOURCE)
	})

	it('rejects an unpatched install in check mode without modifying it', async () => {
		const appRoot = await fixture()

		await expect(patchCapacitorAndroid({ appRoot, checkOnly: true, logger: silentLogger })).rejects.toThrow('is not patched')
		expect(await readFile(systemBarsPath(appRoot), 'utf8')).toBe(SYSTEM_BARS_SOURCE)
	})
})
