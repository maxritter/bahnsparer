import { englishAppMessages } from '../locales/en.js'
import { bootstrapEnglishAppMessages } from '../locales/en-bootstrap.generated.js'
import { websiteSharedAppMessages } from '../locales/en-website-shared.generated.js'
import type { AppLocale } from './locale.js'

export { APP_LOCALES, type AppLocale } from './locale.js'

const ENTITIES: ReadonlyArray<readonly [string, string]> = [
	['&Auml;', '\u00c4'], ['&auml;', '\u00e4'],
	['&Ouml;', '\u00d6'], ['&ouml;', '\u00f6'],
	['&Uuml;', '\u00dc'], ['&uuml;', '\u00fc'],
	['&szlig;', '\u00df'], ['&amp;', '&'], ['&middot;', '\u00b7'],
	['&ndash;', '\u2013'], ['&rarr;', '\u2192'], ['&bdquo;', '\u201e'],
	['&ldquo;', '\u201c'], ['&hellip;', '\u2026'], ['&nbsp;', ' '],
]

export const normalizeAppMessage = (value: string): string => {
	let normalized = value
	for (const [entity, character] of ENTITIES) normalized = normalized.replaceAll(entity, character)
	return normalized.replace(/\s+/g, ' ').trim()
}

export const englishAppCopy = new Map<string, string>()
for (const messages of [bootstrapEnglishAppMessages, websiteSharedAppMessages]) {
	for (const [source, translation] of messages) {
		englishAppCopy.set(normalizeAppMessage(source), translation)
	}
}
for (const [source, translation] of englishAppMessages) {
	englishAppCopy.set(normalizeAppMessage(source), translation)
}

let englishAppFragments: Array<[string, string]> | undefined
const fragments = (): Array<[string, string]> => englishAppFragments ??= [...englishAppCopy.entries()]
	.filter(([source, translation]) => source.length >= 4 && source !== translation)
	.sort(([left], [right]) => right.length - left.length)

const ENGLISH_WEEKDAYS_SHORT: Record<string, string> = {
	Mo: 'Mon', Di: 'Tue', Mi: 'Wed', Do: 'Thu', Fr: 'Fri', Sa: 'Sat', So: 'Sun',
}
const ENGLISH_WEEKDAYS_LONG: Record<string, string> = {
	Montag: 'Monday', Dienstag: 'Tuesday', Mittwoch: 'Wednesday', Donnerstag: 'Thursday',
	Freitag: 'Friday', Samstag: 'Saturday', Sonntag: 'Sunday',
}
const ENGLISH_MONTHS_SHORT: Record<string, string> = {
	Jan: 'Jan', Feb: 'Feb', M\u00e4r: 'Mar', Apr: 'Apr', Mai: 'May', Jun: 'Jun',
	Jul: 'Jul', Aug: 'Aug', Sep: 'Sep', Okt: 'Oct', Nov: 'Nov', Dez: 'Dec',
}
const ENGLISH_MONTHS_LONG: Record<string, string> = {
	Januar: 'January', Februar: 'February', M\u00e4rz: 'March', April: 'April', Mai: 'May',
	Juni: 'June', Juli: 'July', August: 'August', September: 'September', Oktober: 'October',
	November: 'November', Dezember: 'December',
}

const localizeGermanDates = (value: string): string => {
	const shortMonths = Object.keys(ENGLISH_MONTHS_SHORT).join('|')
	const longMonths = Object.keys(ENGLISH_MONTHS_LONG).join('|')
	const shortWeekdays = Object.keys(ENGLISH_WEEKDAYS_SHORT).join('|')
	const longWeekdays = Object.keys(ENGLISH_WEEKDAYS_LONG).join('|')
	return value
		.replace(new RegExp(`\\b(\\d{1,2})\\. (${shortMonths})\\.\\u2013(\\d{1,2})\\. (${shortMonths})\\.`, 'g'),
			(_, fromDay: string, fromMonth: string, toDay: string, toMonth: string) =>
				`${fromDay} ${ENGLISH_MONTHS_SHORT[fromMonth]}\u2013${toDay} ${ENGLISH_MONTHS_SHORT[toMonth]}`)
		.replace(new RegExp(`\\b(\\d{1,2})\\.\\u2013(\\d{1,2})\\. (${shortMonths})\\.`, 'g'),
			(_, fromDay: string, toDay: string, month: string) =>
				`${fromDay}\u2013${toDay} ${ENGLISH_MONTHS_SHORT[month]}`)
		.replace(new RegExp(`\\b(${shortWeekdays}), (\\d{1,2})\\. (${shortMonths})\\.`, 'g'),
			(_, weekday: string, day: string, month: string) =>
				`${ENGLISH_WEEKDAYS_SHORT[weekday]}, ${day} ${ENGLISH_MONTHS_SHORT[month]}`)
		.replace(new RegExp(`\\b(${longWeekdays}), (\\d{1,2})\\. (${longMonths})\\b`, 'g'),
			(_, weekday: string, day: string, month: string) =>
				`${ENGLISH_WEEKDAYS_LONG[weekday]}, ${day} ${ENGLISH_MONTHS_LONG[month]}`)
		.replace(/\b(\d{2})\.(\d{2})\.(\d{4}), (\d{2}:\d{2})\b/g,
			(_, day: string, month: string, year: string, time: string) => {
				const monthName = [
					'January', 'February', 'March', 'April', 'May', 'June',
					'July', 'August', 'September', 'October', 'November', 'December',
				][Number(month) - 1]
				return monthName ? `${monthName} ${Number(day)}, ${year}, ${time}` : `${day}.${month}.${year}, ${time}`
			})
}

