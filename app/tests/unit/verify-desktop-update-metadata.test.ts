import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyDesktopUpdateMetadata } from '../../scripts/verify-desktop-update-metadata.mjs'

const temporaryDirectories: string[] = []
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64')

const createFixture = async () => {
	const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-desktop-update-metadata-'))
	temporaryDirectories.push(directory)
	const version = '1.10.0'
	const zip = join(directory, `Bahnsparer-${version}-mac-universal.zip`)
	const dmg = join(directory, `Bahnsparer-${version}-mac-universal.dmg`)
	const channel = join(directory, 'latest-mac.yml')
	const zipBytes = Buffer.from('zip bytes')
	const dmgBytes = Buffer.from('dmg bytes')
	const metadata = [
		`version: ${version}`,
		'files:',
		`  - url: ${basename(zip)}`,
		`    sha512: ${sha512(zipBytes)}`,
		`    size: ${zipBytes.length}`,
		'    blockMapSize: 99',
		`  - url: ${basename(dmg)}`,
		`    sha512: ${sha512(dmgBytes)}`,
		`    size: ${dmgBytes.length}`,
		`path: ${basename(zip)}`,
		`sha512: ${sha512(zipBytes)}`,
		"releaseDate: '2026-08-26T05:00:00.000Z'",
		'',
	].join('\n')
	await Promise.all([
		writeFile(zip, zipBytes),
		writeFile(dmg, dmgBytes),
		writeFile(channel, metadata),
	])
	return { version, zip, dmg, channel, metadata }
}

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, {
		recursive: true,
		force: true,
	})))
})

describe('desktop update metadata verifier', () => {
	it('verifies every files entry and the primary compatibility fields', async () => {
		const fixture = await createFixture()

		await expect(verifyDesktopUpdateMetadata({
			version: fixture.version,
			channel: fixture.channel,
			primaryArtifact: fixture.zip,
			artifactPaths: [fixture.zip, fixture.dmg],
		})).resolves.toMatchObject({
			artifacts: [
				{ file: basename(fixture.zip), size: 9 },
				{ file: basename(fixture.dmg), size: 9 },
			],
			primary: { file: basename(fixture.zip) },
		})
	})

	it('rejects stale secondary integrity', async () => {
		const fixture = await createFixture()
		await writeFile(fixture.channel, fixture.metadata.replace(
			`    sha512: ${sha512(Buffer.from('dmg bytes'))}`,
			'    sha512: stale-dmg-hash',
		))

		await expect(verifyDesktopUpdateMetadata({
			version: fixture.version,
			channel: fixture.channel,
			primaryArtifact: fixture.zip,
			artifactPaths: [fixture.zip, fixture.dmg],
		})).rejects.toThrow(`latest-mac.yml has the wrong sha512 for ${basename(fixture.dmg)}`)
	})

	it('rejects unverified extra files', async () => {
		const fixture = await createFixture()
		await writeFile(fixture.channel, fixture.metadata.replace(
			`path: ${basename(fixture.zip)}`,
			[
				'  - url: unexpected.pkg',
				'    sha512: unexpected',
				'    size: 12',
				`path: ${basename(fixture.zip)}`,
			].join('\n'),
		))

		await expect(verifyDesktopUpdateMetadata({
			version: fixture.version,
			channel: fixture.channel,
			primaryArtifact: fixture.zip,
			artifactPaths: [fixture.zip, fixture.dmg],
		})).rejects.toThrow('latest-mac.yml files must be exactly')
	})

	it('rejects a primary path or hash that describes another artifact', async () => {
		const fixture = await createFixture()
		await writeFile(fixture.channel, fixture.metadata.replace(
			`path: ${basename(fixture.zip)}`,
			`path: ${basename(fixture.dmg)}`,
		))

		await expect(verifyDesktopUpdateMetadata({
			version: fixture.version,
			channel: fixture.channel,
			primaryArtifact: fixture.zip,
			artifactPaths: [fixture.zip, fixture.dmg],
		})).rejects.toThrow(`latest-mac.yml top-level path must name ${basename(fixture.zip)}`)
	})

	it('requires the exact embedded blockmap size for an AppImage', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-desktop-update-metadata-'))
		temporaryDirectories.push(directory)
		const version = '1.10.0'
		const appImage = join(directory, `Bahnsparer-${version}-linux-x64.AppImage`)
		const channel = join(directory, 'latest-linux.yml')
		const payload = Buffer.from('appimage bytes')
		const blockMap = deflateRawSync(Buffer.from(JSON.stringify({
			version: '2',
			files: [{ name: 'file', offset: 0, checksums: ['fixture'], sizes: [payload.length] }],
		})))
		const size = Buffer.alloc(4)
		size.writeUInt32BE(blockMap.length)
		const bytes = Buffer.concat([payload, blockMap, size])
		await writeFile(appImage, bytes)
		const metadata = [
			`version: ${version}`,
			'files:',
			`  - url: ${basename(appImage)}`,
			`    sha512: ${sha512(bytes)}`,
			`    size: ${bytes.length}`,
			`path: ${basename(appImage)}`,
			`sha512: ${sha512(bytes)}`,
			"releaseDate: '2026-08-26T05:00:00.000Z'",
			'',
		].join('\n')
		await writeFile(channel, metadata)

		await expect(verifyDesktopUpdateMetadata({
			version,
			channel,
			primaryArtifact: appImage,
			artifactPaths: [appImage],
		})).rejects.toThrow(`latest-linux.yml is missing blockMapSize for ${basename(appImage)}`)

		await writeFile(channel, metadata.replace(
			`    size: ${bytes.length}`,
			`    size: ${bytes.length}\n    blockMapSize: ${blockMap.length}`,
		))
		await expect(verifyDesktopUpdateMetadata({
			version,
			channel,
			primaryArtifact: appImage,
			artifactPaths: [appImage],
		})).resolves.toBeTruthy()
	})

	it.skipIf(!existsSync(resolve(repositoryRoot, '.github/workflows/release-desktop.yml')))(
		'runs the exact verifier in Windows and Linux package steps', async () => {
		const workflow = await readFile(
			resolve(repositoryRoot, '.github/workflows/release-desktop.yml'),
			'utf8',
		)
		const windows = workflow.slice(
			workflow.indexOf('- name: Prepare the installer'),
			workflow.indexOf('- name: Upload Windows package'),
		)
		const linux = workflow.slice(
			workflow.indexOf('- name: Prepare the AppImage'),
			workflow.indexOf('- name: Upload Linux package'),
		)

		expect(windows).toContain('node scripts/verify-desktop-update-metadata.mjs $env:VERSION $channel $artifact $artifact')
		expect(linux).toContain('node scripts/verify-desktop-update-metadata.mjs \\')
		expect(linux).toContain('"$VERSION" "$CHANNEL" "$APPIMAGE" "$APPIMAGE"')
	})
})
