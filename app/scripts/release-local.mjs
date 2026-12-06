import {
	copyFile,
	mkdir,
	readFile,
	rm,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { assembleReleaseAssets } from './assemble-release-assets.mjs'
import { preflight, readLocalConfig } from './release-local-preflight.mjs'
import {
	publishBinaryRelease, publishSourceRelease, publishWebsite, verifyPublicRelease,
} from './release-local-publish.mjs'
import {
	APP, REPO, SITE, VIDEO, existingFile, has, option, readJson, run, sleep,
} from './release-local-shell.mjs'
import { acquireLock, loadReleaseState, phaseRunner, saveState } from './release-local-state.mjs'

const SEMVER = /^\d+\.\d+\.\d+$/
const ASC_APP_ID = '6798348029'

const canBuildWindowsLocally = config => {
	const result = run('docker', [
		'run', '--rm', '--platform', 'linux/amd64',
		config.desktopDockerImage,
		'/bin/bash', '-lc',
		'timeout --kill-after=2s 15s wine cmd /c echo ready',
	], { capture: true, allowFailure: true })
	if (result.status === 0) {
		return true
	}
	console.warn('Local Wine smoke failed; the Windows-only GitHub fallback will be used.')
	if (result.stderr) {
		console.warn(result.stderr)
	}
	return false
}

const allFilesExist = async paths => {
	for (const path of paths) {
		if (!(await existingFile(path))) {
			return false
		}
	}
	return true
}

const findDispatchedRun = async title => {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const listed = JSON.parse(run('gh', [
			'run', 'list', '--workflow', 'release-desktop.yml', '--event', 'workflow_dispatch',
			'--branch', 'main', '--limit', '30',
			'--json', 'databaseId,displayTitle',
		], { capture: true }).stdout)
		const runId = listed.find(candidate => candidate.displayTitle === title)?.databaseId
		if (runId) {
			return runId
		}
		await sleep(2000)
	}
	return undefined
}

const downloadWindowsFallback = async ({ version, destination }) => {
	const installer = join(destination, `Bahnsparer-${version}-win-x64.exe`)
	const blockmap = `${installer}.blockmap`
	const channel = join(destination, 'latest.yml')
	if (await allFilesExist([installer, blockmap, channel])) {
		run('node', [
			'scripts/verify-desktop-update-metadata.mjs',
			version, channel, installer, installer,
		], { cwd: APP })
		console.log(`Reusing verified Windows fallback from ${destination}.`)
		return destination
	}
	const requestId = `local-${Date.now()}-${process.pid}`
	const title = `Windows fallback ${version} ${requestId}`
	run('gh', [
		'workflow', 'run', 'release-desktop.yml', '--ref', 'main',
		'-f', `version=${version}`,
		'-f', 'dry_run=true',
		'-f', 'sign_macos=false',
		'-f', 'verified=true',
		'-f', 'platform_scope=windows',
		'-f', `request_id=${requestId}`,
	])

	const runId = await findDispatchedRun(title)
	if (!runId) {
		throw new Error(`Could not locate the scoped Windows fallback ${requestId}`)
	}

	run('gh', ['run', 'watch', String(runId), '--exit-status'])
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	run('gh', [
		'run', 'download', String(runId), '--name', 'desktop-windows', '--dir', destination,
	])
	console.log(`Downloaded verified Windows fallback from GitHub run ${runId}.`)
	return destination
}

const fixedAppStoreKey = async (config, callback) => {
	const directory = join(homedir(), '.appstoreconnect', 'private_keys')
	const target = join(directory, `AuthKey_${config.appleKeyId}.p8`)
	const existed = await existingFile(target)
	if (!existed) {
		await mkdir(directory, { recursive: true, mode: 0o700 })
		await copyFile(config.appleKeyPath, target)
	}
	try {
		return await callback()
	} finally {
		if (!existed) {
			await rm(target, { force: true })
		}
	}
}

const uploadPlay = ({ version, buildNumber, artifactsDirectory, config }) => {
	const env = { GOOGLE_SERVICE_ACCOUNT_PATH: config.playServiceAccountPath }
	run('node', [
		'scripts/play-release.mjs',
		join(artifactsDirectory, `Bahnsparer-${version}-android.aab`),
		version,
		String(buildNumber),
		'production',
	], { cwd: APP, env })
	run('node', ['scripts/play-store-listing.mjs'], { cwd: APP, env })
	run('node', ['scripts/play-store-assets.mjs'], { cwd: APP, env })
}

/**
 * Reports an App Store reconciliation run. While Apple has no editable version
 * the upload is deferred, which is logged instead of failing the release.
 */
const reportReconciliation = (result, { label, deferred, isDeferral }) => {
	if (result.status !== 0 && !isDeferral(result)) {
		throw new Error(`App Store ${label} reconciliation failed: ${result.stderr}`)
	}
	console.log(result.status === 0 ? result.stdout : deferred)
}

