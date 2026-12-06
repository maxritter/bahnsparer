import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const VISUAL_TESTS = join(APP, 'tests', 'visual')

const specFiles = readdirSync(VISUAL_TESTS, { withFileTypes: true })
	.filter(entry => entry.isFile() && entry.name.endsWith('.spec.ts'))
	.map(entry => join(VISUAL_TESTS, entry.name))

const unguarded = specFiles.filter(file => /\.toHaveScreenshot\s*\(/.test(readFileSync(file, 'utf8')))
if (unguarded.length > 0) {
	console.error('Visual snapshots must use expectSafeScreenshot so geometry is checked first:')
	for (const file of unguarded) {
		console.error(`- ${relative(APP, file)}`)
	}
	process.exit(1)
}

// This is intentionally a small contract, not a list of every screenshot. It
// prevents the most useful populated/detail states from silently disappearing
// while allowing the visual suite to evolve without maintaining a second test
// catalogue.
const requiredStates = [
	'suche.png',
	'suche-fester-termin.png',
	'preisalarme-uebersicht.png',
	'fahrt-details.png',
	'fahrten-verlauf.png',
	'zug-details.png',
	'uebersicht-anschluss.png',
	'profil.png',
]
const visualSource = specFiles.map(file => readFileSync(file, 'utf8')).join('\n')
const missingStates = requiredStates.filter(name => !visualSource.includes(`expectSafeScreenshot(page, '${name}')`))
if (missingStates.length > 0) {
	console.error('The visual matrix no longer captures these core populated/detail states:')
	for (const state of missingStates) {
		console.error(`- ${state}`)
	}
	process.exit(1)
}

const config = readFileSync(join(APP, 'playwright.visual.config.ts'), 'utf8')
const requiredProjects = [
	"name: 'phone-light'",
	"name: 'phone-dark'",
	"name: 'phone-large-text'",
	"viewport: { width: 320",
	"name: 'tablet-light'",
	"viewport: { width: 1024",
]
const missingProjects = requiredProjects.filter(fragment => !config.includes(fragment))
if (missingProjects.length > 0) {
	console.error('The required phone, 200% text, or tablet visual project is missing:')
	for (const project of missingProjects) {
		console.error(`- ${project}`)
	}
	process.exit(1)
}

console.log(`${specFiles.length} visual specs use layout guards; ${requiredStates.length} core states retain phone, 200% text, and tablet coverage.`)
