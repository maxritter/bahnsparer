import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	copyFile,
	mkdir,
	readFile,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assembleReleaseAssets } from './assemble-release-assets.mjs'
import { siteVerificationCommands } from './release-site-verification.mjs'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(APP, '..')
const SITE = join(REPO, 'site')
const VIDEO = join(REPO, 'video')
const SEMVER = /^\d+\.\d+\.\d+$/
const BUILD_NUMBER = /^[1-9]\d*$/
const PHASES = [
	'gates',
	'android',
	'ios',
	'desktop',
	'stores',
	'public-release',
	'website',
	'source-release',
	'readback',
]

const quote = value => /[\s"']/.test(value) ? JSON.stringify(value) : value

const run = (command, args = [], { cwd = REPO, env = {}, capture = false, allowFailure = false } = {}) => {
	console.log(`$ ${[command, ...args].map(quote).join(' ')}`)
	const result = spawnSync(command, args, {
		cwd,
		env: { ...process.env, ...env },
		encoding: capture ? 'utf8' : undefined,
		stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
	})
	if (result.error) throw result.error
	if ((result.status ?? 1) !== 0 && !allowFailure) {
		const detail = capture ? (result.stderr || result.stdout || '').trim() : ''
		throw new Error(`${command} exited ${result.status}${detail ? `: ${detail}` : ''}`)
	}
	return {
		status: result.status ?? 1,
		stdout: capture ? result.stdout.trim() : '',
		stderr: capture ? result.stderr.trim() : '',
	}
}

const option = (args, name) => {
	const index = args.indexOf(name)
	if (index < 0) return undefined
	const value = args[index + 1]
	if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`)
	return value
}

const has = (args, name) => args.includes(name)

const sha256File = async path => {
	const bytes = await readFile(path)
	return createHash('sha256').update(bytes).digest('hex')
}

const existingFile = async path => {
	try {
		const fileStat = await stat(path)
		return fileStat.isFile() && fileStat.size > 0
	} catch {
		return false
	}
}

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

const canBuildWindowsLocally = config => {
	const result = run('docker', [
		'run', '--rm', '--platform', 'linux/amd64',
		config.desktopDockerImage,
		'/bin/bash', '-lc',
		'timeout --kill-after=2s 15s wine cmd /c echo ready',
	], { capture: true, allowFailure: true })
	if (result.status === 0) return true
	console.warn('Local Wine smoke failed; the Windows-only GitHub fallback will be used.')
	if (result.stderr) console.warn(result.stderr)
	return false
}

const downloadWindowsFallback = async ({ version, destination }) => {
	const installer = join(destination, `Bahnsparer-${version}-win-x64.exe`)
	const blockmap = `${installer}.blockmap`
	const channel = join(destination, 'latest.yml')
	if (
		await existingFile(installer) &&
		await existingFile(blockmap) &&
		await existingFile(channel)
	) {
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

	let runId
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const listed = JSON.parse(run('gh', [
			'run', 'list', '--workflow', 'release-desktop.yml', '--event', 'workflow_dispatch',
			'--branch', 'main', '--limit', '30',
			'--json', 'databaseId,displayTitle',
		], { capture: true }).stdout)
		runId = listed.find(candidate => candidate.displayTitle === title)?.databaseId
		if (runId) break
		await sleep(2000)
	}
	if (!runId) throw new Error(`Could not locate the scoped Windows fallback ${requestId}`)

	run('gh', ['run', 'watch', String(runId), '--exit-status'])
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	run('gh', [
		'run', 'download', String(runId), '--name', 'desktop-windows', '--dir', destination,
	])
	console.log(`Downloaded verified Windows fallback from GitHub run ${runId}.`)
	return destination
}

const readLocalConfig = async () => {
	const mcp = JSON.parse(await readFile(join(REPO, '.mcp.json'), 'utf8'))
	const appPublish = mcp?.mcpServers?.['app-publish']?.env
	if (!appPublish || typeof appPublish !== 'object') {
		throw new Error('.mcp.json has no app-publish environment')
	}
	const appleKeyId = String(appPublish.APPLE_KEY_ID ?? '')
	const appleIssuerId = String(appPublish.APPLE_ISSUER_ID ?? '')
	const appleKeyPath = String(appPublish.APPLE_P8_PATH ?? '')
	const playServiceAccountPath = String(appPublish.GOOGLE_SERVICE_ACCOUNT_PATH ?? '')
	return {
		appleKeyId,
		appleIssuerId,
		appleKeyPath,
		playServiceAccountPath,
		androidKeystore: join(homedir(), '.keys', 'android', 'bahnsparer-release.jks'),
		androidProperties: join(homedir(), '.keys', 'android', 'keystore.properties'),
		desktopDockerImage:
			'electronuserland/builder:wine-chrome@sha256:e042935889a044728987d7e6bad7cffef13cc6bf64828e7678d8735f99ca0846',
		linuxRuntimeBaseImage:
			'mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27',
	}
}

const checkCommand = command => {
	const result = run('which', [command], { capture: true, allowFailure: true })
	if (result.status !== 0) throw new Error(`Required local command is missing: ${command}`)
}

const preflight = async ({ version, releaseTag, config, requireClean }) => {
	for (const command of [
		'git', 'gh', 'node', 'npm', 'bun', 'java', 'keytool', 'xcodebuild', 'codesign',
		'xcrun', 'spctl', 'docker', 'trivy', 'vercel', 'curl',
	]) checkCommand(command)
	for (const path of [
		config.appleKeyPath,
		config.playServiceAccountPath,
		config.androidKeystore,
		config.androidProperties,
	]) {
		if (!(await existingFile(path))) throw new Error(`Required local release input is missing: ${path}`)
	}

	const authored = JSON.parse(await readFile(join(APP, 'package.json'), 'utf8')).version
	if (version !== authored) {
		throw new Error(`Requested ${version}, but app/package.json contains ${authored}`)
	}
	const note = (await readFile(join(REPO, 'docs', 'release-notes', `${version}.md`), 'utf8'))
		.replaceAll('\r\n', '\n')
	const changelog = note.replace(/^#[^\n]*\n/, '').trim()
	if (!note.startsWith(`# ${version}\n`) || !changelog || changelog.length > 500) {
		throw new Error(`docs/release-notes/${version}.md is missing, mismatched or longer than 500 characters`)
	}
	const escapedVersion = version.replaceAll('.', '\\.')
	if (!new RegExp(`^v${escapedVersion}(?:-build(?:[2-9]|[1-9]\\d+))?$`).test(releaseTag)) {
		throw new Error(`Release tag ${releaseTag} does not belong to ${version}`)
	}
	if (run('git', ['branch', '--show-current'], { capture: true }).stdout !== 'main') {
		throw new Error('Local releases run only from main')
	}
	if (requireClean && run('git', ['status', '--porcelain'], { capture: true }).stdout) {
		throw new Error('Local release requires a clean worktree')
	}
	if (requireClean) {
		const head = run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout
		const upstream = run('git', ['rev-parse', 'origin/main'], { capture: true }).stdout
		if (head !== upstream) throw new Error('Local main must match origin/main before release')
	}
	run('gh', ['auth', 'status'])
	run('vercel', ['whoami'])
	run('docker', ['version', '--format', '{{.Server.Version}}'])
	run('docker', ['buildx', 'imagetools', 'inspect', config.desktopDockerImage])
	run('docker', ['buildx', 'imagetools', 'inspect', config.linuxRuntimeBaseImage])
	const linuxRuntimeDockerfile = await readFile(
		join(APP, 'docker', 'linux-x64-runtime.Dockerfile'),
		'utf8',
	)
	if (!linuxRuntimeDockerfile.includes(`FROM ${config.linuxRuntimeBaseImage}`)) {
		throw new Error('Linux x64 runtime Dockerfile does not use the pinned base image')
	}
	const loginKeychain = run('security', ['default-keychain', '-d', 'user'], { capture: true })
		.stdout.replaceAll('"', '').trim()
	const identities = run('security', [
		'find-identity', '-v', '-p', 'codesigning', loginKeychain,
	], { capture: true }).stdout
	if (!identities.includes('Developer ID Application: Maximilian Ritter (T9RHL46525)')) {
		throw new Error('Local keychain has no Bahnsparer Developer ID Application identity')
	}
	const immutable = run('gh', [
		'api', 'repos/maxritter/bahnsparer/immutable-releases',
		'-H', 'X-GitHub-Api-Version: 2026-03-10',
	], { capture: true })
	if (JSON.parse(immutable.stdout).enabled !== false) {
		throw new Error('Disable immutable releases in maxritter/bahnsparer before local publishing')
	}
}

