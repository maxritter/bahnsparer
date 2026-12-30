// Deterministic website/store artwork pipeline. Generated art remains a source
// asset; this script handles repeatable delivery formats, dimensions and byte
// budgets without asking a generative model to redraw anything.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(APP, '..')
const write = process.argv.includes('--write')
const check = process.argv.includes('--check')

if (write === check) {
	console.error('Use exactly one mode: node scripts/image-assets.mjs --write|--check')
	process.exit(2)
}

if (check && (!existsSync(resolve(ROOT, 'site')) || !existsSync(resolve(ROOT, 'brand')))) {
	console.log('Website/brand artwork directories are not present in this checkout; skipping image asset check')
	process.exit(0)
}

const editorial = [
	'fare-patterns',
	'punctuality-history',
	'split-tickets',
]

const fixedAssets = [
	{ path: 'site/public/og.jpg', width: 1200, height: 630, maxBytes: 150_000 },
	{ path: 'brand/generated/play-feature-graphic-2.png', width: 1024, height: 500, maxBytes: 700_000 },
	{ path: 'brand/generated/play-feature-graphic-en.png', width: 1024, height: 500, maxBytes: 700_000 },
]

const appScreens = [
	{ name: '00-hero', width: 1600, height: 1200 },
	...['01-suche', '02-kalender', '03-verbindungen', '04-buchung', '05-preisalarm', '06-fahrten', '07-live', '08-profil']
		.map(name => ({ name, width: 1000, height: 1200 })),
]

const digest = buffer => createHash('sha256').update(buffer).digest('hex')
const failures = []
const report = []

for (const asset of fixedAssets) {
	const path = resolve(ROOT, asset.path)
	if (!existsSync(path)) {
		failures.push(`${asset.path}: missing`)
		continue
	}
	const input = readFileSync(path)
	const metadata = await sharp(input).metadata()
	if (metadata.width !== asset.width || metadata.height !== asset.height) {
		failures.push(`${asset.path}: expected ${asset.width}x${asset.height}, got ${metadata.width}x${metadata.height}`)
	}
	if (input.length > asset.maxBytes) {
		failures.push(`${asset.path}: ${input.length} bytes exceeds ${asset.maxBytes}`)
	}
	report.push({ path: asset.path, width: metadata.width, height: metadata.height, bytes: input.length, sha256: digest(input) })
}

for (const localePrefix of ['', 'en/']) {
for (const screen of appScreens) {
	const webpRelative = `site/public/app/${localePrefix}${screen.name}.webp`
	const avifRelative = `site/public/app/${localePrefix}${screen.name}.avif`
	const webp = readFileSync(resolve(ROOT, webpRelative))
	const avif = readFileSync(resolve(ROOT, avifRelative))
	const webpMetadata = await sharp(webp).metadata()
	const avifMetadata = await sharp(avif).metadata()
	for (const [path, metadata] of [[webpRelative, webpMetadata], [avifRelative, avifMetadata]]) {
		if (metadata.width !== screen.width || metadata.height !== screen.height) {
			failures.push(`${path}: expected ${screen.width}x${screen.height}, got ${metadata.width}x${metadata.height}`)
		}
	}
	if (avif.length >= webp.length) {
		failures.push(`${avifRelative}: ${avif.length} bytes is not smaller than WebP source ${webp.length}`)
	}
	report.push({
		path: avifRelative,
		width: avifMetadata.width,
		height: avifMetadata.height,
		bytes: avif.length,
		sourceBytes: webp.length,
		savingPercent: Number(((1 - avif.length / webp.length) * 100).toFixed(1)),
		sha256: digest(avif),
	})
}
}

for (const name of editorial) {
	const sourceRelative = `site/public/editorial/${name}.webp`
	const outputRelative = `site/public/editorial/${name}.avif`
	const sourcePath = resolve(ROOT, sourceRelative)
	const outputPath = resolve(ROOT, outputRelative)
	const source = readFileSync(sourcePath)
	const sourceMetadata = await sharp(source).metadata()
	if (sourceMetadata.width !== 1536 || sourceMetadata.height !== 1024) {
		failures.push(`${sourceRelative}: expected 1536x1024, got ${sourceMetadata.width}x${sourceMetadata.height}`)
	}

	const generated = await sharp(source)
		.avif({ quality: 62, effort: 6, chromaSubsampling: '4:4:4' })
		.toBuffer()
	if (write && (!existsSync(outputPath) || !readFileSync(outputPath).equals(generated))) {
		writeFileSync(outputPath, generated)
	}
	if (!write && !existsSync(outputPath)) {
		failures.push(`${outputRelative}: missing; run npm run images:build`)
		continue
	}
	const output = write ? generated : readFileSync(outputPath)
	const outputMetadata = await sharp(output).metadata()
	if (outputMetadata.width !== sourceMetadata.width || outputMetadata.height !== sourceMetadata.height) {
		failures.push(`${outputRelative}: dimensions differ from ${sourceRelative}`)
	}
	if (output.length >= source.length) {
		failures.push(`${outputRelative}: ${output.length} bytes is not smaller than WebP source ${source.length}`)
	}
	report.push({
		path: outputRelative,
		width: outputMetadata.width,
		height: outputMetadata.height,
		bytes: output.length,
		sourceBytes: source.length,
		savingPercent: Number(((1 - output.length / source.length) * 100).toFixed(1)),
		sha256: digest(output),
	})
}

for (const item of report) {
	const saving = item.savingPercent === undefined ? '' : ` (${item.savingPercent}% smaller than WebP)`
	console.log(`${item.path}: ${item.width}x${item.height}, ${item.bytes} bytes${saving}`)
}

if (failures.length > 0) {
	console.error(`\nImage asset gate failed:\n${failures.map(failure => `- ${failure}`).join('\n')}`)
	process.exit(1)
}

console.log(`\nImage asset ${write ? 'build' : 'check'} passed.`)
