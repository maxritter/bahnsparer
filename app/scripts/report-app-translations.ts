import { englishAppCopy, normalizeAppMessage } from '../src/lib/i18n-core.js'
import { extractTranslationCandidates } from '../../site/scripts/extract-translation-candidates.mjs'

const files = process.argv.slice(2)
if (!files.length) {
	throw new Error('Pass one or more app source files')
}
for (const candidate of await extractTranslationCandidates(files) as Array<{
	file: string, line: number, message: string
}>) {
	const source = normalizeAppMessage(candidate.message)
	const translation = englishAppCopy.get(source)
	if (translation && translation !== source) {
		console.log(`${candidate.file}:${candidate.line}\t${JSON.stringify(source)}\t${JSON.stringify(translation)}`)
	}
}
