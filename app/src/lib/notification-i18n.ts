import type { AppLocale } from './locale.js'

const SHORT_WEEKDAYS: Record<string, string> = {
	Mo: 'Mon', Di: 'Tue', Mi: 'Wed', Do: 'Thu', Fr: 'Fri', Sa: 'Sat', So: 'Sun',
}
const SHORT_MONTHS: Record<string, string> = {
	Jan: 'Jan', Feb: 'Feb', M\u00e4r: 'Mar', Apr: 'Apr', Mai: 'May', Jun: 'Jun',
	Jul: 'Jul', Aug: 'Aug', Sep: 'Sep', Okt: 'Oct', Nov: 'Nov', Dez: 'Dec',
}

const PHRASES: ReadonlyArray<readonly [string, string]> = [
	['Die Fakten f\u00fcr den DB-Antrag liegen bereit.', 'The facts for the DB claim are ready.'],
	['Ob dein Ticket gilt, entscheidet die DB.', 'DB decides whether your ticket is valid.'],
	['\u00d6ffne die Fahrt f\u00fcr erreichbare Alternativen.', 'Open the journey to see reachable alternatives.'],
	['Unter 60 min \u2013 kein Anspruch nach Fahrgastrechten.', 'Under 60 min - no passenger-rights claim.'],
	['Deine Bilanz ist aktualisiert.', 'Your journey summary has been updated.'],
	['Wieder beim beobachteten Tiefstpreis; keine Prognose.', 'Back at the observed low; not a forecast.'],
	['\u00fcber fr\u00fcherem Tiefstpreis; keine Prognose.', 'above the previous low; not a forecast.'],
	['DB meldet eine St\u00f6rung.', 'DB reports a disruption.'],
	['DB erwartete geringe Auslastung.', 'DB expected low occupancy.'],
	['DB erwartete mittlere Auslastung.', 'DB expected medium occupancy.'],
	['DB erwartete hohe Auslastung.', 'DB expected high occupancy.'],
	['unter deinem Limit.', 'below your limit.'],
	['genau dein Limit.', 'exactly your limit.'],
	['M\u00f6gliche Entsch\u00e4digung:', 'Possible compensation:'],
	['Fahrgastrechte pr\u00fcfen:', 'Check passenger rights:'],
	['\u00d6ffne die Fahrt f\u00fcr eine Alternative.', 'Open the journey to check an alternative.'],
	['\u00d6ffne die Fahrt f\u00fcr Details.', 'Open the journey for details.'],
	['Dazu 1 weitere \u00c4nderung.', 'Plus 1 more change.'],
	['DB-Meldung zu', 'DB notice for'],
	['Ankunft erfasst:', 'Arrival recorded:'],
	['Versp\u00e4tung erfasst.', 'delay recorded.'],
	['N\u00e4chste erreichbare Verbindung:', 'Next reachable connection:'],
	['Wieder am Tiefstpreis', 'Back at the low'],
	['Neuer Tiefstpreis', 'New lowest fare'],
	['Preis steigt:', 'Fare increased:'],
	['Preis gefallen', 'Fare dropped'],
	['Anderer Anbieter', 'Another operator'],
	['vorher', 'previously'],
	['f\u00e4llt aus', 'is cancelled'],
	['Zwischen', 'Between'],
]

/** Replacement for "<price> bei <operator>" lines. */
const PRICE_WITH_OPERATOR = '$1 with $2'

const localizeDate = (value: string): string => {
	const weekdays = Object.keys(SHORT_WEEKDAYS).join('|')
	const months = Object.keys(SHORT_MONTHS).join('|')
	return value.replace(
		new RegExp(String.raw`\b(${weekdays}), (\d{1,2})\. (${months})\.`, 'g'),
		(_, weekday: string, day: string, month: string) =>
			`${SHORT_WEEKDAYS[weekday]}, ${day} ${SHORT_MONTHS[month]}`,
	)
}

const UNREACHABLE_DE = ' ist nach aktuellem Stand nicht erreichbar.'
const UNREACHABLE_EN = ' is currently unreachable.'

