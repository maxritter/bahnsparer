import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import {
	entryValue, filesEntries, optionalEntryValue, topLevelValue,
} from './verify-desktop-update-metadata-feed.mjs'

const SEMVER = /^\d+\.\d+\.\d+$/
const SAFE_FILE = /^[A-Za-z0-9._-]+$/

const readExact = async (handle, buffer, position, artifact) => {
	let offset = 0
	while (offset < buffer.length) {
		const { bytesRead } = await handle.read(
			buffer,
			offset,
			buffer.length - offset,
			position + offset,
		)
		if (bytesRead === 0) {
			throw new Error(`AppImage ended unexpectedly: ${artifact}`)
		}
		offset += bytesRead
	}
}

/** Read and validate the blockmap electron-builder appends to an AppImage. */
export const appImageEmbeddedBlockMapSize = async (artifact, artifactSize) => {
	if (artifactSize < 5) {
		throw new Error(`AppImage has no embedded blockmap: ${artifact}`)
	}
	const handle = await open(artifact, 'r')
	try {
		const trailer = Buffer.alloc(4)
		await readExact(handle, trailer, artifactSize - trailer.length, artifact)
		const blockMapSize = trailer.readUInt32BE(0)
		if (blockMapSize <= 0 || blockMapSize + trailer.length >= artifactSize) {
			throw new Error(`AppImage has an invalid embedded blockmap size: ${artifact}`)
		}
		const compressed = Buffer.alloc(blockMapSize)
		await readExact(
			handle,
			compressed,
			artifactSize - trailer.length - blockMapSize,
			artifact,
		)
		let blockMap
		try {
			blockMap = JSON.parse(inflateRawSync(compressed).toString('utf8'))
		} catch {
			throw new Error(`AppImage has an unreadable embedded blockmap: ${artifact}`)
		}
		if (blockMap?.version !== '2' || !Array.isArray(blockMap.files) || blockMap.files.length === 0) {
			throw new Error(`AppImage has an unsupported embedded blockmap: ${artifact}`)
		}
		return blockMapSize
	} finally {
		await handle.close()
	}
}

/** Stream the SHA-512 and size of one immutable desktop update artifact. */
export const desktopArtifactIntegrity = async artifact => {
	const file = basename(artifact)
	if (!SAFE_FILE.test(file)) {
		throw new Error(`Unsafe update artifact name: ${file}`)
	}
	const artifactStat = await stat(artifact)
	if (!artifactStat.isFile()) {
		throw new Error(`Update artifact is not a file: ${artifact}`)
	}
	if (artifactStat.size === 0) {
		throw new Error(`Update artifact is empty: ${artifact}`)
	}
	const hash = createHash('sha512')
	let bytesRead = 0
	for await (const chunk of createReadStream(artifact)) {
		hash.update(chunk)
		bytesRead += chunk.length
	}
	if (bytesRead !== artifactStat.size) {
		throw new Error(`Update artifact changed while hashing: ${artifact}`)
	}
	const blockMapSize = file.toLowerCase().endsWith('.appimage')
		? await appImageEmbeddedBlockMapSize(artifact, artifactStat.size)
		: null
	return {
		file,
		sha512: hash.digest('base64'),
		size: artifactStat.size,
		...(blockMapSize === null ? {} : { blockMapSize }),
	}
}

