import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyDesktopUpdateMetadata } from './verify-desktop-update-metadata.mjs'

const SEMVER = /^\d+\.\d+\.\d+$/
const SOURCE_COMMIT = /^[a-f0-9]{40}$/
const REPOSITORY = 'maxritter/bahnsparer'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

const readArtifact = async (directory, file) => {
	const path = join(directory, file)
	const fileStat = await stat(path)
	if (!fileStat.isFile() || fileStat.size <= 0) {
		throw new Error(`Release artifact is missing or empty: ${file}`)
	}
	const bytes = await readFile(path)
	return { file, path, bytes, sha256: sha256(bytes), size: bytes.length }
}

const releaseTagFor = (version, releaseTag) => {
	const escapedVersion = version.replaceAll('.', String.raw`\.`)
	const pattern = new RegExp(String.raw`^v${escapedVersion}(?:-build(?:[2-9]|[1-9]\d+))?$`)
	if (!pattern.test(releaseTag)) {
		throw new Error(`Release tag ${releaseTag} does not belong to version ${version}`)
	}
	return releaseTag
}

const releaseNote = async (notePath, version) => {
	const source = (await readFile(notePath, 'utf8')).replaceAll('\r\n', '\n')
	const lines = source.split('\n')
	if (lines[0] !== `# ${version}`) {
		throw new Error(`${notePath} does not start with # ${version}`)
	}
	const changelog = lines.slice(1).join('\n').trim()
	if (!changelog) {
		throw new Error(`${notePath} has no release text`)
	}
	if (changelog.length > 500) {
		throw new Error(`${notePath} has ${changelog.length} characters; Play allows 500`)
	}
	return changelog
}

const releaseUrl = (releaseTag, file) =>
	`https://github.com/${REPOSITORY}/releases/download/${releaseTag}/${file}`

