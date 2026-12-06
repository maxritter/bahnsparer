// Local release configuration and the read-only preflight that must pass before
// release-local.mjs builds or publishes anything.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { APP, REPO, REPOSITORY, existingFile, readJson, run } from './release-local-shell.mjs'

const REQUIRED_COMMANDS = [
	'git', 'gh', 'node', 'npm', 'bun', 'java', 'keytool', 'xcodebuild', 'codesign',
	'xcrun', 'spctl', 'docker', 'trivy', 'vercel', 'curl',
]
const DEVELOPER_ID = 'Developer ID Application: Maximilian Ritter (T9RHL46525)'

export const readLocalConfig = async () => {
	const mcp = await readJson(join(REPO, '.mcp.json'))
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
	if (result.status !== 0) {
		throw new Error(`Required local command is missing: ${command}`)
	}
}

const checkLocalInputs = async config => {
	for (const command of REQUIRED_COMMANDS) {
		checkCommand(command)
	}
	for (const path of [
		config.appleKeyPath,
		config.playServiceAccountPath,
		config.androidKeystore,
		config.androidProperties,
	]) {
		if (!(await existingFile(path))) {
			throw new Error(`Required local release input is missing: ${path}`)
		}
	}
}

const checkVersionAndNote = async (version, releaseTag) => {
	const authored = (await readJson(join(APP, 'package.json'))).version
	if (version !== authored) {
		throw new Error(`Requested ${version}, but app/package.json contains ${authored}`)
	}
	const note = (await readFile(join(REPO, 'docs', 'release-notes', `${version}.md`), 'utf8'))
		.replaceAll('\r\n', '\n')
	const changelog = note.replace(/^#[^\n]*\n/, '').trim()
	if (!note.startsWith(`# ${version}\n`) || !changelog || changelog.length > 500) {
		throw new Error(`docs/release-notes/${version}.md is missing, mismatched or longer than 500 characters`)
	}
	const escapedVersion = version.replaceAll('.', String.raw`\.`)
	if (!new RegExp(String.raw`^v${escapedVersion}(?:-build(?:[2-9]|[1-9]\d+))?$`).test(releaseTag)) {
		throw new Error(`Release tag ${releaseTag} does not belong to ${version}`)
	}
}

const gitOutput = args => run('git', args, { capture: true }).stdout

const checkGitState = requireClean => {
	if (gitOutput(['branch', '--show-current']) !== 'main') {
		throw new Error('Local releases run only from main')
	}
	if (!requireClean) {
		return
	}
	if (gitOutput(['status', '--porcelain'])) {
		throw new Error('Local release requires a clean worktree')
	}
	if (gitOutput(['rev-parse', 'HEAD']) !== gitOutput(['rev-parse', 'origin/main'])) {
		throw new Error('Local main must match origin/main before release')
	}
}

const checkServicesAndImages = async config => {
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
}

const checkSigningAndReleases = () => {
	const loginKeychain = run('security', ['default-keychain', '-d', 'user'], { capture: true })
		.stdout.replaceAll('"', '').trim()
	const identities = run('security', [
		'find-identity', '-v', '-p', 'codesigning', loginKeychain,
	], { capture: true }).stdout
	if (!identities.includes(DEVELOPER_ID)) {
		throw new Error('Local keychain has no Bahnsparer Developer ID Application identity')
	}
	const immutable = run('gh', [
		'api', `repos/${REPOSITORY}/immutable-releases`,
		'-H', 'X-GitHub-Api-Version: 2026-03-10',
	], { capture: true })
	if (JSON.parse(immutable.stdout).enabled !== false) {
		throw new Error(`Disable immutable releases in ${REPOSITORY} before local publishing`)
	}
}

export const preflight = async ({ version, releaseTag, config, requireClean }) => {
	await checkLocalInputs(config)
	await checkVersionAndNote(version, releaseTag)
	checkGitState(requireClean)
	await checkServicesAndImages(config)
	checkSigningAndReleases()
}