const readState = async statePath => {
	try {
		return JSON.parse(await readFile(statePath, 'utf8'))
	} catch (error) {
		if (error && typeof error === 'object' && error.code === 'ENOENT') return null
		throw error
	}
}

const saveState = (statePath, state) =>
	writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })

const processIsRunning = pid => {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return !(error && typeof error === 'object' && error.code === 'ESRCH')
	}
}

const publishBinaryRelease = ({ version, releaseTag, artifactsDirectory }) => {
	const publicFiles = [
		`Bahnsparer-${version}-mac-universal.dmg`,
		`Bahnsparer-${version}-mac-universal.zip`,
		`Bahnsparer-${version}-mac-universal.zip.blockmap`,
		`Bahnsparer-${version}-win-x64.exe`,
		`Bahnsparer-${version}-win-x64.exe.blockmap`,
		`Bahnsparer-${version}-linux-x64.AppImage`,
		`Bahnsparer-${version}-android.apk`,
		'latest-mac.yml',
		'latest.yml',
		'latest-linux.yml',
		'SHA256SUMS.txt',
		'android-release.json',
		'release.json',
	].map(file => join(artifactsDirectory, file))
	const repository = 'maxritter/bahnsparer'
	const existing = run('gh', ['release', 'view', releaseTag, '--repo', repository], {
		capture: true,
		allowFailure: true,
	})
	if (existing.status === 0) {
		run('gh', ['release', 'upload', releaseTag, ...publicFiles, '--repo', repository, '--clobber'])
		run('gh', [
			'release', 'edit', releaseTag,
			'--repo', repository,
			'--title', `Bahnsparer ${version}`,
			'--notes-file', join(artifactsDirectory, 'release-notes.md'),
			'--draft=false',
			'--latest',
		])
		return
	}
	run('gh', [
		'release', 'create', releaseTag,
		...publicFiles,
		'--repo', repository,
		'--target', 'main',
		'--title', `Bahnsparer ${version}`,
		'--notes-file', join(artifactsDirectory, 'release-notes.md'),
		'--draft',
	])
	run('gh', [
		'release', 'edit', releaseTag,
		'--repo', repository,
		'--draft=false',
		'--latest',
	])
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
		if (!existed) await rm(target, { force: true })
	}
}