const appleKeyEnv = config => ({
	ASC_KEY_ID: config.appleKeyId,
	ASC_ISSUER_ID: config.appleIssuerId,
	ASC_KEY_PATH: config.appleKeyPath,
})

const uploadStores = async ({ version, buildNumber, artifactsDirectory, config, withAppPreview = false }) => {
	const commonApple = appleKeyEnv(config)
	uploadPlay({ version, buildNumber, artifactsDirectory, config })
	if (withAppPreview) {
		run('npm', ['run', 'render:appstore'], { cwd: VIDEO })
	}

	await fixedAppStoreKey(config, async () => {
		run('node', [
			'scripts/testflight-upload.mjs',
			join(artifactsDirectory, `Bahnsparer-${version}-ios.ipa`),
			version,
			String(buildNumber),
		], { cwd: APP, env: commonApple })
	})
	const privateKey = (await readFile(config.appleKeyPath, 'utf8')).trim()
	const inlineApple = { ...commonApple, ASC_PRIVATE_KEY: privateKey }
	run('node', ['scripts/testflight-external.mjs'], {
		cwd: APP,
		env: {
			...inlineApple,
			ASC_APP_ID,
			ASC_BETA_GROUP_ID: 'dadc1175-5b42-46f3-8600-297c094a8660',
			BUILD_NUMBER: String(buildNumber),
		},
	})
	run('node', ['scripts/testflight-metadata.mjs', version, String(buildNumber)], {
		cwd: APP,
		env: { ...commonApple, ASC_APP_ID },
	})
	const metadata = run('node', ['scripts/appstore-metadata.mjs'], {
		cwd: APP,
		env: inlineApple,
		capture: true,
		allowFailure: true,
	})
	if (![0, 2].includes(metadata.status)) {
		throw new Error(`App Store metadata reconciliation failed: ${metadata.stderr}`)
	}
	console.log(metadata.stdout)
	run('node', ['scripts/appstore-whatsnew.mjs', version], { cwd: APP, env: inlineApple })
	const previewArguments = [
		'scripts/appstore-preview.mjs',
		version,
		...(withAppPreview ? [] : ['--remove']),
	]
	const preview = run('node', previewArguments, {
		cwd: APP,
		env: commonApple,
		capture: true,
		allowFailure: true,
	})
	reportReconciliation(preview, {
		label: 'preview',
		deferred: 'Apple has no editable App Store version; App Preview upload is deferred.',
		isDeferral: result => result.status === 2,
	})
	const screenshots = run('node', ['scripts/appstore-screenshots.mjs'], {
		cwd: APP,
		env: commonApple,
		capture: true,
		allowFailure: true,
	})
	reportReconciliation(screenshots, {
		label: 'screenshot',
		deferred: 'Apple has no editable App Store version; screenshot upload is deferred.',
		isDeferral: result => result.stderr.includes('No editable version'),
	})
}

/** The first argument that is neither a flag nor the value of a flag that takes one. */
const positionalVersion = args => {
	const optionsWithValues = new Set(['--release-tag', '--build-number'])
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index]
		if (optionsWithValues.has(arg)) {
			index += 1
		} else if (!arg.startsWith('--')) {
			return arg
		}
	}
	return undefined
}

