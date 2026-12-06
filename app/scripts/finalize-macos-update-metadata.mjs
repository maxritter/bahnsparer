import { readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	assertDesktopUpdateMetadata,
	desktopArtifactIntegrity,
	verifyDesktopUpdateMetadata,
} from './verify-desktop-update-metadata.mjs'

const SEMVER = /^\d+\.\d+\.\d+$/

const uniqueLineIndex = (lines, pattern, description) => {
	const matches = lines.flatMap((line, index) => pattern.test(line) ? [index] : [])
	if (matches.length !== 1) {
		throw new Error(`latest-mac.yml must contain exactly one ${description}`)
	}
	return matches[0]
}

const filesSection = lines => {
	const start = uniqueLineIndex(lines, /^files:\s*$/, 'files section')
	let end = lines.length
	for (let index = start + 1; index < lines.length; index += 1) {
		if (/^\S/.test(lines[index])) {
			end = index
			break
		}
	}
	return { start, end }
}

const fileEntry = (lines, section, file) => {
	const urlPattern = new RegExp(`^  - url: ${file.replaceAll('.', '\\.')}\\s*$`)
	const start = uniqueLineIndex(
		lines.slice(section.start + 1, section.end),
		urlPattern,
		`files entry for ${file}`,
	) + section.start + 1
	let end = section.end
	for (let index = start + 1; index < section.end; index += 1) {
		if (/^  - /.test(lines[index])) {
			end = index
			break
		}
	}
	return { start, end }
}

const propertyIndex = (lines, entry, property, file) => uniqueLineIndex(
	lines.slice(entry.start + 1, entry.end),
	new RegExp(`^    ${property}:\\s+\\S+\\s*$`),
	`${property} field for ${file}`,
) + entry.start + 1

const topLevelValue = (lines, property) => {
	const index = uniqueLineIndex(lines, new RegExp(`^${property}:\\s+\\S+\\s*$`), `top-level ${property} field`)
	return { index, value: lines[index].slice(lines[index].indexOf(':') + 1).trim() }
}

const patchMetadata = ({ source, version, dmg, zip }) => {
	const lines = source.replaceAll('\r\n', '\n').split('\n')
	const authoredVersion = topLevelValue(lines, 'version').value
	if (authoredVersion !== version) {
		throw new Error(`latest-mac.yml names version ${authoredVersion}, expected ${version}`)
	}
	const section = filesSection(lines)
	for (const artifact of [zip, dmg]) {
		const entry = fileEntry(lines, section, artifact.file)
		lines[propertyIndex(lines, entry, 'sha512', artifact.file)] = `    sha512: ${artifact.sha512}`
		lines[propertyIndex(lines, entry, 'size', artifact.file)] = `    size: ${artifact.size}`
	}
	const path = topLevelValue(lines, 'path')
	if (path.value !== zip.file) {
		throw new Error(`latest-mac.yml top-level path must name ${zip.file}`)
	}
	lines[topLevelValue(lines, 'sha512').index] = `sha512: ${zip.sha512}`
	const result = lines.join('\n')
	assertDesktopUpdateMetadata({
		source: result,
		version,
		artifacts: [zip, dmg],
		primary: zip,
		channelName: 'latest-mac.yml',
	})
	return result
}

const artifactSet = async ({ version, dmg, zip }) => {
	const zipIntegrity = await desktopArtifactIntegrity(zip)
	const dmgIntegrity = await desktopArtifactIntegrity(dmg)
	return { dmg: dmgIntegrity, zip: zipIntegrity }
}

/** Verify latest-mac.yml against the finalized DMG and update ZIP bytes. */
export const verifyMacosUpdateMetadata = async ({ version, dmg, zip, channel }) => {
	const result = await verifyDesktopUpdateMetadata({
		version,
		channel,
		primaryArtifact: zip,
		artifactPaths: [zip, dmg],
	})
	return { zip: result.artifacts[0], dmg: result.artifacts[1] }
}

/** Refresh and verify latest-mac.yml after the DMG has been signed and stapled. */
export const finalizeMacosUpdateMetadata = async ({ version, dmg, zip, channel }) => {
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid release version: ${version}`)
	}
	const artifacts = await artifactSet({ version, dmg, zip })
	const source = await readFile(channel, 'utf8')
	const result = patchMetadata({ source, version, ...artifacts })
	await writeFile(channel, result)
	assertDesktopUpdateMetadata({
		source: await readFile(channel, 'utf8'),
		version,
		artifacts: [artifacts.zip, artifacts.dmg],
		primary: artifacts.zip,
		channelName: basename(channel),
	})
	return artifacts
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [version, dmg, zip, channel] = process.argv.slice(2)
	if (!version || !dmg || !zip || !channel) {
		console.error('usage: node scripts/finalize-macos-update-metadata.mjs <version> <dmg> <zip> <latest-mac.yml>')
		process.exit(2)
	}
	try {
		const artifacts = await finalizeMacosUpdateMetadata({ version, dmg, zip, channel })
		console.log(`Verified ${channel} against ${artifacts.zip.file} and ${artifacts.dmg.file}.`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
