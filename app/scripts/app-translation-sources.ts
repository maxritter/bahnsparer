import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { extractTranslationCandidates } from './extract-translation-candidates.mjs'

const isSource = (name: string): boolean => /\.tsx?$/.test(name) && !name.includes('.test.')

const sourceFiles = async (directory: string): Promise<string[]> => {
	const files: string[] = []
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) {
			files.push(...await sourceFiles(path))
		} else if (isSource(entry.name)) {
			files.push(path)
		}
	}
	return files
}

/** App.tsx and the root-level App-*.ts(x) modules it is composed from. */
const appShellFiles = async (): Promise<string[]> => {
	const entries = await readdir('src', { withFileTypes: true })
	return entries
		.filter(entry => entry.isFile() && /^App(?:-[\w-]+)?\.tsx?$/.test(entry.name) && isSource(entry.name))
		.map(entry => join('src', entry.name))
		.sort((left, right) => left.localeCompare(right, 'en'))
}

export const appTranslationCandidates = async () => extractTranslationCandidates([
	...await appShellFiles(),
	...await sourceFiles(join('src', 'components')),
	...await sourceFiles(join('src', 'lib')),
	...await sourceFiles(join('src', 'runner')),
]) as Promise<Array<{ file: string, line: number, message: string }>>
