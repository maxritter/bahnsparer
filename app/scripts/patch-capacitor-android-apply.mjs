import { readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Join vendor source lines; vendor files are space-indented and patches must match them exactly. */
export const sourceLines = (...lines) => lines.join('\n')

const assertPackageVersion = async (appRoot, packagePath, packageName, packageVersion) => {
	const packageJson = JSON.parse(await readFile(join(appRoot, 'node_modules', ...packagePath, 'package.json'), 'utf8'))
	if (packageJson.name !== packageName || packageJson.version !== packageVersion) {
		throw new Error(`Expected ${packageName} ${packageVersion}, found ${packageJson.name ?? 'unknown'} ${packageJson.version ?? 'unknown'}`)
	}
}

const applyTarget = async (target, { appRoot, packageName, packageVersion, checkOnly, logger }) => {
	const label = relative(appRoot, target.file)
	const source = await readFile(target.file, 'utf8')
	if (source.includes(target.after)) {
		logger.log(`  pass  ${label}`)
		return null
	}
	if (!source.includes(target.before)) {
		return `${label} no longer matches ${packageName} ${packageVersion}`
	}
	if (checkOnly) {
		return `${label} is not patched; run npm install or npm run postinstall`
	}
	await writeFile(target.file, source.replace(target.before, target.after))
	logger.log(`  wrote ${label}`)
	return null
}

/**
 * Apply exact before/after source patches to one pinned vendor package.
 * `packagePath` is the package directory below node_modules, as path segments.
 */
export const applyVendorPatches = async ({
	appRoot,
	packagePath,
	packageName,
	packageVersion,
	targets,
	checkOnly,
	logger,
}) => {
	await assertPackageVersion(appRoot, packagePath, packageName, packageVersion)
	const failures = []
	for (const target of targets) {
		const failure = await applyTarget(target, { appRoot, packageName, packageVersion, checkOnly, logger })
		if (failure) {
			failures.push(failure)
		}
	}
	if (failures.length > 0) {
		throw new Error(failures.join('\n'))
	}
}

/** Run a patch function as a CLI when its module is the entry point. */
export const runPatchCli = async (moduleUrl, patch) => {
	if (!process.argv[1] || resolve(process.argv[1]) !== fileURLToPath(moduleUrl)) {
		return
	}
	try {
		await patch({ checkOnly: process.argv.includes('--check') })
	} catch (error) {
		console.error(`  FAIL  ${error instanceof Error ? error.message : String(error)}`)
		process.exitCode = 1
	}
}
