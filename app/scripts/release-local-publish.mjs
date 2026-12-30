// The publishing phases of release-local.mjs: the public GitHub release, the
// website metadata, the source tag and release, and the anonymous read-back.

import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { siteVerificationCommands } from './release-site-verification.mjs'
import { APP, REPOSITORY, SITE, readJson, run, sha256File } from './release-local-shell.mjs'

const RELEASE_NOTES = 'release-notes.md'
const RELEASE_JSON = 'release.json'
const SHA256SUMS = 'SHA256SUMS.txt'
const IN_REPOSITORY = ['--repo', REPOSITORY]
const ANDROID_RELEASE_JSON = 'android-release.json'
const SITE_ANDROID_RELEASE = 'site/src/data/android-release.json'

const releaseTitle = version => `Bahnsparer ${version}`

const titleAndNotes = (version, notesFile) => ['--title', releaseTitle(version), '--notes-file', notesFile]

export const publishBinaryRelease = ({ version, releaseTag, artifactsDirectory }) => {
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
		SHA256SUMS,
		ANDROID_RELEASE_JSON,
		RELEASE_JSON,
	].map(file => join(artifactsDirectory, file))
	const notesFile = join(artifactsDirectory, RELEASE_NOTES)
	const existing = run('gh', ['release', 'view', releaseTag, ...IN_REPOSITORY], {
		capture: true,
		allowFailure: true,
	})
	if (existing.status === 0) {
		run('gh', ['release', 'upload', releaseTag, ...publicFiles, ...IN_REPOSITORY, '--clobber'])
		run('gh', [
			'release', 'edit', releaseTag,
			...IN_REPOSITORY,
			...titleAndNotes(version, notesFile),
			'--draft=false',
			'--latest',
		])
		return
	}
	run('gh', [
		'release', 'create', releaseTag,
		...publicFiles,
		...IN_REPOSITORY,
		'--target', 'main',
		...titleAndNotes(version, notesFile),
		'--draft',
	])
	run('gh', [
		'release', 'edit', releaseTag,
		...IN_REPOSITORY,
		'--draft=false',
		'--latest',
	])
}

const downloadPublicFile = (releaseTag, file, target) => {
	run('curl', [
		'--proto', '=https', '--tlsv1.2', '--fail', '--location', '--retry', '5',
		`https://github.com/${REPOSITORY}/releases/download/${releaseTag}/${file}`,
		'--output', target,
	])
}

const verifyPublicChecksums = async (sums, releaseTag, readbackDirectory) => {
	for (const line of sums) {
		const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line)
		if (!match) {
			throw new Error(`Invalid SHA256SUMS line: ${line}`)
		}
		const [, expected, file] = match
		const target = join(readbackDirectory, file)
		downloadPublicFile(releaseTag, file, target)
		if (await sha256File(target) !== expected) {
			throw new Error(`Public checksum mismatch: ${file}`)
		}
	}
}

export const verifyPublicRelease = async ({ version, releaseTag, artifactsDirectory }) => {
	const sums = (await readFile(join(artifactsDirectory, SHA256SUMS), 'utf8')).trim().split('\n')
	const readbackDirectory = await mkdtemp(join(artifactsDirectory, '.readback-'))
	try {
		await checkPublicFiles({ version, releaseTag, artifactsDirectory, readbackDirectory, sums })
	} finally {
		await rm(readbackDirectory, { recursive: true, force: true })
	}
}