/** Build public manifests and checksums from locally verified release packages. */
export const assembleReleaseAssets = async ({
	version,
	versionCode,
	sourceCommit,
	releaseTag = `v${version}`,
	artifactsDirectory,
	notePath,
	publishedAt = new Date().toISOString(),
}) => {
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid release version: ${version}`)
	}
	if (!Number.isSafeInteger(versionCode) || versionCode <= 0) {
		throw new Error(`Invalid release build number: ${versionCode}`)
	}
	if (!SOURCE_COMMIT.test(sourceCommit)) {
		throw new Error(`Invalid release source commit: ${sourceCommit}`)
	}
	if (new Date(publishedAt).toISOString() !== publishedAt) {
		throw new Error(`Invalid release publication date: ${publishedAt}`)
	}
	const tag = releaseTagFor(version, releaseTag)
	const changelog = await releaseNote(notePath, version)
	const root = resolve(artifactsDirectory)

	const files = {
		apk: `Bahnsparer-${version}-android.apk`,
		ipa: `Bahnsparer-${version}-ios.ipa`,
		dmg: `Bahnsparer-${version}-mac-universal.dmg`,
		macZip: `Bahnsparer-${version}-mac-universal.zip`,
		macBlockmap: `Bahnsparer-${version}-mac-universal.zip.blockmap`,
		exe: `Bahnsparer-${version}-win-x64.exe`,
		winBlockmap: `Bahnsparer-${version}-win-x64.exe.blockmap`,
		appImage: `Bahnsparer-${version}-linux-x64.AppImage`,
		macChannel: 'latest-mac.yml',
		winChannel: 'latest.yml',
		linuxChannel: 'latest-linux.yml',
	}

	const artifacts = Object.fromEntries(await Promise.all(
		Object.entries(files).map(async ([key, file]) => [key, await readArtifact(root, file)]),
	))

	await verifyDesktopUpdateMetadata({
		version,
		channel: artifacts.macChannel.path,
		primaryArtifact: artifacts.macZip.path,
		artifactPaths: [artifacts.macZip.path, artifacts.dmg.path],
	})
	await verifyDesktopUpdateMetadata({
		version,
		channel: artifacts.winChannel.path,
		primaryArtifact: artifacts.exe.path,
		artifactPaths: [artifacts.exe.path],
	})
	await verifyDesktopUpdateMetadata({
		version,
		channel: artifacts.linuxChannel.path,
		primaryArtifact: artifacts.appImage.path,
		artifactPaths: [artifacts.appImage.path],
	})

	const desktop = [
		{ platform: 'macos', arch: 'universal', format: 'dmg', artifact: artifacts.dmg },
		{ platform: 'windows', arch: 'x64', format: 'nsis', artifact: artifacts.exe },
		{ platform: 'linux', arch: 'x64', format: 'AppImage', artifact: artifacts.appImage },
	].map(({ artifact, ...target }) => ({
		...target,
		file: artifact.file,
		url: releaseUrl(tag, artifact.file),
		sha256: artifact.sha256,
		bytes: artifact.size,
	}))
	const manifest = {
		schemaVersion: 4,
		version,
		sourceCommit,
		publishedAt,
		artifacts: desktop,
	}
	const android = {
		version,
		versionCode,
		publishedAt,
		apk: {
			url: releaseUrl(tag, artifacts.apk.file),
			sha256: artifacts.apk.sha256,
			bytes: artifacts.apk.size,
		},
		changelog,
	}
	const checksumFiles = [
		artifacts.dmg,
		artifacts.exe,
		artifacts.appImage,
		artifacts.apk,
		artifacts.macZip,
		artifacts.macBlockmap,
		artifacts.winBlockmap,
		artifacts.macChannel,
		artifacts.winChannel,
		artifacts.linuxChannel,
	]
	const notes = [
		`# Bahnsparer ${version}`,
		'',
		changelog,
		'',
		'## Downloads',
		'',
		'- Android: https://play.google.com/store/apps/details?id=de.bahnsparer.app',
		`- Android without Google Play: ${artifacts.apk.file}`,
		'- iPhone and iPad: https://apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029',
		...desktop.map(artifact => `- ${artifact.platform} ${artifact.arch}: ${artifact.file}`),
		'',
		'Verify every download against SHA256SUMS.txt.',
		'',
	].join('\n')

	await Promise.all([
		writeFile(join(root, 'release.json'), `${JSON.stringify(manifest, null, 2)}\n`),
		writeFile(join(root, 'android-release.json'), `${JSON.stringify(android, null, 2)}\n`),
		writeFile(join(root, 'SHA256SUMS.txt'), `${checksumFiles
			.map(artifact => `${artifact.sha256}  ${artifact.file}`)
			.join('\n')}\n`),
		writeFile(join(root, 'release-notes.md'), notes),
	])

	return {
		version,
		versionCode,
		releaseTag: tag,
		publishedAt,
		artifacts: checksumFiles.map(artifact => basename(artifact.path)),
		manifest,
		android,
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const cliArguments = process.argv.slice(2)
	const [version, rawVersionCode, sourceCommit, releaseTag, artifactsDirectory, notePath] = cliArguments
	const versionCode = Number(rawVersionCode)
	const requiredArguments = [version, sourceCommit, releaseTag, artifactsDirectory, notePath]
	if (requiredArguments.some(value => !value)) {
		console.error('usage: assemble-release-assets.mjs <version> <versionCode> <sourceCommit> <releaseTag> <artifactsDir> <notePath>')
		process.exit(2)
	}
	try {
		const assembled = await assembleReleaseAssets({
			version,
			versionCode,
			sourceCommit,
			releaseTag,
			artifactsDirectory,
			notePath,
			publishedAt: process.env.PUBLISHED_AT || new Date().toISOString(),
		})
		console.log(`Assembled ${assembled.version} (${assembled.versionCode}) for ${assembled.releaseTag}.`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