/** The release version and artifact list are well-formed before the feed is read. */
const assertArtifactList = (version, artifacts, primary) => {
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid release version: ${version}`)
	}
	if (!Array.isArray(artifacts) || artifacts.length === 0) {
		throw new Error('At least one desktop update artifact is required')
	}
	const expectedFiles = artifacts.map(artifact => artifact.file)
	if (new Set(expectedFiles).size !== expectedFiles.length) {
		throw new Error('Desktop update artifact names must be unique')
	}
	if (!expectedFiles.includes(primary.file)) {
		throw new Error(`Primary update artifact ${primary.file} is not in the files list`)
	}
	return expectedFiles
}

const assertBlockMapSize = (lines, entry, artifact, channelName) => {
	if (artifact.blockMapSize === undefined) {
		return
	}
	const stated = optionalEntryValue(lines, entry, 'blockMapSize', channelName)
	if (stated === null) {
		throw new Error(`${channelName} is missing blockMapSize for ${artifact.file}`)
	}
	if (stated !== String(artifact.blockMapSize)) {
		throw new Error(`${channelName} has the wrong blockMapSize for ${artifact.file}`)
	}
}

const assertArtifactEntry = (lines, entries, artifact, channelName) => {
	const entry = entries.find(candidate => candidate.file === artifact.file)
	if (!entry) {
		throw new Error(`${channelName} is missing ${artifact.file}`)
	}
	if (entryValue(lines, entry, 'sha512', channelName) !== artifact.sha512) {
		throw new Error(`${channelName} has the wrong sha512 for ${artifact.file}`)
	}
	if (entryValue(lines, entry, 'size', channelName) !== String(artifact.size)) {
		throw new Error(`${channelName} has the wrong size for ${artifact.file}`)
	}
	assertBlockMapSize(lines, entry, artifact, channelName)
}

/** Assert exact artifact integrity and primary compatibility fields in an updater feed. */
export const assertDesktopUpdateMetadata = ({
	source,
	version,
	artifacts,
	primary,
	channelName = 'desktop update metadata',
}) => {
	const expectedFiles = assertArtifactList(version, artifacts, primary)
	const lines = source.replaceAll('\r\n', '\n').split('\n')
	const authoredVersion = topLevelValue(lines, 'version', channelName)
	if (authoredVersion !== version) {
		throw new Error(`${channelName} names version ${authoredVersion}, expected ${version}`)
	}
	const entries = filesEntries(lines, channelName)
	const actualFiles = entries.map(entry => entry.file)
	if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
		throw new Error(
			`${channelName} files must be exactly ${expectedFiles.join(', ')}, got ${actualFiles.join(', ')}`,
		)
	}
	for (const artifact of artifacts) {
		assertArtifactEntry(lines, entries, artifact, channelName)
	}
	if (topLevelValue(lines, 'path', channelName) !== primary.file) {
		throw new Error(`${channelName} top-level path must name ${primary.file}`)
	}
	if (topLevelValue(lines, 'sha512', channelName) !== primary.sha512) {
		throw new Error(`${channelName} top-level sha512 must describe ${primary.file}`)
	}
}

/** Verify a latest*.yml feed against exact local desktop artifact bytes. */
export const verifyDesktopUpdateMetadata = async ({
	version,
	channel,
	primaryArtifact,
	artifactPaths,
}) => {
	const artifacts = []
	for (const artifactPath of artifactPaths) {
		artifacts.push(await desktopArtifactIntegrity(artifactPath))
	}
	const primaryFile = basename(primaryArtifact)
	const primary = artifacts.find(artifact => artifact.file === primaryFile)
	if (!primary) {
		throw new Error(`Primary update artifact ${primaryFile} is not in the files list`)
	}
	const source = await readFile(channel, 'utf8')
	assertDesktopUpdateMetadata({
		source,
		version,
		artifacts,
		primary,
		channelName: basename(channel),
	})
	return { artifacts, primary }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [version, channel, primaryArtifact, ...artifactPaths] = process.argv.slice(2)
	if (!version || !channel || !primaryArtifact || artifactPaths.length === 0) {
		console.error('usage: node scripts/verify-desktop-update-metadata.mjs <version> <latest.yml> <primary-artifact> <artifact>...')
		process.exit(2)
	}
	try {
		const result = await verifyDesktopUpdateMetadata({
			version,
			channel,
			primaryArtifact,
			artifactPaths,
		})
		console.log(`Verified ${channel} against ${result.artifacts.map(artifact => artifact.file).join(', ')}.`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
