import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { assembleReleaseAssets } from '../../scripts/assemble-release-assets.mjs'

const temporaryDirectories: string[] = []
const sha512 = (value: string | Buffer): string =>
	createHash('sha512').update(value).digest('base64')

const channel = (
	version: string,
	files: Array<{ file: string; value: string | Buffer; blockMapSize?: number }>,
): string => [
	`version: ${version}`,
	'files:',
	...files.flatMap(({ file, value, blockMapSize }) => [
		`  - url: ${file}`,
		`    sha512: ${sha512(value)}`,
		`    size: ${Buffer.byteLength(value)}`,
		...(blockMapSize === undefined ? [] : [`    blockMapSize: ${blockMapSize}`]),
	]),
	`path: ${files[0]?.file}`,
	`sha512: ${sha512(files[0]?.value ?? '')}`,
	"releaseDate: '2026-08-29T08:00:00.000Z'",
	'',
].join('\n')

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, {
		recursive: true,
		force: true,
	})))
})

describe('local release asset assembly', () => {
	it('writes one coherent mutable release set from verified local packages', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-release-assets-'))
		temporaryDirectories.push(directory)
		const version = '1.12.0'
		const appImagePayload = Buffer.from('linux appimage')
		const appImageBlockMap = deflateRawSync(Buffer.from(JSON.stringify({
			version: '2',
			files: [{
				name: 'file',
				offset: 0,
				checksums: ['fixture'],
				sizes: [appImagePayload.length],
			}],
		})))
		const appImageBlockMapSize = Buffer.alloc(4)
		appImageBlockMapSize.writeUInt32BE(appImageBlockMap.length)
		const values = {
			apk: 'signed apk',
			ipa: 'signed ipa',
			dmg: 'notarized dmg',
			macZip: 'signed mac zip',
			macBlockmap: 'mac blockmap',
			exe: 'windows installer',
			winBlockmap: 'windows blockmap',
			appImage: Buffer.concat([appImagePayload, appImageBlockMap, appImageBlockMapSize]),
		}
		const files = {
			apk: `Bahnsparer-${version}-android.apk`,
			ipa: `Bahnsparer-${version}-ios.ipa`,
			dmg: `Bahnsparer-${version}-mac-universal.dmg`,
			macZip: `Bahnsparer-${version}-mac-universal.zip`,
			macBlockmap: `Bahnsparer-${version}-mac-universal.zip.blockmap`,
			exe: `Bahnsparer-${version}-win-x64.exe`,
			winBlockmap: `Bahnsparer-${version}-win-x64.exe.blockmap`,
			appImage: `Bahnsparer-${version}-linux-x64.AppImage`,
		}
		await Promise.all(Object.entries(files).map(([key, file]) =>
			writeFile(join(directory, file), values[key as keyof typeof values])))
		await Promise.all([
			writeFile(join(directory, 'latest-mac.yml'), channel(version, [
				{ file: files.macZip, value: values.macZip },
				{ file: files.dmg, value: values.dmg },
			])),
			writeFile(join(directory, 'latest.yml'), channel(version, [
				{ file: files.exe, value: values.exe },
			])),
			writeFile(join(directory, 'latest-linux.yml'), channel(version, [
				{
					file: files.appImage,
					value: values.appImage,
					blockMapSize: appImageBlockMap.length,
				},
			])),
		])
		const notePath = join(directory, 'note.md')
		await writeFile(notePath, `# ${version}\n\nLokaler Release ohne Hosted Runner.`)

		const result = await assembleReleaseAssets({
			version,
			versionCode: 1050,
			sourceCommit: 'a'.repeat(40),
			releaseTag: `v${version}-build2`,
			artifactsDirectory: directory,
			notePath,
			publishedAt: '2026-08-29T08:00:00.000Z',
		})

		expect(result.releaseTag).toBe(`v${version}-build2`)
		const manifest = JSON.parse(await readFile(join(directory, 'release.json'), 'utf8'))
		expect(manifest.schemaVersion).toBe(4)
		expect(manifest.artifacts).toHaveLength(3)
		expect(manifest).not.toHaveProperty('mobileArtifacts')
		expect(manifest).not.toHaveProperty('ios')
		expect(manifest.artifacts[0].url).toContain(`/v${version}-build2/`)
		const android = JSON.parse(await readFile(join(directory, 'android-release.json'), 'utf8'))
		expect(android).toMatchObject({
			version,
			versionCode: 1050,
			apk: {
				url: `https://github.com/maxritter/bahnsparer-releases/releases/download/v${version}-build2/${files.apk}`,
				sha256: createHash('sha256').update(values.apk).digest('hex'),
				bytes: Buffer.byteLength(values.apk),
			},
		})
		const sums = await readFile(join(directory, 'SHA256SUMS.txt'), 'utf8')
		expect(sums.trim().split('\n')).toHaveLength(10)
		expect(sums).toContain(files.dmg)
		expect(sums).toContain(files.apk)
		expect(sums).not.toContain(files.ipa)
		const notes = await readFile(join(directory, 'release-notes.md'), 'utf8')
		expect(notes).toContain('play.google.com/store/apps/details?id=de.bahnsparer.app')
		expect(notes).toContain('apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029')
		expect(notes).toContain(`- Android without Google Play: ${files.apk}`)
		expect(notes).not.toContain(files.ipa)
	})
})
