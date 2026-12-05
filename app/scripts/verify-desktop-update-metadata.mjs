import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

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
		if (bytesRead === 0) throw new Error(`AppImage ended unexpectedly: ${artifact}`)
		offset += bytesRead
	}
}

const uniqueLineIndex = (lines, pattern, description, channelName) => {
	const matches = lines.flatMap((line, index) => pattern.test(line) ? [index] : [])
	if (matches.length !== 1) {
		throw new Error(`${channelName} must contain exactly one ${description}`)
	}
	return matches[0]
}

const topLevelValue = (lines, property, channelName) => {
	const index = uniqueLineIndex(
		lines,
		new RegExp(`^${property}:\\s+\\S+\\s*$`),
		`top-level ${property} field`,
		channelName,
	)
	return lines[index].slice(lines[index].indexOf(':') + 1).trim()
}

const filesSection = (lines, channelName) => {
	const start = uniqueLineIndex(lines, /^files:\s*$/, 'files section', channelName)
	let end = lines.length
	for (let index = start + 1; index < lines.length; index += 1) {
		if (/^\S/.test(lines[index])) {
			end = index
			break
		}
	}
	return { start, end }
}

const filesEntries = (lines, channelName) => {
	const section = filesSection(lines, channelName)
	const entries = []
	for (let index = section.start + 1; index < section.end; index += 1) {
		const match = lines[index].match(/^  - url:\s+(\S+)\s*$/)
		if (!match) continue
		let end = section.end
		for (let candidate = index + 1; candidate < section.end; candidate += 1) {
			if (/^  - /.test(lines[candidate])) {
				end = candidate
				break
			}
		}
		entries.push({ file: match[1], start: index, end })
	}
	const listItems = lines.slice(section.start + 1, section.end).filter(line => /^  - /.test(line))
	if (entries.length !== listItems.length) {
		throw new Error(`${channelName} contains an unsupported files entry`)
	}
	return entries
}

const entryValue = (lines, entry, property, channelName) => {
	const relativeIndex = uniqueLineIndex(
		lines.slice(entry.start + 1, entry.end),
		new RegExp(`^    ${property}:\\s+\\S+\\s*$`),
		`${property} field for ${entry.file}`,
		channelName,
	)
	const line = lines[entry.start + 1 + relativeIndex]
	return line.slice(line.indexOf(':') + 1).trim()
}

const optionalEntryValue = (lines, entry, property, channelName) => {
	const matches = lines.slice(entry.start + 1, entry.end)
		.flatMap((line, index) => new RegExp(`^    ${property}:\\s+\\S+\\s*$`).test(line) ? [index] : [])
	if (matches.length > 1) {
		throw new Error(`${channelName} must contain at most one ${property} field for ${entry.file}`)
	}
	if (matches.length === 0) return null
	const line = lines[entry.start + 1 + matches[0]]
	return line.slice(line.indexOf(':') + 1).trim()
}

/** Read and validate the blockmap electron-builder appends to an AppImage. */
export const appImageEmbeddedBlockMapSize = async (artifact, artifactSize) => {
	if (artifactSize < 5) throw new Error(`AppImage has no embedded blockmap: ${artifact}`)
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
	if (!SAFE_FILE.test(file)) throw new Error(`Unsafe update artifact name: ${file}`)
	const artifactStat = await stat(artifact)
	if (!artifactStat.isFile()) throw new Error(`Update artifact is not a file: ${artifact}`)
	if (artifactStat.size === 0) throw new Error(`Update artifact is empty: ${artifact}`)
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

/** Assert exact artifact integrity and primary compatibility fields in an updater feed. */
export const assertDesktopUpdateMetadata = ({
	source,
	version,
	artifacts,
	primary,
	channelName = 'desktop update metadata',
}) => {
	if (!SEMVER.test(version)) throw new Error(`Invalid release version: ${version}`)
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
		const entry = entries.find(candidate => candidate.file === artifact.file)
		if (!entry) throw new Error(`${channelName} is missing ${artifact.file}`)
		if (entryValue(lines, entry, 'sha512', channelName) !== artifact.sha512) {
			throw new Error(`${channelName} has the wrong sha512 for ${artifact.file}`)
		}
		if (entryValue(lines, entry, 'size', channelName) !== String(artifact.size)) {
			throw new Error(`${channelName} has the wrong size for ${artifact.file}`)
		}
		if (artifact.blockMapSize !== undefined) {
			const stated = optionalEntryValue(lines, entry, 'blockMapSize', channelName)
			if (stated === null) {
				throw new Error(`${channelName} is missing blockMapSize for ${artifact.file}`)
			}
			if (stated !== String(artifact.blockMapSize)) {
				throw new Error(`${channelName} has the wrong blockMapSize for ${artifact.file}`)
			}
		}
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
	if (!primary) throw new Error(`Primary update artifact ${primaryFile} is not in the files list`)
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
