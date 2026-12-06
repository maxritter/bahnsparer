import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { patchBackgroundRunner } from '../../scripts/patch-background-runner.mjs'

const packageRoot = (appRoot: string) =>
	join(appRoot, 'node_modules', '@capacitor', 'background-runner')
const runnerPath = (appRoot: string) =>
	join(packageRoot(appRoot), 'android', 'src', 'main', 'java', 'io', 'ionic', 'backgroundrunner',
		'plugin', 'BackgroundRunner.kt')
const pluginPath = (appRoot: string) =>
	join(packageRoot(appRoot), 'android', 'src', 'main', 'java', 'io', 'ionic', 'backgroundrunner',
		'plugin', 'BackgroundRunnerPlugin.kt')

// The vendor Kotlin source is space-indented and the patch matches it exactly,
// so the indentation lives inside the string literals.
const sourceFile = (lines: readonly string[]) => `${lines.join('\n')}\n`

const RUNNER_SOURCE = sourceFile([
	'class BackgroundRunner(context: android.content.Context) {',
	'    fun start() {',
	'        this.runner = Runner()',
	'    }',
	'    private fun initContext() {',
	'        newContext.execute(srcFile, false)',
	'    }',
	'}',
])

const PLUGIN_SOURCE = sourceFile([
	'class BackgroundRunnerPlugin {',
	'    fun handleOnStop() {',
	'        Log.d("Background Runner", "shutting down foreground runner")',
	'        appState.isActive = false',
	'        impl?.shutdown()',
	'    }',
	'}',
])

const roots: string[] = []

const fixture = async (version = '3.0.0') => {
	const appRoot = await mkdtemp(join(tmpdir(), 'bahnsparer-background-runner-'))
	roots.push(appRoot)
	const files = [
		[join(packageRoot(appRoot), 'package.json'), JSON.stringify({
			name: '@capacitor/background-runner',
			version,
		})],
		[runnerPath(appRoot), RUNNER_SOURCE],
		[pluginPath(appRoot), PLUGIN_SOURCE],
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

describe('Background Runner vendor patch', () => {
	it('patches a clean 3.0.0 install and accepts the result in check mode', async () => {
		const appRoot = await fixture()

		await patchBackgroundRunner({ appRoot, logger: silentLogger })
		await expect(patchBackgroundRunner({ appRoot, checkOnly: true, logger: silentLogger })).resolves.toBeUndefined()
		expect(await readFile(runnerPath(appRoot), 'utf8')).toContain('if (this.runner == null)')
		expect(await readFile(runnerPath(appRoot), 'utf8')).toContain('registerFunction("_dbOfferRequest"')
		expect(await readFile(pluginPath(appRoot), 'utf8')).not.toContain('impl?.shutdown()')
	})

	it('fails closed when the installed vendor version changes', async () => {
		const appRoot = await fixture('3.1.0')

		await expect(patchBackgroundRunner({ appRoot, logger: silentLogger })).rejects.toThrow('Expected @capacitor/background-runner 3.0.0')
		expect(await readFile(runnerPath(appRoot), 'utf8')).toBe(RUNNER_SOURCE)
	})

	it('rejects an unpatched install in check mode without modifying it', async () => {
		const appRoot = await fixture()

		await expect(patchBackgroundRunner({ appRoot, checkOnly: true, logger: silentLogger })).rejects.toThrow('is not patched')
		expect(await readFile(pluginPath(appRoot), 'utf8')).toBe(PLUGIN_SOURCE)
	})
})
