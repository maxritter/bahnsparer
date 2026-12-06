import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureSourceFingerprint, assertCurrentCapture, sha256 } from './marketing-provenance.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
if (!existsSync(join(root, 'docs/web-media/capture-provenance.json')) || !existsSync(join(root, 'site/scripts/render-app-images.mjs'))) {
	console.log('Marketing media sources are not present in this checkout; skipping marketing media check')
	process.exit(0)
}
const read = path => readFileSync(join(root, path))
const json = path => JSON.parse(read(path).toString())
const capture = json('docs/web-media/capture-provenance.json')
assertCurrentCapture(root, capture)
const englishCapture = json('docs/store/en/raw/capture-provenance.json')
assertCurrentCapture(root, englishCapture)
for (const [name, proof] of Object.entries(englishCapture.images)) {
	if (sha256(read(`docs/store/en/raw/${name}`)) !== proof.sha256) {
		throw new Error(`${name}: retained English raw differs`)
	}
}
const store = json('docs/store/composition-receipt.json')
const website = json('docs/web-media/app-images.json')
const compositorSha256 = sha256(read('app/scripts/store-compose.mjs'))
if (website.generatorSha256 !== sha256(read('site/scripts/render-app-images.mjs'))) {
	throw new Error('Website generator changed: rerender images')
}
if (Object.keys(store.outputs).length !== 128) {
	throw new Error('Expected 64 localized control and 64 treatment images')
}
if (Object.keys(website.outputs).length !== 42) {
	throw new Error('Expected 40 localized website encodings/posters plus two app previews')
}
for (const [path, output] of Object.entries(store.outputs)) {
	if (sha256(read(path)) !== output.sha256 || output.compositorSha256 !== compositorSha256) {
		throw new Error(`${path}: stale composition`)
	}
	const rawCapture = output.locale === 'en-US' ? englishCapture : capture
	if (output.sourceSha256 !== captureSourceFingerprint(root)) {
		throw new Error(`${path}: stale runtime source`)
	}
	if (output.rawSha256 !== rawCapture.images[output.raw]?.sha256) {
		throw new Error(`${path}: stale raw input`)
	}
}
for (const [path, expected] of Object.entries(website.sources)) {
	if (sha256(read(path)) !== expected) {
		throw new Error(`${path}: retained source changed`)
	}
}
for (const [path, output] of Object.entries(website.outputs)) {
	if (sha256(read(path)) !== output.sha256) {
		throw new Error(`${path}: stale website image`)
	}
}
for (const [name, image] of Object.entries(capture.images)) {
	if (!name.startsWith('09') && sha256(read(`docs/web-media/app-captures/${name}`)) !== image.sha256) {
		throw new Error(`${name}: retained raw differs`)
	}
}
for (const [raw, target] of Object.entries(capture.press)) {
	if (sha256(read(`brand/press-captures/${target}`)) !== capture.images[raw]?.sha256) {
		throw new Error(`${target}: stale press input`)
	}
}
console.log('Current app sources → captures → 128 localized control/treatment store images, 42 localized website assets and 5 press inputs verified')
