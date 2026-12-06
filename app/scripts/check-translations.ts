import { englishAppCopy, normalizeAppMessage } from '../src/lib/i18n-core.js'
import { unchangedAppMessages } from '../src/locales/unchanged.js'
import { appTranslationCandidates } from './app-translation-sources.js'

const unchanged = new Set(unchangedAppMessages.map(normalizeAppMessage))
const candidates = await appTranslationCandidates()
const missing = candidates.filter(({ message }) => {
	const source = normalizeAppMessage(message)
	if (!/[A-Za-z\u00c0-\u024f]/.test(source)) {
		return false
	}
	return !englishAppCopy.has(source) && !unchanged.has(source)
})

if (missing.length) {
	console.error(`Missing English app copy for ${missing.length} visitor-facing message(s):`)
	for (const candidate of missing) {
		console.error(`${candidate.file}:${candidate.line}  ${JSON.stringify(candidate.message)}`)
	}
	console.error('Add a natural translation in src/locales/en.ts or an intentional unchanged term in src/locales/unchanged.ts.')
	process.exitCode = 1
} else {
	console.log(`English app copy covers ${candidates.length} visitor-facing source messages.`)
}
