import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** Fingerprint runtime sources and every capture input, never working-tree dates. */
export function captureSourceFingerprint(root) {
	const files = [
		'app/package.json', 'app/package-lock.json', 'app/playwright.store.config.ts',
		'app/scripts/marketing-provenance.mjs', 'app/tests/store/store.capture.spec.ts',
		'app/tests/store/marketing-scenario.ts', 'app/tests/store/marketing-booking.ts',
		'app/tests/fixtures/tagesbestpreis.json', 'docs/web-media/marketing-scenario.json',
		'design/system/tokens/colors.css',
	]
	const walk = dir => {
		for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
			if (entry.name === '.DS_Store') {
				continue
			}
			const path = `${dir}/${entry.name}`
			if (entry.isDirectory()) {
				walk(path)
			} else if (entry.isFile()) {
				files.push(path)
			}
		}
	}
	walk('app/src')
	const hash = createHash('sha256')
	for (const file of files.sort()) {
		hash.update(`${file}\0${sha256(readFileSync(join(root, file)))}\n`)
	}
	return hash.digest('hex')
}

export function assertCurrentCapture(root, receipt) {
	if (receipt.sourceSha256 !== captureSourceFingerprint(root)) {
		throw new Error('App or capture sources changed: run store:capture again before exporting images')
	}
}