const localizeGermanRelativeTimes = (value: string): string => value
	.replace(/\bgerade eben\b/g, 'just now')
	.replace(/\bvor (\d+) min\b/g, '$1 min ago')
	.replace(/\bvor (\d+) h\b/g, '$1 h ago')
	.replace(/\bvor 1 Tag\b/g, '1 day ago')
	.replace(/\bvor (\d+) Tagen\b/g, '$1 days ago')
	.replace(/^an(?=\s|$)/, 'on')
	.replace(/^aus(?=\s|$)/, 'off')

/** Translate one complete app message while preserving layout whitespace. */
const translateEnglishAppText = (value: string): string => {
	const leading = value.match(/^\s*/)?.[0] ?? ''
	const trailing = value.match(/\s*$/)?.[0] ?? ''
	const source = normalizeAppMessage(value)
	const translation = englishAppCopy.get(source)
	const englishNumbers = (text: string): string => text.replace(
		/(?<![\d.])(\d{1,3}(?:\.\d{3})*|\d+),(\d+)\b/g,
		(_, whole: string, fraction: string) => `${whole.replaceAll('.', ',')}.${fraction}`,
	)
	const preserveSpacing = (text: string): string => {
		const localizedLeading = /^[,.;:!?]/.test(text) ? '' : leading
		return `${localizedLeading}${englishNumbers(text)}${trailing}`
	}
	if (translation !== undefined) return preserveSpacing(translation)
	const connectionsDay = source.match(/^Verbindungen am (.+) zeigen$/)
	let composed = connectionsDay
		? `Show connections on ${localizeGermanDates(connectionsDay[1])}`
		: localizeGermanRelativeTimes(localizeGermanDates(source))
		.replace(/\b(\d+) von (\d+)\b/g, '$1 of $2')
		.replace(/^ab (?=\d)/, 'from ')
	const connectionsMatch = composed.match(/^Verbindungen am (.+) zeigen$/)
	if (connectionsMatch) composed = `Show connections on ${connectionsMatch[1]}`
	const unpinMatch = composed.match(/^(.+) nach (.+) nicht mehr anheften$/)
	const pinMatch = composed.match(/^(.+) nach (.+) anheften$/)
	const bookingMatch = composed.match(/^Bei (.+) buchen(?:: Ticket (\d+), (.+) nach (.+))?$/)
	if (bookingMatch) composed = `Book with ${bookingMatch[1]}${bookingMatch[2] ? `: Ticket ${bookingMatch[2]}, ${bookingMatch[3]} to ${bookingMatch[4]}` : ''}`
	else if (unpinMatch) composed = `Unpin ${unpinMatch[1]} to ${unpinMatch[2]}`
	else if (pinMatch) composed = `Pin ${pinMatch[1]} to ${pinMatch[2]}`
	for (const [fragment, replacement] of fragments()) {
		if (composed.includes(fragment)) composed = composed.replaceAll(fragment, replacement)
	}
	composed = composed.replace(/^(\d+(?: of \d+)?) compared$/, '$1 providers compared')
	const numbered = englishNumbers(composed)
	if (numbered !== source) return preserveSpacing(numbered)
	if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(source)) {
		const formatted = source.replaceAll('.', '#').replace(',', '.').replaceAll('#', ',')
		return preserveSpacing(formatted)
	}
	return value
}

const translatedMessages = new Map<string, string>()
const MAX_TRANSLATED_MESSAGES = 512

/** Repeated rendered labels keep their exact whitespace, dates and amounts. */
export const translateAppText = (locale: AppLocale, value: string): string => {
	if (locale === 'de' || !value.trim()) return value
	const cached = translatedMessages.get(value)
	if (cached !== undefined) return cached
	const translated = translateEnglishAppText(value)
	translatedMessages.set(value, translated)
	if (translatedMessages.size > MAX_TRANSLATED_MESSAGES) {
		translatedMessages.delete(translatedMessages.keys().next().value!)
	}
	return translated
}