const uploadStores = async ({ version, buildNumber, artifactsDirectory, config, withAppPreview = false }) => {
	const commonApple = {
		ASC_KEY_ID: config.appleKeyId,
		ASC_ISSUER_ID: config.appleIssuerId,
		ASC_KEY_PATH: config.appleKeyPath,
	}
	run('node', [
		'scripts/play-release.mjs',
		join(artifactsDirectory, `Bahnsparer-${version}-android.aab`),
		version,
		String(buildNumber),
		'production',
	], {
		cwd: APP,
		env: { GOOGLE_SERVICE_ACCOUNT_PATH: config.playServiceAccountPath },
	})
	run('node', ['scripts/play-store-listing.mjs'], {
		cwd: APP,
		env: { GOOGLE_SERVICE_ACCOUNT_PATH: config.playServiceAccountPath },
	})
	run('node', ['scripts/play-store-assets.mjs'], {
		cwd: APP,
		env: { GOOGLE_SERVICE_ACCOUNT_PATH: config.playServiceAccountPath },
	})
	if (withAppPreview) run('npm', ['run', 'render:appstore'], { cwd: VIDEO })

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
			ASC_APP_ID: '6798348029',
			ASC_BETA_GROUP_ID: 'dadc1175-5b42-46f3-8600-297c094a8660',
			BUILD_NUMBER: String(buildNumber),
		},
	})
	run('node', ['scripts/testflight-metadata.mjs', version, String(buildNumber)], {
		cwd: APP,
		env: { ...commonApple, ASC_APP_ID: '6798348029' },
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
	if (![0, 2].includes(preview.status)) {
		throw new Error(`App Store preview reconciliation failed: ${preview.stderr}`)
	}
	if (preview.status === 0) console.log(preview.stdout)
	else console.log('Apple has no editable App Store version; App Preview upload is deferred.')
	const screenshots = run('node', ['scripts/appstore-screenshots.mjs'], {
		cwd: APP,
		env: commonApple,
		capture: true,
		allowFailure: true,
	})
	if (screenshots.status !== 0 && !screenshots.stderr.includes('No editable version')) {
		throw new Error(`App Store screenshot reconciliation failed: ${screenshots.stderr}`)
	}
	if (screenshots.status === 0) console.log(screenshots.stdout)
	else console.log('Apple has no editable App Store version; screenshot upload is deferred.')
}

const verifyPublicRelease = async ({ version, releaseTag, artifactsDirectory }) => {
	const sums = (await readFile(join(artifactsDirectory, 'SHA256SUMS.txt'), 'utf8')).trim().split('\n')
	const readbackDirectory = join(artifactsDirectory, 'readback')
	await rm(readbackDirectory, { recursive: true, force: true })
	await mkdir(readbackDirectory, { recursive: true })
	for (const file of ['release.json', 'android-release.json', 'SHA256SUMS.txt']) {
		const target = join(readbackDirectory, file)
		run('curl', [
			'--proto', '=https', '--tlsv1.2', '--fail', '--location', '--retry', '5',
			`https://github.com/maxritter/bahnsparer/releases/download/${releaseTag}/${file}`,
			'--output', target,
		])
		if (await sha256File(target) !== await sha256File(join(artifactsDirectory, file))) {
			throw new Error(`Public metadata mismatch: ${file}`)
		}
	}
	for (const line of sums) {
		const match = /^([a-f0-9]{64})  (.+)$/.exec(line)
		if (!match) throw new Error(`Invalid SHA256SUMS line: ${line}`)
		const [, expected, file] = match
		const target = join(readbackDirectory, file)
		run('curl', [
			'--proto', '=https', '--tlsv1.2', '--fail', '--location', '--retry', '5',
			`https://github.com/maxritter/bahnsparer/releases/download/${releaseTag}/${file}`,
			'--output', target,
		])
		if (await sha256File(target) !== expected) throw new Error(`Public checksum mismatch: ${file}`)
	}
	const publicDmg = join(readbackDirectory, `Bahnsparer-${version}-mac-universal.dmg`)
	run('codesign', ['--verify', '--strict', '--verbose=2', publicDmg])
	run('xcrun', ['stapler', 'validate', publicDmg])
	run('spctl', ['--assess', '--verbose=4', '--type', 'open', '--context', 'context:primary-signature', publicDmg])
	const manifest = JSON.parse(await readFile(join(artifactsDirectory, 'release.json'), 'utf8'))
	const homepage = run('curl', ['-fsSL', 'https://bahnsparer.de/'], { capture: true }).stdout
	const mac = manifest.artifacts.find(artifact => artifact.platform === 'macos')
	if (!homepage.includes(`bahnsparer-desktop-release`) || !homepage.includes(mac.sha256)) {
		throw new Error('bahnsparer.de does not expose the published desktop release hash')
	}
	run('node', ['scripts/asc.mjs', 'status'], { cwd: APP })
}

const main = async () => {
	const args = process.argv.slice(2)
	const packageVersion = JSON.parse(await readFile(join(APP, 'package.json'), 'utf8')).version
	const optionsWithValues = new Set(['--release-tag', '--build-number'])
	let positional
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index]
		if (optionsWithValues.has(arg)) {
			index += 1
			continue
		}
		if (!arg.startsWith('--')) {
			positional = arg
			break
		}
	}
	const version = positional ?? packageVersion
	if (!SEMVER.test(version)) throw new Error(`Invalid release version: ${version}`)
	const releaseTag = option(args, '--release-tag') ?? `v${version}`
	const checkOnly = has(args, '--check')
	const dryRun = has(args, '--dry-run')
	const resume = has(args, '--resume')
	const skipGates = has(args, '--skip-gates')
	const fullVerification = has(args, '--full-verification')
	const replace = has(args, '--replace')
	const githubFallback = has(args, '--github-fallback')
	const withAppPreview = has(args, '--with-app-preview')
	const config = await readLocalConfig()
	if (githubFallback) {
		run('gh', [
			'workflow', 'run', 'release.yml', '--ref', 'main',
			'-f', `version=${version}`,
			'-f', 'dry_run=false',
			'-f', 'desktop_sign_macos=true',
			'-f', 'android_runtime_audit=false',
		])
		return
	}
	await preflight({ version, releaseTag, config, requireClean: !checkOnly })
	if (checkOnly) {
		console.log(`Local release prerequisites are ready for ${version}.`)
		return
	}

	const outputDirectory = join(REPO, 'tmp', 'local-release', version)
	const artifactsDirectory = join(outputDirectory, 'artifacts')
	const statePath = join(outputDirectory, 'state.json')
	const lockPath = join(outputDirectory, '.lock')
	await mkdir(outputDirectory, { recursive: true })
	try {
		await mkdir(lockPath)
	} catch {
		let owner
		try {
			owner = JSON.parse(await readFile(join(lockPath, 'owner.json'), 'utf8'))
		} catch {
			owner = null
		}
		if (!resume || processIsRunning(owner?.pid)) {
			throw new Error(`Another local release owns ${lockPath}`)
		}
		await rm(lockPath, { recursive: true, force: true })
		await mkdir(lockPath)
	}
	await writeFile(join(lockPath, 'owner.json'), `${JSON.stringify({
		pid: process.pid,
		startedAt: new Date().toISOString(),
	}, null, 2)}\n`, { mode: 0o600 })
	try {
		let state = await readState(statePath)
		if (state && !resume) {
			throw new Error(`${statePath} exists; pass --resume or remove the explicit version directory`)
		}
		if (!state && !replace) {
			const publicRelease = run('gh', [
				'release', 'view', releaseTag, '--repo', 'maxritter/bahnsparer',
			], { capture: true, allowFailure: true })
			const sourceTag = run('git', ['rev-parse', '-q', '--verify', `refs/tags/v${version}`], {
				capture: true,
				allowFailure: true,
			})
			if (publicRelease.status === 0 || sourceTag.status === 0) {
				throw new Error(`${version} already exists; pass --replace only for an intentional repair`)
			}
		}
		const publishedBuild = JSON.parse(await readFile(join(SITE, 'src', 'data', 'android-release.json'), 'utf8'))
		const requestedBuild = option(args, '--build-number')
		const derivedBuild = requestedBuild ? Number(requestedBuild) : Number(publishedBuild.versionCode) + 1
		const buildNumber = state?.buildNumber ?? derivedBuild
		if (state && requestedBuild && Number(requestedBuild) !== state.buildNumber) {
			throw new Error(`Local release state already owns build number ${state.buildNumber}`)
		}
		if (!BUILD_NUMBER.test(String(buildNumber))) throw new Error(`Invalid build number: ${buildNumber}`)
		const currentHead = run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout
		const sourceCommit = state?.sourceCommit ?? currentHead
		if (state) {
			const ancestor = run('git', ['merge-base', '--is-ancestor', sourceCommit, currentHead], {
				allowFailure: true,
			})
			if (ancestor.status !== 0) {
				throw new Error(`Local release source ${sourceCommit} is not an ancestor of ${currentHead}`)
			}
		}
		state ??= {
			schemaVersion: 1,
			version,
			buildNumber,
			releaseTag,
			sourceCommit,
			completed: [],
		}
		if (
			state.version !== version || state.buildNumber !== buildNumber ||
			state.releaseTag !== releaseTag || state.sourceCommit !== sourceCommit
		) {
			throw new Error('Local release state belongs to another source or build identity')
		}
		await mkdir(artifactsDirectory, { recursive: true })
		const phase = async (name, action) => {
			if (!PHASES.includes(name)) throw new Error(`Unknown release phase ${name}`)
			if (state.completed.includes(name)) {
				console.log(`✓ ${name} already complete`)
				return
			}
			console.log(`\n## ${name}`)
			await action()
			state.completed.push(name)
			await saveState(statePath, state)
		}

		await phase('gates', async () => {
			if (skipGates) return
			run('bun', ['run', 'lint'], { cwd: SITE })
			run('npm', ['run', fullVerification ? 'check' : 'test'], { cwd: APP })
			run('npm', ['run', 'build'], { cwd: APP })
			run('npm', [
				'run', 'test:e2e:browser',
				...(fullVerification ? [] : ['--', '--grep', '@release-smoke', '--project', 'phone']),
			], { cwd: APP })
			run('bun', ['run', 'typecheck'], { cwd: SITE })
			run('bun', ['run', 'test'], { cwd: SITE })
			if (fullVerification) run('bun', ['run', 'build:dev'], { cwd: SITE })
			// Agent configuration is RuleSync-generated since 7bd6f21b; the
			// generated Claude/Codex files must match their .rulesync sources.
			run('rulesync', ['generate', '--check'])
			state.gatesVerifiedAtCommit = currentHead
		})
		await phase('android', async () => {
			run('zsh', [
				'scripts/build-android-release-local.zsh', version, String(buildNumber), artifactsDirectory,
			], {
				cwd: APP,
				env: {
					LOCAL_ANDROID_KEYSTORE: config.androidKeystore,
					LOCAL_ANDROID_KEYSTORE_PROPERTIES: config.androidProperties,
				},
			})
		})
		await phase('ios', async () => {
			run('zsh', [
				'scripts/build-ios-release-local.zsh', version, String(buildNumber), artifactsDirectory,
			], {
				cwd: APP,
				env: {
					ASC_KEY_ID: config.appleKeyId,
					ASC_ISSUER_ID: config.appleIssuerId,
					ASC_KEY_PATH: config.appleKeyPath,
				},
			})
		})
		await phase('desktop', async () => {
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
					ASC_KEY_ID: config.appleKeyId,
					ASC_ISSUER_ID: config.appleIssuerId,
					ASC_KEY_PATH: config.appleKeyPath,
					LOCAL_DESKTOP_DOCKER_IMAGE: config.desktopDockerImage,
					LOCAL_WINDOWS_ARTIFACT_DIRECTORY: windowsArtifactDirectory,
				},
			})
		})
		await assembleReleaseAssets({
			version,
			versionCode: buildNumber,
			sourceCommit,
			releaseTag,
			artifactsDirectory,
			notePath: join(REPO, 'docs', 'release-notes', `${version}.md`),
			publishedAt: state.publishedAt ?? new Date().toISOString(),
		}).then(async assembled => {
			state.publishedAt = assembled.publishedAt
			await saveState(statePath, state)
		})
		if (dryRun) {
			console.log(`Local dry run complete: ${artifactsDirectory}`)
			return
		}
		await phase('stores', () => uploadStores({
			version,
			buildNumber,
			artifactsDirectory,
			config,
			withAppPreview,
		}))
		await phase('public-release', async () => {
			publishBinaryRelease({ version, releaseTag, artifactsDirectory })
		})
		await phase('website', async () => {
			await copyFile(join(artifactsDirectory, 'android-release.json'), join(SITE, 'src', 'data', 'android-release.json'))
			await copyFile(join(artifactsDirectory, 'release.json'), join(SITE, 'src', 'data', 'desktop-release.json'))
			run('node', [
				'site/scripts/generate-release-history.mjs',
				'--repository', 'maxritter/bahnsparer',
				'--expect-version', version,
				'--output', 'site/src/data/release-history.json',
			])
			const changedPaths = state.gatesVerifiedAtCommit
				? run('git', ['diff', '--name-only', state.gatesVerifiedAtCommit, '--'], { capture: true })
					.stdout.split('\n').filter(Boolean)
				: []
			for (const [command, args] of siteVerificationCommands({
				verifiedSource: Boolean(state.gatesVerifiedAtCommit),
				changedPaths,
			})) run(command, args, { cwd: SITE })
			const siteTracked = run('git', ['ls-files', '--error-unmatch', 'site/src/data/android-release.json'], {
				capture: true,
				allowFailure: true,
			}).status === 0
			if (siteTracked) {
				run('git', ['add', '--',
					'site/src/data/android-release.json',
					'site/src/data/desktop-release.json',
					'site/src/data/release-history.json',
					'site/public/sitemap.xml',
				])
				const staged = run('git', ['diff', '--cached', '--quiet'], { allowFailure: true })
				if (staged.status === 1) {
					run('git', ['commit', '-m', `Publish Bahnsparer ${version} (build ${buildNumber}) [skip ci]`])
				} else if (staged.status !== 0) {
					throw new Error('Could not inspect staged website metadata')
				}
				run('git', ['push', 'origin', 'main'])
			}
			run('vercel', ['deploy', '--prod', '--yes'])
		})
		await phase('source-release', async () => {
			const tag = `v${version}`
			run('git', ['fetch', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], {
				capture: true,
				allowFailure: true,
			})
			const existingTag = run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], {
				capture: true,
				allowFailure: true,
			})
			if (existingTag.status !== 0) {
				run('git', ['tag', '-a', tag, 'HEAD', '-m', `Bahnsparer ${version}`])
				run('git', ['push', 'origin', `refs/tags/${tag}`])
			} else {
				const taggedCommit = run('git', ['rev-list', '-n', '1', tag], { capture: true }).stdout
				const headCommit = run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout
				if (taggedCommit !== headCommit) {
					throw new Error(`${tag} already points to ${taggedCommit}, not metadata commit ${headCommit}`)
				}
			}
			const sourceRelease = run('gh', ['release', 'view', tag], { capture: true, allowFailure: true })
			if (sourceRelease.status === 0) {
				run('gh', ['release', 'edit', tag, '--title', `Bahnsparer ${version}`, '--notes-file', join(artifactsDirectory, 'release-notes.md')])
			} else {
				run('gh', ['release', 'create', tag, '--verify-tag', '--title', `Bahnsparer ${version}`, '--notes-file', join(artifactsDirectory, 'release-notes.md')])
			}
		})
		await phase('readback', () => verifyPublicRelease({ version, releaseTag, artifactsDirectory }))
		console.log(`\nBahnsparer ${version} (${buildNumber}) released locally.`)
	} finally {
		await rm(lockPath, { recursive: true, force: true })
	}
}

main().catch(error => {
	console.error(error instanceof Error ? error.message : error)
	process.exit(1)
})
