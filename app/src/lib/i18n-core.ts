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
	for (const [entity, character] of ENTITIES) {
		normalized = normalized.replaceAll(entity, character)
	}
	return normalized.replaceAll(/\s+/g, ' ').trim()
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
		.replace(new RegExp(String.raw`\b(\d{1,2})\. (${shortMonths})\.\u2013(\d{1,2})\. (${shortMonths})\.`, 'g'),
			(_, fromDay: string, fromMonth: string, toDay: string, toMonth: string) =>
				`${fromDay} ${ENGLISH_MONTHS_SHORT[fromMonth]}\u2013${toDay} ${ENGLISH_MONTHS_SHORT[toMonth]}`)
		.replace(new RegExp(String.raw`\b(\d{1,2})\.\u2013(\d{1,2})\. (${shortMonths})\.`, 'g'),
			(_, fromDay: string, toDay: string, month: string) =>
				`${fromDay}\u2013${toDay} ${ENGLISH_MONTHS_SHORT[month]}`)
		.replace(new RegExp(String.raw`\b(${shortWeekdays}), (\d{1,2})\. (${shortMonths})\.`, 'g'),
			(_, weekday: string, day: string, month: string) =>
				`${ENGLISH_WEEKDAYS_SHORT[weekday]}, ${day} ${ENGLISH_MONTHS_SHORT[month]}`)
		.replace(new RegExp(String.raw`\b(\d{1,2})\. (${shortMonths})\.`, 'g'),
			(_, day: string, month: string) =>
				`${day} ${ENGLISH_MONTHS_SHORT[month]}`)
		.replace(new RegExp(String.raw`\b(${longWeekdays}), (\d{1,2})\. (${longMonths})\b`, 'g'),
			(_, weekday: string, day: string, month: string) =>
				`${ENGLISH_WEEKDAYS_LONG[weekday]}, ${day} ${ENGLISH_MONTHS_LONG[month]}`)
		.replaceAll(/\b(\d{2})\.(\d{2})\.(\d{4}), (\d{2}:\d{2})\b/g,
			(_, day: string, month: string, year: string, time: string) => {
				const monthName = [
					'January', 'February', 'March', 'April', 'May', 'June',
					'July', 'August', 'September', 'October', 'November', 'December',
				][Number(month) - 1]
				return monthName ? `${monthName} ${Number(day)}, ${year}, ${time}` : `${day}.${month}.${year}, ${time}`
			})
}

const localizeGermanRelativeTimes = (value: string): string => value
	.replaceAll(/\bgerade eben\b/g, 'just now')
	.replaceAll(/\bvor (\d+) min\b/g, '$1 min ago')
	.replaceAll(/\bvor (\d+) h\b/g, '$1 h ago')
	.replaceAll(/\bvor 1 Tag\b/g, '1 day ago')
	.replaceAll(/\bvor (\d+) Tagen\b/g, '$1 days ago')
	.replace(/^an(?=\s|$)/, 'on')
	.replace(/^aus(?=\s|$)/, 'off')

/**
 * German decimal numbers to English ones. Exported only for the equivalence
 * test. No lookbehind: WebKit before 16.4 rejects it at parse time, so the
 * preceding character is captured and re-emitted instead.
 */
export const englishNumbers = (text: string): string => text.replaceAll(
	/(^|[^\d.])(\d{1,3}(?:\.\d{3})*|\d+),(\d+)\b/g,
	(_, before: string, whole: string, fraction: string) =>
		`${before}${whole.replaceAll('.', ',')}.${fraction}`,
)

type Spacing = { leading: string, trailing: string }

const spacingOf = (value: string): Spacing => ({
	leading: value.slice(0, value.length - value.trimStart().length),
	trailing: value.slice(value.trimEnd().length),
})

/** Re-applies the source's layout whitespace; the text's numbers are already English. */
const withSpacing = (text: string, { leading, trailing }: Spacing): string => {
	const localizedLeading = /^[,.;:!?]/.test(text) ? '' : leading
	return `${localizedLeading}${text}${trailing}`
}

const localizeDatesAndCounts = (source: string): string => {
	const connectionsDay = /^Verbindungen am (.+) zeigen$/.exec(source)
	if (connectionsDay) {
		return `Show connections on ${localizeGermanDates(connectionsDay[1])}`
	}
	return localizeGermanRelativeTimes(localizeGermanDates(source))
		.replaceAll(/\b(\d+) von (\d+)\b/g, '$1 of $2')
		.replace(/^ab (?=\d)/, 'from ')
}

