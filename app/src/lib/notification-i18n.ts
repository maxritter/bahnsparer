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

const localizeDate = (value: string): string => {
	const weekdays = Object.keys(SHORT_WEEKDAYS).join('|')
	const months = Object.keys(SHORT_MONTHS).join('|')
	return value.replace(
		new RegExp(`\\b(${weekdays}), (\\d{1,2})\\. (${months})\\.`, 'g'),
		(_, weekday: string, day: string, month: string) =>
			`${SHORT_WEEKDAYS[weekday]}, ${day} ${SHORT_MONTHS[month]}`,
	)
}

/** Translate the runner's bounded set of dynamic notification sentences. */
export const translateNotificationText = (locale: AppLocale, value: string): string => {
	if (locale === 'de') return value
	let translated = localizeDate(value)
	for (const [source, english] of PHRASES) translated = translated.replaceAll(source, english)

	translated = translated
		.replace(/\b(\d{1,3}(?:\.\d{3})*),(\d{2}) \u20ac/g, (_, whole: string, fraction: string) =>
			`\u20ac${whole.replaceAll('.', ',')}.${fraction}`)
		.replace(/\b(\d+(?:[.,]\d+)?) ([A-Z]{3})\b/g, '$2 $1')
		.replace(/\bca\. /g, 'approx. ')
		.replace(/\s\((\+?\d+) %\)/g, ' ($1%)')
		.replace(/^(.+\)) bei (.+)$/g, '$1 with $2')
		.replace(/^(\u20ac[\d,.]+) bei (.+)$/g, '$1 with $2')
		.replace(/^([A-Z]{3} [\d,.]+) bei (.+)$/g, '$1 with $2')
		.replace(/ \u00b7 (approx\. )?(\u20ac[\d,.]+) g\u00fcnstiger als die (\u20ac[\d,.]+) bei der DB\./g,
			' \u00b7 $1$2 less than DB\'s $3 fare.')
		.replace(/Between (.+) und (.+)\./g, 'Between $1 and $2.')
		.replace(/Anschluss in (.+) gef\u00e4hrdet/g, 'Connection at $1 at risk')
		.replace(/(.+) ist nach aktuellem Stand nicht erreichbar\./g, '$1 is currently unreachable.')
		.replace(/Neue Ankunft (.+) (\d{2}:\d{2})\./g, 'New arrival at $1: $2.')
		.replace(/Dein Umstieg in (.+) wird knapp \((\d+) min\)\./g,
			'Your transfer at $1 will be tight ($2 min).')
		.replace(/Ankunft (\d{2}:\d{2})\./g, 'arrival $1.')

	return translated
}
