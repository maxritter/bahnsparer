import { writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopArtifactIntegrity } from './verify-desktop-update-metadata.mjs'

const SEMVER = /^\d+\.\d+\.\d+$/
const SAFE_FILE = /^[A-Za-z0-9._-]+$/

/** Write the update manifest for an already verified desktop artifact. */
export const writeUpdateMetadata = async ({
	version,
	artifact,
	output,
	releaseDate = new Date().toISOString(),
}) => {
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid release version: ${version}`)
	}
	const file = basename(artifact)
	if (!SAFE_FILE.test(file)) {
		throw new Error(`Unsafe update artifact name: ${file}`)
	}
	const normalizedReleaseDate = new Date(releaseDate).toISOString()
	if (normalizedReleaseDate !== releaseDate) {
		throw new Error(`Release date must be an ISO timestamp: ${releaseDate}`)
	}

	const integrity = await desktopArtifactIntegrity(artifact)
	const { sha512, size, blockMapSize } = integrity
	const metadata = [
		`version: ${version}`,
		'files:',
		`  - url: ${file}`,
		`    sha512: ${sha512}`,
		`    size: ${size}`,
		...(blockMapSize === undefined ? [] : [`    blockMapSize: ${blockMapSize}`]),
		`path: ${file}`,
		`sha512: ${sha512}`,
		`releaseDate: '${releaseDate}'`,
		'',
	].join('\n')
	await writeFile(output, metadata)
	return { file, sha512, size, ...(blockMapSize === undefined ? {} : { blockMapSize }) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [version, artifact, output] = process.argv.slice(2)
	if (!version || !artifact || !output) {
		console.error('usage: node scripts/write-update-metadata.mjs <version> <artifact> <output>')
		process.exit(2)
	}
	try {
		const result = await writeUpdateMetadata({ version, artifact, output })
		console.log(`Wrote ${output} for ${result.file} (${result.size} bytes).`)
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
