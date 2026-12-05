import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_NAME = '@capacitor/background-runner'
const PACKAGE_VERSION = '3.0.0'
const runnerSources = appRoot => join(appRoot, 'node_modules', '@capacitor', 'background-runner',
	'android', 'src', 'main', 'java', 'io', 'ionic', 'backgroundrunner', 'plugin')

const targetsFor = appRoot => [
	{
		file: join(appRoot, 'node_modules', '@capacitor', 'background-runner', 'android', 'src', 'main',
			'java', 'io', 'ionic', 'backgroundrunner', 'plugin', 'BackgroundRunner.kt'),
		before: `    fun start() {
        this.runner = Runner()
    }`,
		after: `    fun start() {
        if (this.runner == null) this.runner = Runner()
    }`,
	},
	{
		file: join(runnerSources(appRoot), 'BackgroundRunner.kt'),
		before: `        newContext.execute(srcFile, false)`,
		after: `        val offerTransport = context.applicationContext as? OfferTransport
        if (offerTransport != null) {
            newContext.registerFunction("_dbOfferRequest", object : NativeJSFunction("_dbOfferRequest") {
                override fun run() {
                    val result = offerTransport.requestOffer(jsFunctionArgs ?: JSONObject())
                    newContext.execute("globalThis.__dbOfferResult = " + result.toString(), false)
                }
            })
        }
        newContext.execute(srcFile, false)`,
	},
	{
		file: join(runnerSources(appRoot), 'BackgroundRunnerPlugin.kt'),
		before: `        Log.d("Background Runner", "shutting down foreground runner")
        appState.isActive = false
        impl?.shutdown()`,
		after: `        Log.d("Background Runner", "keeping foreground runner for the next resume")
        appState.isActive = false
        // dispatchEvent runs on Dispatchers.IO. Destroying the shared Runner here can race
        // Context evaluation and abort QuickJS; individual event contexts still self-destruct.`,
	},
	{
		file: join(runnerSources(appRoot), 'BackgroundRunner.kt'),
		before: `class BackgroundRunner(context: android.content.Context) {`,
		after: `interface OfferTransport {
    fun requestOffer(request: JSONObject): JSONObject
}

class BackgroundRunner(context: android.content.Context) {`,
	},
]

export const patchBackgroundRunner = async ({
	appRoot = APP,
	checkOnly = false,
	logger = console,
} = {}) => {
	const packagePath = join(appRoot, 'node_modules', '@capacitor', 'background-runner', 'package.json')
	const packageJson = JSON.parse(await readFile(packagePath, 'utf8'))
	if (packageJson.name !== PACKAGE_NAME || packageJson.version !== PACKAGE_VERSION) {
		throw new Error(`Expected ${PACKAGE_NAME} ${PACKAGE_VERSION}, found ${packageJson.name ?? 'unknown'} ${packageJson.version ?? 'unknown'}`)
	}

	const failures = []
	for (const target of targetsFor(appRoot)) {
		const label = relative(appRoot, target.file)
		const source = await readFile(target.file, 'utf8')
		if (source.includes(target.after)) {
			logger.log(`  pass  ${label}`)
			continue
		}
		if (!source.includes(target.before)) {
			failures.push(`${label} no longer matches ${PACKAGE_NAME} ${PACKAGE_VERSION}`)
			continue
		}
		if (checkOnly) {
			failures.push(`${label} is not patched; run npm install or npm run postinstall`)
			continue
		}
		await writeFile(target.file, source.replace(target.before, target.after))
		logger.log(`  wrote ${label}`)
	}

	if (failures.length > 0) throw new Error(failures.join('\n'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		await patchBackgroundRunner({ checkOnly: process.argv.includes('--check') })
	} catch (error) {
		console.error(`  FAIL  ${error instanceof Error ? error.message : String(error)}`)
		process.exitCode = 1
	}
}
