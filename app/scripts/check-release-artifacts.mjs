import { readdir, readFile } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FORBIDDEN_EXTENSIONS = new Set(['.cts', '.jsx', '.map', '.mts', '.ts', '.tsx'])
const SCRIPT_EXTENSIONS = new Set(['.cjs', '.js', '.mjs'])
const TEXT_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, '.html'])
const FORBIDDEN_MARKERS = ['__db_relay', 'sourceMappingURL', 'WEBVIEW_DEVTOOLS']
const RUNNER_FORBIDDEN_MARKERS = [
	'navigator.',
	'screen.',
	'Intl.',
	'indexedDB',
	'new URL(',
	'URLSearchParams',
]

const walk = async root => {
	const files = []
	const visit = async directory => {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const path = resolve(directory, entry.name)
			if (entry.isDirectory()) {
				await visit(path)
			} else if (entry.isFile()) {
				files.push(path)
			} else {
				throw new Error(`Release artifact contains a non-file entry: ${relative(root, path)}`)
			}
		}
	}
	await visit(root)
	return files.sort()
}

export const inspectReleaseTree = async value => {
	const root = resolve(value)
	const files = await walk(root)
	const violations = []
	let scripts = 0

	for (const file of files) {
		const path = relative(root, file)
		const extension = extname(file).toLowerCase()
		if (FORBIDDEN_EXTENSIONS.has(extension)) {
			violations.push(path)
		}
		if (!TEXT_EXTENSIONS.has(extension)) {
			continue
		}

		if (SCRIPT_EXTENSIONS.has(extension)) {
			scripts += 1
		}
		const source = await readFile(file, 'utf8')
		for (const marker of FORBIDDEN_MARKERS) {
			if (source.includes(marker)) {
				violations.push(`${path}: ${marker}`)
			}
		}
		if (path === 'runners/background.js') {
			for (const marker of RUNNER_FORBIDDEN_MARKERS) {
				if (source.includes(marker)) {
					violations.push(`${path}: ${marker}`)
				}
			}
		}
	}

	if (violations.length > 0) {
		throw new Error(`Release artifact leaks development/source material:\n- ${violations.join('\n- ')}`)
	}
	return { files: files.length, scripts }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
	const roots = process.argv.slice(2)
	if (roots.length === 0) {
		throw new Error('Usage: node scripts/check-release-artifacts.mjs <directory> [...]')
	}
	for (const root of roots) {
		const result = await inspectReleaseTree(root)
		console.log(`${root}: ${result.files} files, ${result.scripts} scripts, no source material`)
	}
}
