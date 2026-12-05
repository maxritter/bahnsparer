import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
	finalizeMacosUpdateMetadata,
	verifyMacosUpdateMetadata,
} from '../../scripts/finalize-macos-update-metadata.mjs'

const temporaryDirectories: string[] = []
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64')

const createFixture = async () => {
	const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-macos-update-metadata-'))
	temporaryDirectories.push(directory)
	const version = '1.10.0'
	const dmg = join(directory, `Bahnsparer-${version}-mac-universal.dmg`)
	const zip = join(directory, `Bahnsparer-${version}-mac-universal.zip`)
	const channel = join(directory, 'latest-mac.yml')
	const originalDmg = Buffer.from('dmg before signing')
	const finalDmg = Buffer.from('dmg after signing, notarization and stapling')
	const finalZip = Buffer.from('final update zip')
	await Promise.all([
		writeFile(dmg, finalDmg),
		writeFile(zip, finalZip),
		writeFile(channel, [
			`version: ${version}`,
			'files:',
			`  - url: ${zip.split('/').at(-1)}`,
			`    sha512: ${sha512(finalZip)}`,
			`    size: ${finalZip.length}`,
			'    blockMapSize: 321',
			`  - url: ${dmg.split('/').at(-1)}`,
			`    sha512: ${sha512(originalDmg)}`,
			`    size: ${originalDmg.length}`,
			`path: ${zip.split('/').at(-1)}`,
			`sha512: ${sha512(finalZip)}`,
			"releaseDate: '2026-08-26T05:00:00.000Z'",
			'releaseNotes: Metadata outside artifact integrity stays intact.',
			'',
		].join('\n')),
	])
	return { version, dmg, zip, channel, finalDmg, finalZip }
}

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, {
		recursive: true,
		force: true,
	})))
})

describe('finalized macOS update metadata', () => {
	it('replaces stale DMG integrity after stapling and verifies both artifacts', async () => {
		const fixture = await createFixture()

		await finalizeMacosUpdateMetadata(fixture)

		const metadata = await readFile(fixture.channel, 'utf8')
		expect(metadata).toContain(`    sha512: ${sha512(fixture.finalDmg)}`)
		expect(metadata).toContain(`    size: ${fixture.finalDmg.length}`)
		expect(metadata).toContain(`    sha512: ${sha512(fixture.finalZip)}`)
		expect(metadata).toContain(`sha512: ${sha512(fixture.finalZip)}`)
		expect(metadata).toContain('    blockMapSize: 321')
		expect(metadata).toContain("releaseDate: '2026-08-26T05:00:00.000Z'")
		expect(metadata).toContain('releaseNotes: Metadata outside artifact integrity stays intact.')
		await expect(verifyMacosUpdateMetadata(fixture)).resolves.toMatchObject({
			dmg: { size: fixture.finalDmg.length },
			zip: { size: fixture.finalZip.length },
		})
	})

	it('rejects a stale manifest before it can be uploaded', async () => {
		const fixture = await createFixture()

		await expect(verifyMacosUpdateMetadata(fixture)).rejects.toThrow(
			`latest-mac.yml has the wrong sha512 for ${fixture.dmg.split('/').at(-1)}`,
		)
	})

	it('does not rewrite metadata when the expected DMG entry is absent', async () => {
		const fixture = await createFixture()
		const original = (await readFile(fixture.channel, 'utf8')).replace(
			`  - url: ${fixture.dmg.split('/').at(-1)}`,
			'  - url: unexpected.dmg',
		)
		await writeFile(fixture.channel, original)

		await expect(finalizeMacosUpdateMetadata(fixture)).rejects.toThrow(
			`latest-mac.yml must contain exactly one files entry for ${fixture.dmg.split('/').at(-1)}`,
		)
		expect(await readFile(fixture.channel, 'utf8')).toBe(original)
	})

	it('rejects an invalid version before rewriting the channel', async () => {
		const fixture = await createFixture()
		const original = await readFile(fixture.channel, 'utf8')

		await expect(finalizeMacosUpdateMetadata({
			...fixture,
			version: '1.10',
		})).rejects.toThrow('Invalid release version: 1.10')
		expect(await readFile(fixture.channel, 'utf8')).toBe(original)
	})

	it.skipIf(!existsSync(resolve(repositoryRoot, '.github/workflows/release-desktop.yml')))(
		'runs finalization after DMG stapling and before artifact upload', async () => {
		const workflow = await readFile(
			resolve(repositoryRoot, '.github/workflows/release-desktop.yml'),
			'utf8',
		)
		const macosArtifactStep = workflow.slice(
			workflow.indexOf('- name: Verify signing state and start DMG notarization'),
			workflow.indexOf('- name: Remove any remaining macOS signing credentials'),
		)
		const staple = macosArtifactStep.indexOf('xcrun stapler staple "$ARTIFACT"')
		const finalize = macosArtifactStep.indexOf('node scripts/finalize-macos-update-metadata.mjs')

		expect(staple).toBeGreaterThan(-1)
		expect(finalize).toBeGreaterThan(staple)
		expect(macosArtifactStep.slice(finalize)).toContain('"$VERSION" "$ARTIFACT" "$UPDATE_ZIP" "$CHANNEL"')
	})
})
