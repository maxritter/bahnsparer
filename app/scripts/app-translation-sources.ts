import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { extractTranslationCandidates } from './extract-translation-candidates.mjs'

const sourceFiles = async (directory: string): Promise<string[]> => {
	const files: string[] = []
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) files.push(...await sourceFiles(path))
		else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.')) files.push(path)
	}
	return files
}

export const appTranslationCandidates = async () => extractTranslationCandidates([
	join('src', 'App.tsx'),
	...await sourceFiles(join('src', 'components')),
	...await sourceFiles(join('src', 'lib')),
	...await sourceFiles(join('src', 'runner')),
]) as Promise<Array<{ file: string, line: number, message: string }>>
