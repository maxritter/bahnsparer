// The text that leaves the app when someone shares a find.
//
// Pure and separate from the sharing itself, because this is the part with
// requirements: it has to survive being pasted into WhatsApp as plain text, it
// has to name the fare's day (a price without one is unusable), and it must not
// promise a price it cannot hold - the receiving person may open the link
// minutes later against a different fare.

import { Share } from '@capacitor/share'
import { delayLabel, formatClock, formatDuration, formatEuro } from './filters.js'
import { separateFactLine } from './journey-separate-facts.js'
import { arrivalDelayMinutes, bookedJourneyLegs, type TrackedJourney } from './journeys.js'
import { longDate } from './labels.js'
import { lastEntry } from './last-entry.js'
import type { Connection, Station } from './types.js'

export interface ShareTarget {
	/** What the share sheet shows as the subject, where the platform has one. */
	title: string
	/** The message body. Plain text - no markdown survives a WhatsApp paste. */
	text: string
	/** The booking deep link, kept separate so platforms can preview it. */
	url: string
}

const HOME = 'https://bahnsparer.de'
export const DB_PAST_JOURNEYS_URL = 'https://www.bahn.de/buchung/reiseuebersicht/vergangene'
export const DB_CLAIM_HELP_URL = 'https://www.bahn.de/service/informationen-buchung/fahrgastrechte'

export interface ShareRoute {
	from: Station
	to: Station
}

interface ShareUrlInput {
	route: ShareRoute
	isoDay: string
	bookHref: string
	connection?: Connection
	punctualPercent?: number | null
	cheapest?: number | null
	priceIsFrom?: boolean
}

/** The train lines of a connection, walks left out. */
const trainLines = (connection: Connection): string => connection.legs
	.filter(leg => leg.product !== 'WALK')
	.map(leg => leg.line)
	.join(', ')

const routeTitle = (route: ShareRoute): string => `${route.from.name} \u2192 ${route.to.name}`

const isKnown = (value: number | null | undefined): value is number => value !== null && value !== undefined

const connectionFields = (connection: Connection, punctualPercent: number | null | undefined): Record<string, string> => {
	const fields: Record<string, string> = {
		departure: connection.departure,
		arrival: connection.arrival,
		duration: String(connection.durationMs),
		changes: String(connection.changes),
		trains: trainLines(connection),
	}
	if (connection.price !== null) {
		fields.price = String(connection.price)
	}
	if (isKnown(punctualPercent)) {
		fields.punctual = String(punctualPercent)
	}
	return fields
}

const dayPriceFields = (cheapest: number | null | undefined, priceIsFrom: boolean): Record<string, string> => {
	if (!isKnown(cheapest)) {
		return {}
	}
	return priceIsFrom ? { price: String(cheapest), priceKind: 'from' } : { price: String(cheapest) }
}

const connectionShareUrl = ({
	route, isoDay, bookHref, connection, punctualPercent, cheapest, priceIsFrom = false,
}: ShareUrlInput): string => {
	const url = new URL('/teilen', HOME)
	const fields: Record<string, string> = {
		from: route.from.name,
		fromId: route.from.id,
		fromExtId: route.from.extId,
		to: route.to.name,
		toId: route.to.id,
		toExtId: route.to.extId,
		day: isoDay,
		book: bookHref,
		...(connection ? connectionFields(connection, punctualPercent) : dayPriceFields(cheapest, priceIsFrom)),
	}
	for (const [key, value] of Object.entries(fields)) {
		url.searchParams.set(key, value)
	}
	return url.toString()
}

const changesLabel = (changes: number): string => {
	if (changes === 0) {
		return 'direkt'
	}
	return changes === 1 ? '1 Umstieg' : `${changes} Umstiege`
}

/**
 * One connection, as a message.
 *
 * The punctuality line is included only when a figure exists: on a regional
 * leg there is none, and "0 % puenktlich" would be a lie rather than a blank.
 */
