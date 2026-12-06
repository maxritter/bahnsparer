import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyVendorPatches, runPatchCli, sourceLines } from './patch-capacitor-android-apply.mjs'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_NAME = '@capacitor/background-runner'
const PACKAGE_VERSION = '3.0.0'
const PACKAGE_PATH = ['@capacitor', 'background-runner']
const runnerSources = appRoot => join(appRoot, 'node_modules', ...PACKAGE_PATH,
	'android', 'src', 'main', 'java', 'io', 'ionic', 'backgroundrunner', 'plugin')
const RUNNER_FILE = 'BackgroundRunner.kt'

const targetsFor = appRoot => [
	{
		file: join(runnerSources(appRoot), RUNNER_FILE),
		before: sourceLines(
			'    fun start() {',
			'        this.runner = Runner()',
			'    }',
		),
		after: sourceLines(
			'    fun start() {',
			'        if (this.runner == null) this.runner = Runner()',
			'    }',
		),
	},
	{
		file: join(runnerSources(appRoot), RUNNER_FILE),
		before: '        newContext.execute(srcFile, false)',
		after: sourceLines(
			'        val offerTransport = context.applicationContext as? OfferTransport',
			'        if (offerTransport != null) {',
			'            newContext.registerFunction("_dbOfferRequest", object : NativeJSFunction("_dbOfferRequest") {',
			'                override fun run() {',
			'                    val result = offerTransport.requestOffer(jsFunctionArgs ?: JSONObject())',
			'                    newContext.execute("globalThis.__dbOfferResult = " + result.toString(), false)',
			'                }',
			'            })',
			'        }',
			'        newContext.execute(srcFile, false)',
		),
	},
	{
		file: join(runnerSources(appRoot), 'BackgroundRunnerPlugin.kt'),
		before: sourceLines(
			'        Log.d("Background Runner", "shutting down foreground runner")',
			'        appState.isActive = false',
			'        impl?.shutdown()',
		),
		after: sourceLines(
			'        Log.d("Background Runner", "keeping foreground runner for the next resume")',
			'        appState.isActive = false',
			'        // dispatchEvent runs on Dispatchers.IO. Destroying the shared Runner here can race',
			'        // Context evaluation and abort QuickJS; individual event contexts still self-destruct.',
		),
	},
	{
		file: join(runnerSources(appRoot), RUNNER_FILE),
		before: 'class BackgroundRunner(context: android.content.Context) {',
		after: sourceLines(
			'interface OfferTransport {',
			'    fun requestOffer(request: JSONObject): JSONObject',
			'}',
			'',
			'class BackgroundRunner(context: android.content.Context) {',
		),
	},
]

export const patchBackgroundRunner = async ({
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

await runPatchCli(import.meta.url, patchBackgroundRunner)
