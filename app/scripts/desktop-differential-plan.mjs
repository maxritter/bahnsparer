import { createRequire } from 'node:module'
import { open, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const { computeOperations, OperationKind } = require(
	'electron-updater/out/differentialDownloader/downloadPlanBuilder.js',
)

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

const blockMapBytes = blockMap => blockMap.files.reduce(
	(total, file) => total + file.sizes.reduce((sum, size) => sum + size, 0),
	0,
)

const validateBlockMap = (blockMap, source) => {
	if (blockMap?.version !== '2' || !Array.isArray(blockMap.files) || blockMap.files.length === 0) {
		throw new Error(`Unsupported blockmap in ${source}`)
	}
	for (const file of blockMap.files) {
		if (!Array.isArray(file.checksums) || !Array.isArray(file.sizes) ||
			file.checksums.length !== file.sizes.length || file.sizes.some(size => size <= 0)) {
			throw new Error(`Invalid blockmap entries in ${source}`)
		}
	}
	return blockMap
}

/** Read the gzip blockmap published beside an NSIS installer or macOS ZIP. */
export const readExternalBlockMap = async path => validateBlockMap(
	JSON.parse(gunzipSync(await readFile(path)).toString('utf8')),
	path,
)

/** Read the deflate blockmap electron-builder appends to an AppImage. */
export const readEmbeddedAppImageBlockMap = async path => {
	const artifactStat = await stat(path)
	if (!artifactStat.isFile() || artifactStat.size < 5) {
		throw new Error(`AppImage has no embedded blockmap: ${path}`)
	}
	const handle = await open(path, 'r')
	try {
		const trailer = Buffer.alloc(4)
		await readExact(handle, trailer, artifactStat.size - trailer.length, path)
		const metadataBytes = trailer.readUInt32BE(0)
		if (metadataBytes <= 0 || metadataBytes + trailer.length >= artifactStat.size) {
			throw new Error(`AppImage has an invalid embedded blockmap: ${path}`)
		}
		const compressed = Buffer.alloc(metadataBytes)
		await readExact(
			handle,
			compressed,
			artifactStat.size - trailer.length - metadataBytes,
			path,
		)
		return {
			blockMap: validateBlockMap(
				JSON.parse(inflateRawSync(compressed).toString('utf8')),
				path,
			),
			metadataBytes: metadataBytes + trailer.length,
			artifactBytes: artifactStat.size,
		}
	} finally {
		await handle.close()
	}
}

/** Calculate the exact changed-byte plan electron-updater will use. */
export const differentialPlan = ({ oldBlockMap, newBlockMap, artifactBytes, metadataBytes = 0 }) => {
	const operations = computeOperations(oldBlockMap, newBlockMap, {
		info: () => undefined,
		warn: () => undefined,
		error: () => undefined,
	})
	let copyBytes = 0
	let downloadBytes = metadataBytes
	for (const operation of operations) {
		const bytes = operation.end - operation.start
		if (operation.kind === OperationKind.COPY) {
			copyBytes += bytes
		} else {
			downloadBytes += bytes
		}
	}
	const plannedBytes = copyBytes + downloadBytes
	if (plannedBytes !== artifactBytes) {
		throw new Error(`Differential plan covers ${plannedBytes} bytes, artifact has ${artifactBytes}`)
	}
	return {
		artifactBytes,
		copyBytes,
		downloadBytes,
		downloadPercent: Number((downloadBytes / artifactBytes * 100).toFixed(1)),
		operations: operations.length,
	}
}

export const externalDifferentialPlan = async ({ oldArtifact, oldBlockMap, newArtifact, newBlockMap }) => {
	const [oldMap, newMap, newStat] = await Promise.all([
		readExternalBlockMap(oldBlockMap),
		readExternalBlockMap(newBlockMap),
		stat(newArtifact),
	])
	const oldStat = await stat(oldArtifact)
	if (blockMapBytes(oldMap) !== oldStat.size || blockMapBytes(newMap) !== newStat.size) {
		throw new Error('External blockmap sizes do not match their artifacts')
	}
	return differentialPlan({ oldBlockMap: oldMap, newBlockMap: newMap, artifactBytes: newStat.size })
}

export const appImageDifferentialPlan = async ({ oldArtifact, newArtifact }) => {
	const [oldImage, newImage] = await Promise.all([
		readEmbeddedAppImageBlockMap(oldArtifact),
		readEmbeddedAppImageBlockMap(newArtifact),
	])
	if (blockMapBytes(oldImage.blockMap) + oldImage.metadataBytes !== oldImage.artifactBytes ||
		blockMapBytes(newImage.blockMap) + newImage.metadataBytes !== newImage.artifactBytes) {
		throw new Error('Embedded blockmap sizes do not match their AppImages')
	}
	return differentialPlan({
		oldBlockMap: oldImage.blockMap,
		newBlockMap: newImage.blockMap,
		artifactBytes: newImage.artifactBytes,
		metadataBytes: newImage.metadataBytes,
	})
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	const [mode, ...paths] = process.argv.slice(2)
	try {
		const result = mode === 'appimage' && paths.length === 2
			? await appImageDifferentialPlan({ oldArtifact: paths[0], newArtifact: paths[1] })
			: mode === 'external' && paths.length === 4
				? await externalDifferentialPlan({
					oldArtifact: paths[0], oldBlockMap: paths[1],
					newArtifact: paths[2], newBlockMap: paths[3],
				})
				: null
		if (!result) {
			throw new Error(
				'usage: desktop-differential-plan.mjs appimage <old> <new> | external <old> <old.blockmap> <new> <new.blockmap>',
			)
		}
		console.log(JSON.stringify(result))
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	}
}
