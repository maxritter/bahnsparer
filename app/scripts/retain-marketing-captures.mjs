// Promote only a complete, verified raw batch. Never let old retained images fill gaps.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { assertCurrentCapture } from './marketing-provenance.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const english = process.argv.includes('--locale') && process.argv[process.argv.indexOf('--locale') + 1] === 'en-US'
const raw = english ? 'tmp/store-raw/phone-en' : 'tmp/store-raw/phone'
const receipt = JSON.parse(await readFile(resolve(root, raw, 'capture-receipt.json'), 'utf8'))
assertCurrentCapture(root, receipt)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const scenarioPath = 'docs/web-media/marketing-scenario.json'
if (receipt.scenarioSha256 !== hash(await readFile(resolve(root, scenarioPath)))) {
	throw new Error('Scenario changed after capture')
}
if (receipt.captureSha256 !== hash(await readFile(resolve(root, 'app/tests/store/store.capture.spec.ts')))) {
	throw new Error('Capture script changed after capture')
}
const press = {
	'01-suche.png': 'search.png',
	'02-reisetag.png': 'fare-calendar.png',
	'03-verbindung.png': 'connection-comparison.png',
	'05-preisalarme.png': 'price-alert.png',
	'09-entschaedigung.png': 'compensation.png',
}
const names = ['01-suche.png', '02-reisetag.png', '03-verbindung.png', '04-buchung.png', '05-preisalarme.png', '06-fahrten.png', '07-live.png', '08-profil.png', '09-entschaedigung.png', '10-sitzplatz.png']
for (const name of names) {
	const bytes = await readFile(resolve(root, raw, name))
	if (hash(bytes) !== receipt.images[name]?.sha256) {
		throw new Error(`${name}: missing or stale capture receipt`)
	}
	if (bytes.readUInt32BE(16) !== 1080 || bytes.readUInt32BE(20) !== 2400) {
		throw new Error(`${name}: wrong raw size`)
	}
}
if (english) {
	const retained = 'docs/store/en/raw'
	await mkdir(resolve(root, retained), { recursive: true })
	for (const name of names) {
		await copyFile(resolve(root, raw, name), resolve(root, retained, name))
	}
	await writeFile(resolve(root, retained, 'capture-provenance.json'), JSON.stringify({ ...receipt, source: raw, scenarioPath, press: {} }, null, 2) + '\n')
	console.log('Retained English raw images and language-specific provenance')
	process.exit(0)
}
await mkdir(resolve(root, 'docs/web-media/app-captures'), { recursive: true })
for (const name of names) {
	if (!name.startsWith('09')) {
		await copyFile(resolve(root, raw, name), resolve(root, 'docs/web-media/app-captures', name))
	}
	if (press[name]) {
		await copyFile(resolve(root, raw, name), resolve(root, 'brand/press-captures', press[name]))
	}
}
await writeFile(resolve(root, 'docs/web-media/capture-provenance.json'), JSON.stringify({ ...receipt, source: raw, scenarioPath, promoteCommand: 'node app/scripts/retain-marketing-captures.mjs', press }, null, 2) + '\n')
console.log('Retained 8 website captures, the seat-video reference and 5 press captures from one verified batch')

// Existing release/media callers promote both language sets with one command.
execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--locale', 'en-US'], { stdio: 'inherit' })
