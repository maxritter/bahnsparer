// The text that leaves the app when someone shares a find.
//
// Pure and separate from the sharing itself, because this is the part with
// requirements: it has to survive being pasted into WhatsApp as plain text, it
// has to name the fare's day (a price without one is unusable), and it must not
// promise a price it cannot hold - the receiving person may open the link
// minutes later against a different fare.

import { Share } from '@capacitor/share'
import { delayLabel, formatClock, formatDuration, formatEuro } from './filters.js'
import { arrivalDelayMinutes, bookedJourneyLegs, type TrackedJourney } from './journeys.js'
import { longDate } from './labels.js'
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

const connectionShareUrl = (
	route: ShareRoute,
	isoDay: string,
	bookHref: string,
	connection?: Connection,
	punctualPercent?: number | null,
	cheapest?: number | null,
	priceIsFrom = false,
): string => {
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
	}
	if (connection) {
		fields.departure = connection.departure
		fields.arrival = connection.arrival
		fields.duration = String(connection.durationMs)
		fields.changes = String(connection.changes)
		fields.trains = connection.legs
			.filter(leg => leg.product !== 'WALK')
			.map(leg => leg.line)
			.join(', ')
		if (connection.price !== null) fields.price = String(connection.price)
		if (punctualPercent !== null && punctualPercent !== undefined) {
			fields.punctual = String(punctualPercent)
		}
	} else if (cheapest !== null && cheapest !== undefined) {
		fields.price = String(cheapest)
		if (priceIsFrom) fields.priceKind = 'from'
	}
	for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value)
	return url.toString()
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
	const trains = connection.legs
		.filter(leg => leg.product !== 'WALK')
		.map(leg => leg.line)
		.join(', ')
	const changes = connection.changes === 0
		? 'direkt'
		: `${connection.changes} Umstieg${connection.changes === 1 ? '' : 'e'}`

	const lines = [
		`${route.from.name} \u2192 ${route.to.name}`,
		`${longDate(isoDay)}, ${formatClock(connection.departure)}\u2013${formatClock(connection.arrival)}`,
		[formatDuration(connection.durationMs), changes, trains].filter(Boolean).join(' \u00b7 '),
	]
	if (connection.price !== null) {
		const punctual = punctualPercent === null
			? ''
			: ` \u00b7 ${punctualPercent}\u00a0% historisch p\u00fcnktlich`
		lines.push(`${formatEuro(connection.price)} \u20ac${punctual}`)
	}
	// Said plainly rather than in small print: by the time this is read the
	// contingent may be gone, and the sender should not look like they promised.
	lines.push('Preis ohne Gew\u00e4hr, gebucht wird auf bahn.de.')
	lines.push('Gefunden mit Bahnsparer.')

	return {
		title: `${route.from.name} \u2192 ${route.to.name}`,
		text: lines.join('\n'),
		url: connectionShareUrl(route, isoDay, bookHref, connection, punctualPercent),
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
		`${route.from.name} \u2192 ${route.to.name}`,
		longDate(isoDay),
	]
	if (cheapest !== null) lines.push(`ab ${formatEuro(cheapest)} \u20ac`)
	lines.push('Preis ohne Gew\u00e4hr, gebucht wird auf bahn.de.')
	lines.push('Gefunden mit Bahnsparer.')

	return {
		title: `${route.from.name} \u2192 ${route.to.name}`,
		text: lines.join('\n'),
		url: connectionShareUrl(route, isoDay, dayHref, undefined, undefined, cheapest, true),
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
	return [
		{ id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${encodeURIComponent(`${target.text}\n${target.url}`)}` },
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
): ShareTarget => ({
	title: `Ankunft in ${to}`,
	text: [
		`Ich komme voraussichtlich um ${formatClock(arrival)} Uhr in ${to} an.`,
		`${from} \u2192 ${to}${train ? ` \u00b7 ${train}` : ''}`,
		'Live begleitet mit Bahnsparer.',
	].join('\n'),
	url: HOME,
})

/** The recorded facts a traveller needs beside the official claim flow. */
export const shareClaimFacts = (journey: TrackedJourney): ShareTarget => {
	const booked = bookedJourneyLegs(journey)
	const travelled = journey.legs
	const plannedLast = booked[booked.length - 1]
	const actualLast = travelled[travelled.length - 1]
	const bookedLines = booked.map(leg => leg.line).join(' \u2192 ')
	const travelledLines = travelled.map(leg => leg.line).join(' \u2192 ')
	const delay = arrivalDelayMinutes(journey)
	const lines = [
		'Reisedaten f\u00fcr Fahrgastrechte',
		`${booked[0].from} \u2192 ${plannedLast.to}`,
		longDate(booked[0].departure.slice(0, 10)),
	]
	// DB's claim form asks for the order number first, so it leads when known.
	if (journey.booking?.orderNumber) lines.push(`Auftragsnummer: ${journey.booking.orderNumber}`)
	lines.push(`Gebuchte Z\u00fcge: ${bookedLines}`)
	if (travelledLines !== bookedLines) lines.push(`Tats\u00e4chlich gefahren: ${travelledLines}`)
	lines.push(
		`Planm\u00e4\u00dfige Ankunft: ${formatClock(plannedLast.arrival)} Uhr`,
		`Tats\u00e4chliche Ankunft: ${actualLast.actualArrival ? formatClock(actualLast.actualArrival) : 'nicht erfasst'}`
			+ `${actualLast.actualArrival ? ' Uhr' : ''}`,
		`${delay === null ? 'Versp\u00e4tung: nicht erfasst' : `${delayLabel(delay)} Versp\u00e4tung`}`,
		`Fahrpreis: ${journey.farePaidEur === null ? 'nicht eingetragen' : `${formatEuro(journey.farePaidEur)} \u20ac`}`,
		'Unverbindliche Zusammenstellung. Das Verkehrsunternehmen pr\u00fcft den Anspruch.',
	)
	return {
		title: `Fahrgastrechte: ${booked[0].from} \u2192 ${plannedLast.to}`,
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
): string => outcome === 'copied'
	? copied
	: outcome === 'unavailable'
		? 'Teilen nicht m\u00f6glich'
		: idle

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
		if (error instanceof Error && /cancel|abort/i.test(error.message)) return 'cancelled'
		try {
			await navigator.clipboard.writeText(`${target.text}\n${target.url}`)
			return 'copied'
		} catch {
			return 'unavailable'
		}
	}
}