/** "<train> ist nach aktuellem Stand nicht erreichbar.": the last such sentence on a line that names a train. */
const translateUnreachable = (text: string): string => text.split('\n').map(line => {
	const at = line.lastIndexOf(UNREACHABLE_DE)
	return at > 0 ? `${line.slice(0, at)}${UNREACHABLE_EN}${line.slice(at + UNREACHABLE_DE.length)}` : line
}).join('\n')

/** Translate the runner's bounded set of dynamic notification sentences. */
export const translateNotificationText = (locale: AppLocale, value: string): string => {
	if (locale === 'de') {
		return value
	}
	let translated = localizeDate(value)
	for (const [source, english] of PHRASES) {
		translated = translated.replaceAll(source, english)
	}

	translated = translated
		.replaceAll(/\b(\d{1,3}(?:\.\d{3})*),(\d{2}) \u20ac/g, (_, whole: string, fraction: string) =>
			`\u20ac${whole.replaceAll('.', ',')}.${fraction}`)
		.replaceAll(/\b(\d+(?:[.,]\d+)?) ([A-Z]{3})\b/g, '$2 $1')
		.replaceAll(/\bca\. /g, 'approx. ')
		.replaceAll(/\s\((\+?\d+) %\)/g, ' ($1%)')
		.replaceAll(/^(.+\)) bei (.+)$/g, PRICE_WITH_OPERATOR)
		.replaceAll(/^(\u20ac[\d,.]+) bei (.+)$/g, PRICE_WITH_OPERATOR)
		.replaceAll(/^([A-Z]{3} [\d,.]+) bei (.+)$/g, PRICE_WITH_OPERATOR)
		.replaceAll(/ \u00b7 (approx\. )?(\u20ac[\d,.]+) g\u00fcnstiger als die (\u20ac[\d,.]+) bei der DB\./g,
			' \u00b7 $1$2 less than DB\'s $3 fare.')
		.replaceAll(/Between (.+) und (.+)\./g, 'Between $1 and $2.')
		.replaceAll(/Anschluss in (.+) gef\u00e4hrdet/g, 'Connection at $1 at risk')
		// Plan changes before the travel day (journey-plan-change.ts).
		.replace(/^Morgen: /, 'Tomorrow: ')
		.replace(/^Heute: /, 'Today: ')
		.replaceAll(/ ab (\d{2}:\d{2}) statt (\d{2}:\d{2})/g, ' departs at $1 instead of $2')
		.replaceAll(/ an (\d{2}:\d{2}) statt (\d{2}:\d{2})/g, ' arrives at $1 instead of $2')
		.replaceAll(/Laut DB zwischen (.+) und (.+?)\./g, 'Between $1 and $2, according to DB.')
		.replaceAll(/\bIn (.+?), laut DB-Fahrplan\./g, 'At $1, according to the DB timetable.')
		.replaceAll(/Dazu (\d+) weitere \u00c4nderungen\./g, 'Plus $1 more changes.')
		.replaceAll(/\u201e([^\u201c]*)\u201c/g, '\u201c$1\u201d')
		.replaceAll(/(\S.*?) kam (\d+) min sp\u00e4ter in (.+?) an\./g, '$1 arrived $2 min late at $3.')
		.replaceAll(/Die DB pr\u00fcft Deutschlandticket und (ICE|IC|EC)-Ticket einzeln\./g,
			'DB checks the Deutschlandticket and the $1 ticket separately.')
		.replaceAll('Die DB pr\u00fcft Deutschlandticket und Fernverkehrsticket einzeln.',
			'DB checks the Deutschlandticket and the long-distance ticket separately.')
		.replaceAll(/Ankunft des (.+?) nicht erfasst, die Ursache bleibt offen\./g,
			'Arrival of $1 not recorded, so the cause stays open.')
		.replaceAll('Die Fakten liegen in Fahrten bereit.', 'The facts are ready in Journeys.')
	translated = translateUnreachable(translated)
		.replaceAll(/Neue Ankunft (.+) (\d{2}:\d{2})\./g, 'New arrival at $1: $2.')
		.replaceAll(/Dein Umstieg in (.+) wird knapp \((\d+) min\)\./g,
			'Your transfer at $1 will be tight ($2 min).')
		.replaceAll(/Ankunft (\d{2}:\d{2})\./g, 'arrival $1.')

	return translated
}