const parseCli = (args, packageVersion) => {
	const version = positionalVersion(args) ?? packageVersion
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid release version: ${version}`)
	}
	return {
		version,
		releaseTag: option(args, '--release-tag') ?? `v${version}`,
		// --build-number is read only after preflight and the state checks,
		// so a --check or --github-fallback run never validates it.
		args,
		checkOnly: has(args, '--check'),
		dryRun: has(args, '--dry-run'),
		resume: has(args, '--resume'),
		skipGates: has(args, '--skip-gates'),
		fullVerification: has(args, '--full-verification'),
		replace: has(args, '--replace'),
		githubFallback: has(args, '--github-fallback'),
		withAppPreview: has(args, '--with-app-preview'),
	}
}

const dispatchGithubFallback = version => {
	run('gh', [
		'workflow', 'run', 'release.yml', '--ref', 'main',
		'-f', `version=${version}`,
		'-f', 'dry_run=false',
		'-f', 'desktop_sign_macos=true',
		'-f', 'android_runtime_audit=false',
	])
}

const runGates = ({ fullVerification }) => {
	run('bun', ['run', 'lint'], { cwd: SITE })
	run('npm', ['run', fullVerification ? 'check' : 'test'], { cwd: APP })
	run('npm', ['run', 'build'], { cwd: APP })
	run('npm', [
		'run', 'test:e2e:browser',
		...(fullVerification ? [] : ['--', '--grep', '@release-smoke', '--project', 'phone']),
	], { cwd: APP })
	run('bun', ['run', 'typecheck'], { cwd: SITE })
	run('bun', ['run', 'test'], { cwd: SITE })
	if (fullVerification) {
		run('bun', ['run', 'build:dev'], { cwd: SITE })
	}
	// Agent configuration is RuleSync-generated since 7bd6f21b; the
	// generated Claude/Codex files must match their .rulesync sources.
	run('rulesync', ['generate', '--check'])
}

const buildAndroid = ({ version, buildNumber, artifactsDirectory, config }) => {
	run('zsh', [
		'scripts/build-android-release-local.zsh', version, String(buildNumber), artifactsDirectory,
	], {
		cwd: APP,
		env: {
			LOCAL_ANDROID_KEYSTORE: config.androidKeystore,
			LOCAL_ANDROID_KEYSTORE_PROPERTIES: config.androidProperties,
		},
	})
}

const buildIos = ({ version, buildNumber, artifactsDirectory, config }) => {
	run('zsh', [
		'scripts/build-ios-release-local.zsh', version, String(buildNumber), artifactsDirectory,
	], { cwd: APP, env: appleKeyEnv(config) })
}

const buildDesktop = async ({ version, artifactsDirectory, outputDirectory, config }) => {
	const windowsArtifactDirectory = canBuildWindowsLocally(config)
		? ''
		: await downloadWindowsFallback({
			version,
			destination: join(outputDirectory, 'windows-fallback'),
		})
	run('zsh', [
		'scripts/build-desktop-release-local.zsh', version, artifactsDirectory,
	], {
		cwd: APP,
		env: {
			...appleKeyEnv(config),
			LOCAL_DESKTOP_DOCKER_IMAGE: config.desktopDockerImage,
			LOCAL_WINDOWS_ARTIFACT_DIRECTORY: windowsArtifactDirectory,
		},
	})
}

const runRelease = async ({ cli, config, outputDirectory, statePath }) => {
	const { version, releaseTag, dryRun, skipGates, withAppPreview } = cli
	const artifactsDirectory = join(outputDirectory, 'artifacts')
	const { state, currentHead } = await loadReleaseState({ statePath, cli })
	const { buildNumber, sourceCommit } = state
	const build = { version, buildNumber, artifactsDirectory, config }
	await mkdir(artifactsDirectory, { recursive: true })
	const phase = phaseRunner(state, statePath)

	await phase('gates', async () => {
		if (skipGates) {
			return
		}
		runGates(cli)
		state.gatesVerifiedAtCommit = currentHead
	})
	await phase('android', async () => buildAndroid(build))
	await phase('ios', async () => buildIos(build))
	await phase('desktop', () => buildDesktop({ ...build, outputDirectory }))
	const assembled = await assembleReleaseAssets({
		version,
		versionCode: buildNumber,
		sourceCommit,
		releaseTag,
		artifactsDirectory,
		notePath: join(REPO, 'docs', 'release-notes', `${version}.md`),
		publishedAt: state.publishedAt ?? new Date().toISOString(),
	})
	state.publishedAt = assembled.publishedAt
	await saveState(statePath, state)
	if (dryRun) {
		console.log(`Local dry run complete: ${artifactsDirectory}`)
		return
	}
	await phase('stores', () => uploadStores({ ...build, withAppPreview }))
	await phase('public-release', async () => {
		publishBinaryRelease({ version, releaseTag, artifactsDirectory })
	})
	await phase('website', () => publishWebsite({
		version,
		buildNumber,
		artifactsDirectory,
		gatesVerifiedAtCommit: state.gatesVerifiedAtCommit,
	}))
	await phase('source-release', async () => publishSourceRelease({ version, artifactsDirectory }))
	await phase('readback', () => verifyPublicRelease({ version, releaseTag, artifactsDirectory }))
	console.log(`\nBahnsparer ${version} (${buildNumber}) released locally.`)
}

const main = async () => {
	const args = process.argv.slice(2)
	const packageVersion = (await readJson(join(APP, 'package.json'))).version
	const cli = parseCli(args, packageVersion)
	const { version, releaseTag, checkOnly } = cli
	const config = await readLocalConfig()
	if (cli.githubFallback) {
		dispatchGithubFallback(version)
		return
	}
	await preflight({ version, releaseTag, config, requireClean: !checkOnly })
	if (checkOnly) {
		console.log(`Local release prerequisites are ready for ${version}.`)
		return
	}

	const outputDirectory = join(REPO, 'tmp', 'local-release', version)
	const statePath = join(outputDirectory, 'state.json')
	const lockPath = join(outputDirectory, '.lock')
	await mkdir(outputDirectory, { recursive: true })
	await acquireLock(lockPath, cli.resume)
	try {
		await runRelease({ cli, config, outputDirectory, statePath })
	} finally {
		await rm(lockPath, { recursive: true, force: true })
	}
}

try {
	await main()
} catch (error) {
	console.error(error instanceof Error ? error.message : error)
	process.exit(1)
}
