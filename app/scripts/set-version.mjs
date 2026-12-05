// Writes the release number to the authored package and native project, then proves it.
//
//   npm run version:set 0.10.1
//
// `check-versions.mjs` is the assertion; this is the other half of it. Its
// header explains why the remaining copies exist and why published update
// availability now comes from verified release metadata.
//
// WHY A SCRIPT AND NOT FIVE EDITS
//
// The three lines live in two files and two languages, and the pattern that
// matches them differs in each. Measured on 2026-08-05: package.json and both
// MARKETING_VERSION lines still said 0.2.0 while v0.3.0 had shipped, because
// each release re-derived the edits by hand and one was forgotten. A release is
// exactly the moment nobody is looking for another file.
//
// ⛔ `app/package-lock.json` is deliberately NOT touched. Its root package
// version can lag behind the authored release number and nothing reads it -
// `npm ci` passes either way - so rewriting a lockfile by hand to fix a field
// with no consumer is the riskier move.

import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = join(APP, '..')

const version = process.argv[2]

if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
	console.error('usage: npm run version:set 0.10.1   (bare MAJOR.MINOR.PATCH)')
	process.exit(1)
}

// Each entry names how many lines it MUST change. A pattern that matches a
// different number of times means the file changed shape - failing loudly beats
// writing four of five and reporting success.
//
// ⛔ Every pattern is /g, and not as a style choice: `String.match` without it
// returns [wholeMatch, ...captureGroups], so a two-group pattern "counts" 3 on a
// single hit and the arity check below passes or fails for the wrong reason.
const TARGETS = [
	{
		file: join(APP, 'package.json'),
		pattern: /("version":\s*")\d+\.\d+\.\d+(")/g,
		expected: 1,
	},
	{
		file: join(APP, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj'),
		pattern: /(MARKETING_VERSION = )\d+\.\d+\.\d+(;)/g,
		expected: 2,
	},
]

// Read and validate everything BEFORE writing anything. Writing as it goes left
// a half-bumped tree behind whenever one file disagreed - the worst outcome
// here, because `check-versions.mjs` then reports a drift the author did not
// create and cannot see the cause of.
const planned = []
let failed = false

for (const { file, pattern, expected } of TARGETS) {
	const source = await readFile(file, 'utf8')
	const hits = source.match(pattern)?.length ?? 0
	const label = relative(REPO, file)

	if (hits !== expected) {
		console.error(`  FAIL  ${label}  matched ${hits} line(s), expected ${expected}`)
		failed = true
		continue
	}
	planned.push({ file, label, expected, next: source.replace(pattern, `$1${version}$2`) })
}

if (failed) {
	console.error('\nnothing was written - fix the file that changed shape first')
	process.exit(1)
}

for (const { file, label, expected, next } of planned) {
	await writeFile(file, next)
	console.log(`  wrote  ${label}  (${expected} line${expected === 1 ? '' : 's'})`)
}

// The release note is not written here - it is prose, and `bahnsparer-voice.md`
// governs it. Its absence is worth knowing now; the central release refuses to
// start signed builds until the matching note exists and passes its length gate.
const note = join(REPO, 'docs', 'release-notes', `${version}.md`)
await readFile(note, 'utf8').catch(() => {
	console.log(`\nnote: docs/release-notes/${version}.md does not exist yet.`)
	console.log('The central Release workflow will stop before signing until it exists.')
})

console.log()
await import(join(APP, 'scripts', 'check-versions.mjs'))
