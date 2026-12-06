// One version, authored once, asserted everywhere it is repeated.
//
// `app/package.json`'s `version` is the single place a human writes the release
// number. The native project still repeats it and must agree:
//
//   app/package.json                          the author's copy
//   app/ios/.../project.pbxproj               MARKETING_VERSION, both configs
//
// Measured on 2026-08-05: package.json and both MARKETING_VERSION lines still
// said 0.2.0 while v0.3.0 had shipped. Nobody noticed, because CI overrode both
// on the command line - the drift was invisible until someone built locally.
//
// WHY THE COMPATIBILITY RESPONSE STILL NAMES `latest`
//
// Old clients still call the endpoint, but every answer is `ok` with no action.
// `latest` reads site/src/data/android-release.json only so the release workflow
// can prove the website reached the same verified public build.
//
// Run: node app/scripts/check-versions.mjs   (also wired into `npm run check`)

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, '..')
const REPO = join(APP, '..')

const PKG = join(APP, 'package.json')
const PBXPROJ = join(APP, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj')
const ANDROID_RELEASE = join(REPO, 'site', 'src', 'data', 'android-release.json')
const POLICY = join(REPO, 'site', 'src', 'lib', 'app-policy.ts')

const SEMVER = /^\d+\.\d+\.\d+$/

let failures = 0

const check = (ok, label, detail) => {
	if (!ok) {
		failures++
	}
	console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

// --- the authored version -----------------------------------------------

const authored = JSON.parse(readFileSync(PKG, 'utf8')).version

console.log('\nauthored version (app/package.json)')
check(SEMVER.test(authored ?? ''), 'is a bare MAJOR.MINOR.PATCH', String(authored))

// --- iOS MARKETING_VERSION ----------------------------------------------
//
// Both build configurations carry it. CI overrides it on the xcodebuild command
// line, so a wrong value here only bites a local build - which is exactly why it
// rots unnoticed and why it is checked rather than trusted.

const marketing = [...readFileSync(PBXPROJ, 'utf8').matchAll(/MARKETING_VERSION = ([^;]+);/g)]
	.map(m => m[1].trim())

console.log('\niOS MARKETING_VERSION (project.pbxproj)')
if (marketing.length === 0) {
	check(false, 'found at least one MARKETING_VERSION', 'none - the project format must have changed')
} else {
	for (const [index, value] of marketing.entries()) {
		check(value === authored, `occurrence ${index + 1} equals ${authored}`, value)
	}
}

if (existsSync(POLICY) && existsSync(ANDROID_RELEASE)) {
	const policySource = readFileSync(POLICY, 'utf8')
	const published = JSON.parse(readFileSync(ANDROID_RELEASE, 'utf8')).version
	const compare = (left, right) => {
		const [leftMajor, leftMinor, leftPatch] = left.split('.').map(Number)
		const [rightMajor, rightMinor, rightPatch] = right.split('.').map(Number)
		return leftMajor - rightMajor || leftMinor - rightMinor || leftPatch - rightPatch
	}

	console.log('\nlegacy policy compatibility (site/src/lib/app-policy.ts)')
	check(policySource.includes('ANDROID_RELEASE'), 'derives latest from the verified Android manifest')
	check(policySource.includes('status: "ok"'), 'answers old builds with ok')
	check(policySource.includes('updateUrl: null'), 'offers no forced update destination')
	check(
		published === null || (SEMVER.test(published) && compare(published, authored) <= 0),
		'published version does not exceed the authored version',
		String(published),
	)
}

console.log(
	failures === 0
		? `\nall version references agree on ${authored}`
		: `\n${failures} version check(s) failed - see the header comment in ${'scripts/check-versions.mjs'}`,
)
process.exit(failures === 0 ? 0 : 1)