const checkPublicFiles = async ({ version, releaseTag, artifactsDirectory, readbackDirectory, sums }) => {
	for (const file of [RELEASE_JSON, ANDROID_RELEASE_JSON, SHA256SUMS]) {
		const target = join(readbackDirectory, file)
		downloadPublicFile(releaseTag, file, target)
		if (await sha256File(target) !== await sha256File(join(artifactsDirectory, file))) {
			throw new Error(`Public metadata mismatch: ${file}`)
		}
	}
	await verifyPublicChecksums(sums, releaseTag, readbackDirectory)
	const publicDmg = join(readbackDirectory, `Bahnsparer-${version}-mac-universal.dmg`)
	run('codesign', ['--verify', '--strict', '--verbose=2', publicDmg])
	run('xcrun', ['stapler', 'validate', publicDmg])
	run('spctl', ['--assess', '--verbose=4', '--type', 'open', '--context', 'context:primary-signature', publicDmg])
	const manifest = await readJson(join(artifactsDirectory, RELEASE_JSON))
	const homepage = run('curl', ['-fsSL', 'https://bahnsparer.de/'], { capture: true }).stdout
	const mac = manifest.artifacts.find(artifact => artifact.platform === 'macos')
	if (!homepage.includes(`bahnsparer-desktop-release`) || !homepage.includes(mac.sha256)) {
		throw new Error('bahnsparer.de does not expose the published desktop release hash')
	}
	run('node', ['scripts/asc.mjs', 'status'], { cwd: APP })
}

const commitWebsiteMetadata = (version, buildNumber) => {
	run('git', ['add', '--',
		SITE_ANDROID_RELEASE,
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

export const publishWebsite = async ({ version, buildNumber, artifactsDirectory, gatesVerifiedAtCommit }) => {
	await copyFile(join(artifactsDirectory, ANDROID_RELEASE_JSON), join(SITE, 'src', 'data', ANDROID_RELEASE_JSON))
	await copyFile(join(artifactsDirectory, RELEASE_JSON), join(SITE, 'src', 'data', 'desktop-release.json'))
	run('node', [
		'site/scripts/generate-release-history.mjs',
		'--repository', REPOSITORY,
		'--expect-version', version,
		'--output', 'site/src/data/release-history.json',
	])
	const changedPaths = gatesVerifiedAtCommit
		? run('git', ['diff', '--name-only', gatesVerifiedAtCommit, '--'], { capture: true })
			.stdout.split('\n').filter(Boolean)
		: []
	for (const [command, args] of siteVerificationCommands({
		verifiedSource: Boolean(gatesVerifiedAtCommit),
		changedPaths,
	})) {
		run(command, args, { cwd: SITE })
	}
	const siteTracked = run('git', ['ls-files', '--error-unmatch', SITE_ANDROID_RELEASE], {
		capture: true,
		allowFailure: true,
	}).status === 0
	if (siteTracked) {
		commitWebsiteMetadata(version, buildNumber)
	}
	run('vercel', ['deploy', '--prod', '--yes'])
}

const ensureSourceTag = (version, tag) => {
	run('git', ['fetch', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], {
		capture: true,
		allowFailure: true,
	})
	const existingTag = run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], {
		capture: true,
		allowFailure: true,
	})
	if (existingTag.status === 0) {
		const taggedCommit = run('git', ['rev-list', '-n', '1', tag], { capture: true }).stdout
		const headCommit = run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout
		if (taggedCommit !== headCommit) {
			throw new Error(`${tag} already points to ${taggedCommit}, not metadata commit ${headCommit}`)
		}
		return
	}
	run('git', ['tag', '-a', tag, 'HEAD', '-m', releaseTitle(version)])
	run('git', ['push', 'origin', `refs/tags/${tag}`])
}

export const publishSourceRelease = ({ version, artifactsDirectory }) => {
	const tag = `v${version}`
	ensureSourceTag(version, tag)
	const notesFile = join(artifactsDirectory, RELEASE_NOTES)
	const sourceRelease = run('gh', ['release', 'view', tag], { capture: true, allowFailure: true })
	if (sourceRelease.status === 0) {
		run('gh', ['release', 'edit', tag, ...titleAndNotes(version, notesFile)])
	} else {
		run('gh', ['release', 'create', tag, '--verify-tag', ...titleAndNotes(version, notesFile)])
	}
}
