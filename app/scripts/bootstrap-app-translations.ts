import { writeFile } from 'node:fs/promises'

import { englishAppCopy, normalizeAppMessage } from '../src/lib/i18n-core.js'
import { unchangedAppMessages } from '../src/locales/unchanged.js'
import { appTranslationCandidates } from './app-translation-sources.js'

const OUTPUT = 'src/locales/en-bootstrap.generated.ts'
const unchanged = new Set(unchangedAppMessages.map(normalizeAppMessage))

const asciiJson = (value: string): string => JSON.stringify(value).replace(
	/[\u0080-\uffff]/g,
	character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
)
const html = (value: string): string => value
	.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const decode = (value: string): string => value
	.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
	.replaceAll('&#39;', "'").replaceAll('&amp;', '&')

const sources = [...new Set((await appTranslationCandidates())
	.map(candidate => normalizeAppMessage(candidate.message))
	.filter(source => /[A-Za-z\u00c0-\u024f]/.test(source))
	.filter(source => !englishAppCopy.has(source) && !unchanged.has(source)))]

const batches: string[][] = []
let batch: string[] = []
let length = 0
for (const source of sources) {
	if (batch.length >= 24 || length + source.length > 3_500) {
		batches.push(batch)
		batch = []
		length = 0
	}
	batch.push(source)
	length += source.length
}
if (batch.length) {
	batches.push(batch)
}

const entries: Array<readonly [string, string]> = []
const translateOne = async (source: string): Promise<string> => {
	const url = new URL('https://translate.googleapis.com/translate_a/single')
	url.searchParams.set('client', 'gtx')
	url.searchParams.set('sl', 'de')
	url.searchParams.set('tl', 'en')
	url.searchParams.set('dt', 't')
	url.searchParams.set('q', source)
	const response = await fetch(url)
	if (!response.ok) {
		throw new Error(`Fallback translation failed: ${response.status}`)
	}
	const data = await response.json() as Array<Array<Array<string>>>
	return data[0]?.map(segment => segment[0] ?? '').join('') ?? source
}

for (const [batchIndex, messages] of batches.entries()) {
	const payload = messages.map((message, index) => `<span data-i="${index}">${html(message)}</span>`).join('')
	const url = new URL('https://translate.googleapis.com/translate_a/single')
	url.searchParams.set('client', 'gtx')
	url.searchParams.set('sl', 'de')
	url.searchParams.set('tl', 'en')
	url.searchParams.set('dt', 't')
	url.searchParams.set('q', payload)
	const response = await fetch(url)
	if (!response.ok) {
		throw new Error(`Translation request ${batchIndex + 1} failed: ${response.status}`)
	}
	const data = await response.json() as Array<Array<Array<string>>>
	const translated = data[0]?.map(segment => segment[0] ?? '').join('') ?? ''
	const found = new Map<number, string>()
	for (const match of translated.matchAll(/<span data-i="(\d+)">([\s\S]*?)<\/span>/g)) {
		found.set(Number(match[1]), decode(match[2] ?? ''))
	}
	for (const [index, source] of messages.entries()) {
		const translation = found.get(index) || await translateOne(source)
		entries.push([source, translation])
	}
	console.log(`Translated batch ${batchIndex + 1}/${batches.length}`)
}

entries.sort(([left], [right]) => left.localeCompare(right, 'de'))
const content = [
	'// One-time machine-assisted baseline. Curated entries in en.ts override it.',
	'export const bootstrapEnglishAppMessages = [',
	...entries.map(([source, translation]) => `\t[${asciiJson(source)}, ${asciiJson(translation)}],`),
	'] as const',
	'',
].join('\n')
await writeFile(OUTPUT, content, 'utf8')
console.log(`Wrote ${OUTPUT} with ${entries.length} draft translations.`)
