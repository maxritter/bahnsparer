// The store screenshot sets, asserted before a release instead of at upload.
//
// `docs/store/**` is built by hand off a running emulator and a browser
// (`/store-screenshots`), which is the only way to get them - but it means the
// output is only ever checked by the store that rejects it, minutes after a
// release has otherwise shipped. Apple answers a wrong size with a generic
// asset error; Play just refuses the image. Neither says which file.
//
// So the two mechanical properties are asserted here: the exact pixel size each
// device family demands, and contiguous numbering from 01 - the number IS the
// display order, so a gap silently reorders the set in the store.
//
// ⛔ THIS CANNOT TELL YOU THE SET IS GOOD. A transliterated umlaut, a chart with
// two data points, a headline that wraps badly, a notch sitting on live UI -
// none of that has a pixel size. Read the showcase strip before committing:
//   node "$SS" showcase --output /tmp/showcase.png --height 900 docs/store/ios-6.9/0*.png
//
// Run: node app/scripts/check-screenshots.mjs   (wired into `npm run check`)

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { STORE_LOCALES, STORE_PRESETS, storeImageDirectory } from './store-image-sets.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const STORE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'store')

if (!existsSync(STORE)) {
	console.log('docs/store is not present in this checkout; skipping store screenshot check')
	process.exit(0)
}

// Measured off the shipped 0.10.0 sets, and each is the store's own requirement:
// Apple's APP_IPHONE_67 and APP_IPAD_PRO_3GEN_129 accept exactly these, and the
// Play phone set is the storeshots android-phone preset.
const EXPECTED = STORE_PRESETS

let failures = 0

const check = (ok, label, detail) => {
	if (!ok) {
		failures++
	}
	const suffix = detail ? `  ${detail}` : ''
	console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label}${suffix}`)
}

/** Width and height straight out of the PNG IHDR - no image library needed. */
const pngSize = file => {
	const header = readFileSync(file).subarray(0, 24)
	if (header.readUInt32BE(0) !== 0x89_50_4e_47) {
		throw new Error('not a PNG')
	}
	return [header.readUInt32BE(16), header.readUInt32BE(20)]
}

const listScreenshots = dir => {
	try {
		return readdirSync(dir).filter(name => name.endsWith('.png')).sort()
	} catch {
		check(false, 'directory exists', dir)
		return null
	}
}

const checkScreenshotSize = (file, name, width, height) => {
	try {
		const [actualWidth, actualHeight] = pngSize(file)
		check(
			actualWidth === width && actualHeight === height,
			name,
			`${actualWidth}x${actualHeight}`,
		)
	} catch (error) {
		check(false, name, error.message)
	}
}

const checkSet = (dir, width, height) => {
	const entries = listScreenshots(dir)
	if (entries === null) {
		return
	}

	if (entries.length === 0) {
		check(false, 'has at least one screenshot', 'the directory is empty')
		return
	}

	// The number is the display order, so 01,02,04 is not "three screenshots"
	// - it is a set whose third slot is whatever the store decides.
	const expectedNames = Array.from({ length: 8 }, (_, index) => `${String(index + 1).padStart(2, '0')}.png`)
	check(
		entries.join(',') === expectedNames.join(','),
		`numbered 01..${expectedNames.length} with no gaps`,
		entries.join(' '),
	)

	for (const name of entries) {
		checkScreenshotSize(join(dir, name), name, width, height)
	}
}

const VARIANTS = ['control', 'results-first']
for (const locale of STORE_LOCALES) {
	for (const variant of VARIANTS) {
		for (const [set, [width, height]] of Object.entries(EXPECTED)) {
			console.log(`\n${locale}/${variant}/${set} (${width}x${height})`)
			checkSet(storeImageDirectory(ROOT, set, locale, variant), width, height)
		}
	}
}

// A set that is not in EXPECTED is either a new device family nobody wired up
// or a stray directory. Both are worth a word, neither is a failure.
for (const name of readdirSync(STORE)) {
	if (!(name in EXPECTED) && statSync(join(STORE, name)).isDirectory()) {
		console.log(`\nnote: docs/store/${name} is not checked - add it to EXPECTED if it ships`)
	}
}

console.log(
	failures === 0
		? '\nevery store screenshot has the size and the position its listing expects'
		: `\n${failures} screenshot check(s) failed - rebuild the set with /store-screenshots`,
)
process.exit(failures === 0 ? 0 : 1)