export const shareConnection = (
	connection: Connection,
	route: ShareRoute,
	isoDay: string,
	bookHref: string,
	punctualPercent: number | null,
): ShareTarget => {
	const lines = [
		routeTitle(route),
		`${longDate(isoDay)}, ${formatClock(connection.departure)}\u2013${formatClock(connection.arrival)}`,
		[formatDuration(connection.durationMs), changesLabel(connection.changes), trainLines(connection)]
			.filter(Boolean).join(' \u00b7 '),
	]
	if (connection.price !== null) {
		const punctual = punctualPercent === null
			? ''
			: ` \u00b7 ${punctualPercent}\u00a0% historisch p\u00fcnktlich`
		lines.push(`${formatEuro(connection.price)} \u20ac${punctual}`)
	}
	// Said plainly rather than in small print: by the time this is read the
	// contingent may be gone, and the sender should not look like they promised.
	lines.push('Preis ohne Gew\u00e4hr, gebucht wird auf bahn.de.', 'Gefunden mit Bahnsparer.')

	return {
		title: routeTitle(route),
		text: lines.join('\n'),
		url: connectionShareUrl({ route, isoDay, bookHref, connection, punctualPercent }),
	}
}

/**
 * The whole day, for "look what this Tuesday costs".
 *
 * Deliberately quotes the cheapest fare rather than a connection: someone
 * forwarding a day is answering "when should we go", and a departure time
 * narrows that back down to one answer.
 */
export const shareDay = (
	route: ShareRoute,
	isoDay: string,
	cheapest: number | null,
	dayHref: string,
): ShareTarget => {
	const lines = [
		routeTitle(route),
		longDate(isoDay),
	]
	if (cheapest !== null) {
		lines.push(`ab ${formatEuro(cheapest)} \u20ac`)
	}
	lines.push('Preis ohne Gew\u00e4hr, gebucht wird auf bahn.de.', 'Gefunden mit Bahnsparer.')

	return {
		title: routeTitle(route),
		text: lines.join('\n'),
		url: connectionShareUrl({ route, isoDay, bookHref: dayHref, cheapest, priceIsFrom: true }),
	}
}

/** A short, factual recommendation of the app itself. */
export const shareApp = (): ShareTarget => ({
	title: 'Bahnsparer: Zeit & Geld sparen',
	text: [
		'Bahnsparer spart dir Zeit und Geld \u2013 von der Suche bis zur Ankunft.',
		'Vergleiche Preis, Fahrzeit und bisherige P\u00fcnktlichkeit, erhalte Preisalarme und begleite Fahrten live.',
		'Kein Bahnsparer-Konto.',
	].join('\n'),
	url: `${HOME}/#laden`,
})

export interface SocialShareLink {
	id: 'whatsapp' | 'telegram' | 'x' | 'facebook'
	label: string
	href: string
}

/**
 * The recommendation as prefilled links for the big networks.
 *
 * Desktop and web have no native share sheet, and a bare "copy link" hides the
 * networks people actually use. Every host here must stay in the Electron
 * shell's EXTERNAL_HOSTS allowlist (desktop/security.mjs), or the link is a
 * dead action in the installed desktop app.
 */
