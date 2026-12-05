import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { writeUpdateMetadata } from '../../scripts/write-update-metadata.mjs'

const temporaryDirectories: string[] = []

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, {
		recursive: true,
		force: true,
	})))
})

describe('desktop update metadata', () => {
	it('describes the exact AppImage bytes in electron-updater format', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-update-metadata-'))
		temporaryDirectories.push(directory)
		const artifact = join(directory, 'Bahnsparer-1.9.0-linux-x64.AppImage')
		const output = join(directory, 'latest-linux.yml')
		const payload = Buffer.from('appimage fixture')
		const blockMap = deflateRawSync(Buffer.from(JSON.stringify({
			version: '2',
			files: [{ name: 'file', offset: 0, checksums: ['fixture'], sizes: [payload.length] }],
		})))
		const size = Buffer.alloc(4)
		size.writeUInt32BE(blockMap.length)
		const bytes = Buffer.concat([payload, blockMap, size])
		await writeFile(artifact, bytes)

		await writeUpdateMetadata({
			version: '1.9.0',
			artifact,
			output,
			releaseDate: '2026-08-24T11:34:00.000Z',
		})

		const sha512 = createHash('sha512').update(bytes).digest('base64')
		expect(await readFile(output, 'utf8')).toBe([
			'version: 1.9.0',
			'files:',
			'  - url: Bahnsparer-1.9.0-linux-x64.AppImage',
			`    sha512: ${sha512}`,
			`    size: ${bytes.length}`,
			`    blockMapSize: ${blockMap.length}`,
			'path: Bahnsparer-1.9.0-linux-x64.AppImage',
			`sha512: ${sha512}`,
			"releaseDate: '2026-08-24T11:34:00.000Z'",
			'',
		].join('\n'))
	})

	it('rejects an AppImage without a readable embedded blockmap', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-update-metadata-'))
		temporaryDirectories.push(directory)
		const artifact = join(directory, 'Bahnsparer-1.9.0-linux-x64.AppImage')
		await writeFile(artifact, Buffer.from('not an electron-builder AppImage'))

		await expect(writeUpdateMetadata({
			version: '1.9.0',
			artifact,
			output: join(directory, 'latest-linux.yml'),
		})).rejects.toThrow('embedded blockmap')
	})
})