const bookingSentence = (match: RegExpExecArray): string => {
	const [, provider, ticket, from, to] = match
	const ticketPart = ticket ? `: Ticket ${ticket}, ${from} to ${to}` : ''
	return `Book with ${provider}${ticketPart}`
}

/** "; continued on ICE 605 instead of ICE 1601", when the trip went on with another train. */
const continuedClause = (taken: string | undefined, booked: string | undefined): string =>
	(taken ? `; continued on ${taken} instead of ${booked}` : '')

/** Whole-sentence patterns that a fragment replacement cannot reorder, tried in order. */
const SENTENCES: ReadonlyArray<readonly [RegExp, (match: RegExpExecArray) => string]> = [
	[/^Bei (.+) buchen(?:: Ticket (\d+), (.+) nach (.+))?$/, bookingSentence],
	[/^(.+) kam (\d+) min sp\u00e4ter in (.+?) an(?:; weiter mit (.+) statt (.+))?\.$/,
		([, feeder, minutes, station, taken, booked]) =>
			`${feeder} arrived ${minutes} min late at ${station}${continuedClause(taken, booked)}.`],
	[/^Ankunft des (.+) in (.+?) nicht erfasst(?:; weiter mit (.+) statt (.+))?\.$/,
		([, feeder, station, taken, booked]) =>
			`Arrival of ${feeder} at ${station} not recorded${continuedClause(taken, booked)}.`],
	[/^(.+) nach (.+) nicht mehr anheften$/, ([, from, to]) => `Unpin ${from} to ${to}`],
	[/^(.+) nach (.+) anheften$/, ([, from, to]) => `Pin ${from} to ${to}`],
	[/^(.+) nach (.+) aus Favoriten entfernen$/, ([, from, to]) => `Remove ${from} to ${to} from favourites`],
	[/^(.+) nach (.+) als Favorit speichern$/, ([, from, to]) => `Save ${from} to ${to} as favourite`],
]

const translateSentence = (composed: string): string => {
	const connectionsMatch = /^Verbindungen am (.+) zeigen$/.exec(composed)
	const text = connectionsMatch ? `Show connections on ${connectionsMatch[1]}` : composed
	for (const [pattern, english] of SENTENCES) {
		const match = pattern.exec(text)
		if (match) {
			return english(match)
		}
	}
	return text
}

const replaceFragments = (text: string): string => {
	let composed = text
	for (const [fragment, replacement] of fragments()) {
		if (composed.includes(fragment)) {
			composed = composed.replaceAll(fragment, replacement)
		}
	}
	return composed
}

const GROUPED_GERMAN_NUMBER = /^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/

const englishGroupedNumber = (source: string): string =>
	source.replaceAll('.', '#').replace(',', '.').replaceAll('#', ',')

/** Translate one complete app message while preserving layout whitespace. */
const translateEnglishAppText = (value: string): string => {
	const spacing = spacingOf(value)
	const source = normalizeAppMessage(value)
	const translation = englishAppCopy.get(source)
	if (translation !== undefined) {
		return withSpacing(englishNumbers(translation), spacing)
	}
	const composed = replaceFragments(translateSentence(localizeDatesAndCounts(source)))
		.replace(/^(\d+(?: of \d+)?) compared$/, '$1 providers compared')
	const numbered = englishNumbers(composed)
	if (numbered !== source) {
		return withSpacing(numbered, spacing)
	}
	if (GROUPED_GERMAN_NUMBER.test(source)) {
		return withSpacing(englishGroupedNumber(source), spacing)
	}
	return value
}

const translatedMessages = new Map<string, string>()
const MAX_TRANSLATED_MESSAGES = 512

/** Repeated rendered labels keep their exact whitespace, dates and amounts. */
export const translateAppText = (locale: AppLocale, value: string): string => {
	if (locale === 'de' || !value.trim()) {
		return value
	}
	const cached = translatedMessages.get(value)
	if (cached !== undefined) {
		return cached
	}
	const translated = translateEnglishAppText(value)
	translatedMessages.set(value, translated)
	if (translatedMessages.size > MAX_TRANSLATED_MESSAGES) {
		const oldest = translatedMessages.keys().next()
		if (!oldest.done) {
			translatedMessages.delete(oldest.value)
		}
	}
	return translated
}