export const socialShareLinks = (target: ShareTarget): SocialShareLink[] => {
	const text = encodeURIComponent(target.text)
	const url = encodeURIComponent(target.url)
	const message = encodeURIComponent(`${target.text}\n${target.url}`)
	return [
		{ id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${message}` },
		{ id: 'telegram', label: 'Telegram', href: `https://t.me/share/url?url=${url}&text=${text}` },
		{ id: 'x', label: 'X', href: `https://x.com/intent/post?text=${text}&url=${url}` },
		{ id: 'facebook', label: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${url}` },
	]
}

/** The current arrival estimate from the live journey companion. */
export const shareArrival = (
	from: string,
	to: string,
	arrival: string,
	train: string,
): ShareTarget => {
	const routeLine = [`${from} \u2192 ${to}`, train].filter(Boolean).join(' \u00b7 ')
	return {
		title: `Ankunft in ${to}`,
		text: [
			`Ich komme voraussichtlich um ${formatClock(arrival)} Uhr in ${to} an.`,
			routeLine,
			'Live begleitet mit Bahnsparer.',
		].join('\n'),
		url: HOME,
	}
}

const actualArrivalLine = (actualArrival: string | null | undefined): string => actualArrival
	? `Tats\u00e4chliche Ankunft: ${formatClock(actualArrival)} Uhr`
	: 'Tats\u00e4chliche Ankunft: nicht erfasst'

const delayLine = (delay: number | null): string => delay === null
	? 'Versp\u00e4tung: nicht erfasst'
	: `${delayLabel(delay)} Versp\u00e4tung`

const fareText = (farePaidEur: number | null): string => farePaidEur === null
	? 'nicht eingetragen'
	: `${formatEuro(farePaidEur)} \u20ac`

/** The recorded facts a traveller needs beside the official claim flow. */
export const shareClaimFacts = (journey: TrackedJourney): ShareTarget => {
	const booked = bookedJourneyLegs(journey)
	const travelled = journey.legs
	const firstBooked = booked[0]
	const plannedLast = lastEntry(booked)
	const actualLast = lastEntry(travelled)
	const bookedLines = booked.map(leg => leg.line).join(' \u2192 ')
	const travelledLines = travelled.map(leg => leg.line).join(' \u2192 ')
	const lines = [
		'Reisedaten f\u00fcr Fahrgastrechte',
		`${firstBooked.from} \u2192 ${plannedLast.to}`,
		longDate(firstBooked.departure.slice(0, 10)),
	]
	// DB's claim form asks for the order number first, so it leads when known.
	if (journey.booking?.orderNumber) {
		lines.push(`Auftragsnummer: ${journey.booking.orderNumber}`)
	}
	lines.push(`Gebuchte Z\u00fcge: ${bookedLines}`)
	if (travelledLines !== bookedLines) {
		lines.push(`Tats\u00e4chlich gefahren: ${travelledLines}`)
	}
	const feederFact = separateFactLine(journey)
	if (feederFact) {
		lines.push(feederFact)
	}
	lines.push(
		`Planm\u00e4\u00dfige Ankunft: ${formatClock(plannedLast.arrival)} Uhr`,
		actualArrivalLine(actualLast.actualArrival),
		delayLine(arrivalDelayMinutes(journey)),
		`Fahrpreis: ${fareText(journey.farePaidEur)}`,
		'Unverbindliche Zusammenstellung. Das Verkehrsunternehmen pr\u00fcft den Anspruch.',
	)
	return {
		title: `Fahrgastrechte: ${firstBooked.from} \u2192 ${plannedLast.to}`,
		text: lines.join('\n'),
		url: DB_PAST_JOURNEYS_URL,
	}
}

/** What happened, so the UI can say something rather than fail silently. */
export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'unavailable'

/** Keeps every share button's failure and clipboard feedback consistent. */
export const shareButtonLabel = (
	outcome: ShareOutcome | null,
	idle: string,
	copied: string,
): string => {
	if (outcome === 'copied') {
		return copied
	}
	return outcome === 'unavailable' ? 'Teilen nicht m\u00f6glich' : idle
}

/**
 * Hands a target to the platform's share sheet.
 *
 * Three outcomes have to be told apart, because two of them are NOT errors.
 * Dismissing the sheet rejects on both platforms, and treating that as a
 * failure would show an error every time somebody changes their mind. On a
 * desktop browser there is no sheet at all, so the text goes to the clipboard
 * instead - a dead button would be worse than a different affordance.
 */
export const openShareSheet = async (target: ShareTarget): Promise<ShareOutcome> => {
	try {
		await Share.share({
			title: target.title,
			text: target.text,
			url: target.url,
			dialogTitle: target.title,
		})
		return 'shared'
	} catch (error) {
		// Capacitor rejects a dismissed sheet, and the message is the only signal.
		if (error instanceof Error && /cancel|abort/i.test(error.message)) {
			return 'cancelled'
		}
		try {
			await navigator.clipboard.writeText(`${target.text}\n${target.url}`)
			return 'copied'
		} catch {
			return 'unavailable'
		}
	}
}
